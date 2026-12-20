import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  createAcpDriver,
  createAcpSmokeProbe,
  createHarnessUpdater,
  createYoke,
  SlotStore,
  type DriverCapabilities,
  type SmokeProbe,
  type UpdaterEvent,
} from "../src";
import { AcpConnection } from "../src/acp";
import { spawnJsonRpc } from "../src/rpc";

const fixture = join(__dirname, "fixtures", "acp.mjs");
const capabilities: DriverCapabilities = {
  steer: "none",
  effort: [],
  fastMode: false,
  attachments: [],
  mcp: ["http"],
  backgroundTasks: false,
  scheduledWake: false,
  autoUpdate: true,
};
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function scenario() {
  const root = await mkdtemp(join(tmpdir(), "yoke-update-test-"));
  cleanup.push(() => rm(root, { recursive: true, force: true, maxRetries: 4 }));
  const store = new SlotStore(join(root, "updates"));
  const id = "fixture";
  let version = "v1";
  let badHash = false;
  const smoke = vi.fn<SmokeProbe>(async ({ executable, cwd, env, signal }) => {
    expect(cwd).toContain("smoke");
    expect(env.HOME).toBe(join(cwd, "home"));
    expect(env.USERPROFILE).toBe(env.HOME);
    expect(env.AGENT_TEAM_FIXTURE_TOKEN).toBeUndefined();
    const release = await readFile(executable, "utf8");
    const transport = spawnJsonRpc(process.execPath, [fixture], {
      cwd,
      env: { ...env, YOKE_FIXTURE_VERSION: release },
      versioned: true,
    });
    const rpc = new AcpConnection(transport);
    try {
      const handshake = await rpc.handshake("yoke", { signal });
      if (handshake?.protocolVersion !== 1) throw new Error("Smoke handshake refused");
    } finally {
      rpc.close();
      await transport.exited;
    }
  });
  const updater = createHarnessUpdater({
    store,
    failureThreshold: 2,
    smokeTimeoutMs: 500,
    harnesses: {
      [id]: {
        latest: () =>
          Promise.resolve({
            version,
            url: "https://fixture.invalid/release",
            entrypoint: "release",
            sha256: createHash("sha256")
              .update(badHash ? "different" : version)
              .digest("hex"),
          }),
        download: (release, file) => writeFile(file, release.version),
        smoke,
      },
    },
  });
  cleanup.push(() => updater.stop());
  const driver = createAcpDriver({
    id,
    command: process.execPath,
    args: [fixture],
    capabilities,
    connect: ({ command, args, cwd, env }) => {
      const settings =
        command === process.execPath
          ? env
          : {
              ...env,
              YOKE_FIXTURE_VERSION: readFileSync(command, "utf8"),
            };
      return spawnJsonRpc(process.execPath, args, { cwd, env: settings, versioned: true });
    },
  });
  const yoke = createYoke({ drivers: [driver], updater });
  cleanup.push(() => yoke.dispose());
  const events: UpdaterEvent[] = [];
  updater.on((event) => events.push(event));
  return {
    root,
    store,
    updater,
    driver,
    yoke,
    id,
    smoke,
    events,
    release: (next: string, corrupt = false) => {
      version = next;
      badHash = corrupt;
    },
    open: () => yoke.open({ driver: id, cwd: root }),
  };
}

it("runs the default ACP smoke handshake with the staged executable and isolated environment", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "yoke-smoke-test-"));
  cleanup.push(() => rm(cwd, { recursive: true, force: true }));
  const probe = createAcpSmokeProbe([fixture]);
  const context = {
    cwd,
    executable: process.execPath,
    driver: "fixture",
    env: { SYSTEMROOT: process.env.SYSTEMROOT, HOME: cwd, YOKE_FIXTURE_VERSION: "v1" },
    signal: AbortSignal.timeout(2_000),
  };
  await expect(probe(context)).resolves.toBeUndefined();
});

it("keeps durable slots intact on digest, smoke, and smoke-timeout failures", async () => {
  const test = await scenario();
  vi.stubEnv("AGENT_TEAM_FIXTURE_TOKEN", "host environment");
  cleanup.push(() => {
    vi.unstubAllEnvs();
    return Promise.resolve();
  });
  expect(await test.updater.apply(test.id)).toMatchObject({ applied: true, toVersion: "v1" });
  const original = new SlotStore(test.store.root).load(test.id);
  expect(original.current).toMatchObject({ version: "v1" });
  test.release("invalid-digest", true);
  expect(await test.updater.apply(test.id)).toMatchObject({
    applied: false,
    reason: "Harness SHA-256 verification failed",
  });
  expect(test.smoke).toHaveBeenCalledTimes(1);
  test.release("broken");
  expect(await test.updater.apply(test.id)).toMatchObject({
    applied: false,
    reason: "Smoke handshake refused",
  });
  test.release("silent");
  expect(await test.updater.apply(test.id)).toMatchObject({ applied: false });
  expect(new SlotStore(test.store.root).load(test.id)).toEqual(original);
  expect(await test.open().send({ text: "hello" }).result).toMatchObject({ content: "v1:hello" });
  expect(test.events.filter(({ type }) => type === "failed")).toHaveLength(3);
});

it("swaps idle sessions immediately and drains a busy session while unrelated processes continue", async () => {
  const test = await scenario();
  await test.updater.apply(test.id);
  const idle = test.open();
  const busy = test.open();
  await idle.ready?.();
  const turn = busy.send({ text: "slow" });
  for await (const event of turn) {
    if (event.kind === "text_delta") break;
  }
  const independent = spawn(
    process.execPath,
    ["-e", "console.log('alive');setInterval(()=>{},1000)"],
    {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  const exited = once(independent, "close");
  cleanup.push(async () => {
    if (independent.exitCode === null) independent.kill();
    await exited;
  });
  await once(independent.stdout, "data");
  test.release("v2");
  const update = test.updater.apply(test.id, { drainTimeoutMs: 4_000 });
  await vi.waitFor(() => expect(idle.state().driverVersion).toBe("v2"));
  expect(busy.state()).toMatchObject({ isRunning: true, driverVersion: "v1" });
  const queued = busy.send({ text: "after" });
  expect(await turn.result).toMatchObject({ content: "v1:slow", interrupted: false });
  expect(await update).toMatchObject({ applied: true, fromVersion: "v1", toVersion: "v2" });
  expect(await queued.result).toMatchObject({ content: "v2:after", interrupted: false });
  expect(await idle.send({ text: "after" }).result).toMatchObject({ content: "v2:after" });
  expect(test.store.load(test.id)).toMatchObject({
    current: { version: "v2" },
    previous: { version: "v1" },
  });
  expect(independent.exitCode).toBeNull();
});

it("cuts off only the busy harness when its drain deadline elapses", async () => {
  const test = await scenario();
  await test.updater.apply(test.id);
  const session = test.open();
  const turn = session.send({ text: "hold" });
  for await (const event of turn) {
    if (event.kind === "text_delta") break;
  }
  test.release("v2");
  expect(await test.updater.apply(test.id, { drainTimeoutMs: 20 })).toMatchObject({
    applied: true,
  });
  expect(await turn.result).toMatchObject({ interrupted: true });
  expect(await session.send({ text: "after" }).result).toMatchObject({ content: "v2:after" });
});

it("rolls back persisted current after consecutive real session handshake failures", async () => {
  const test = await scenario();
  await test.updater.apply(test.id);
  const first = test.open();
  const second = test.open();
  await Promise.all([first.ready?.(), second.ready?.()]);
  test.release("broken-in-session");
  expect(await test.updater.apply(test.id)).toMatchObject({
    applied: false,
    rolledBack: true,
    toVersion: "v1",
  });
  expect(test.updater.status()[test.id]).toMatchObject({
    state: "rolled_back",
    currentVersion: "v1",
  });
  expect(test.events).toContainEqual(
    expect.objectContaining({ type: "rolled_back", toVersion: "v1" }),
  );
  expect(await first.send({ text: "safe" }).result).toMatchObject({ content: "v1:safe" });
  expect(await second.send({ text: "safe" }).result).toMatchObject({ content: "v1:safe" });
  expect(new SlotStore(test.store.root).load(test.id).current?.version).toBe("v1");
  expect(await test.updater.check(test.id)).toMatchObject([{ updateAvailable: false }]);
});
