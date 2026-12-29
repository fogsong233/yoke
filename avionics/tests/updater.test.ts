import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, readFileSync } from "node:fs";
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  createAcpDriver,
  createAcpSmokeProbe,
  createHarnessUpdater,
  createAvionics,
  SlotStore,
  type DriverCapabilities,
  type SmokeProbe,
  type UpdatePolicy,
  type UpdaterEvent,
} from "../src";
import { AcpConnection } from "../src/acp/connection";
import { spawnJsonRpc } from "../src/platform/json-rpc-process";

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

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function scenario(
  options: {
    smokeTimeoutMs?: number;
    stageTimeoutMs?: number;
    policy?: UpdatePolicy;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "avionics-update-test-"));
  cleanup.push(() => rm(root, { recursive: true, force: true, maxRetries: 4 }));
  const store = new SlotStore(join(root, "updates"));
  const id = "fixture";
  let version = "v1";
  let badHash = false;
  const gate = join(root, "allow-turn-to-end");
  const startGate = join(root, "allow-retry-to-start");
  let retry: ReturnType<typeof deferred> | undefined;
  const smoke = vi.fn<SmokeProbe>(async ({ executable, cwd, env, signal }) => {
    expect(cwd).toContain("smoke");
    expect(env.HOME).toBe(join(cwd, "home"));
    expect(env.USERPROFILE).toBe(env.HOME);
    expect(env.AGENT_TEAM_FIXTURE_TOKEN).toBeUndefined();
    const release = await readFile(executable, "utf8");
    const transport = spawnJsonRpc(process.execPath, [fixture], {
      cwd,
      env: { ...env, AVIONICS_FIXTURE_VERSION: release },
      versioned: true,
    });
    const rpc = new AcpConnection(transport);
    try {
      const handshake = await rpc.handshake(undefined, { signal });
      if (handshake?.protocolVersion !== 1) throw new Error("Smoke handshake refused");
    } finally {
      rpc.close();
      await transport.exited;
    }
  });
  const updater = createHarnessUpdater({
    store,
    policy: options.policy,
    failureThreshold: 2,
    smokeTimeoutMs: options.smokeTimeoutMs ?? 1_500,
    stageTimeoutMs: options.stageTimeoutMs,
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
      const release = command === process.execPath ? undefined : readFileSync(command, "utf8");
      const stalledRetry = release === "broken-in-session" ? retry : undefined;
      stalledRetry?.resolve();
      const settings = {
        ...env,
        AVIONICS_FIXTURE_GATE: gate,
        ...(release && { AVIONICS_FIXTURE_VERSION: stalledRetry ? "retried" : release }),
        ...(stalledRetry && { AVIONICS_FIXTURE_START_GATE: startGate }),
      };
      return spawnJsonRpc(process.execPath, args, { cwd, env: settings, versioned: true });
    },
  });
  const avionics = createAvionics({ drivers: [driver], updater });
  cleanup.push(() => avionics.dispose());
  const events: UpdaterEvent[] = [];
  updater.on((event) => events.push(event));
  return {
    root,
    store,
    updater,
    driver,
    avionics,
    id,
    smoke,
    events,
    gate,
    pauseRetry: () => {
      retry = deferred();
      return { started: retry.promise, resume: () => writeFile(startGate, "open") };
    },
    release: (next: string, corrupt = false) => {
      version = next;
      badHash = corrupt;
    },
    open: () => avionics.open({ driver: id, cwd: root }),
  };
}

async function idleScenario() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  cleanup.push(() => Promise.resolve(vi.useRealTimers()));
  const intervalMs = 60_000;
  const test = await scenario({
    policy: { enabled: true, background: "idle", maxDrainMs: 0, intervalMs },
  });
  test.smoke.mockResolvedValue(undefined);
  await test.updater.apply(test.id);
  test.release("v2");
  const swapped = deferred();
  test.updater.on(({ type }) => {
    if (type === "swapped") swapped.resolve();
  });
  return { ...test, swapped: swapped.promise, tick: () => vi.advanceTimersByTimeAsync(intervalMs) };
}

it("retries a busy driver at the next idle tick and preserves explicit drain deadlines", async () => {
  const test = await idleScenario();
  const session = test.open();
  const turn = session.send({ text: "slow" });
  await test.tick();
  expect(test.updater.status()[test.id]).toMatchObject({
    state: "idle",
    currentVersion: "v1",
    targetVersion: "v2",
  });
  expect(test.smoke).toHaveBeenCalledTimes(1);
  await writeFile(test.gate, "complete");
  expect(await turn.result).toMatchObject({ content: "v1:slow", interrupted: false });
  await test.tick();
  await test.swapped;
  expect(session.state().driverVersion).toBe("v2");

  test.release("v3");
  const hold = session.send({ text: "hold" });
  for await (const event of hold) {
    if (event.kind === "text_delta") break;
  }
  expect(await test.updater.apply(test.id, { drainTimeoutMs: 0 })).toMatchObject({ applied: true });
  expect(await hold.result).toMatchObject({ interrupted: true });
});

it("discards staging when a turn begins during the smoke probe", async () => {
  const test = await idleScenario();
  const prior = await readdir(test.store.directory(test.id));
  const session = test.open();
  const entered = deferred();
  const finish = deferred();
  test.smoke.mockImplementationOnce(() => {
    entered.resolve();
    return finish.promise;
  });
  await test.tick();
  await entered.promise;
  const turn = session.send({ text: "slow" });
  finish.resolve();
  await vi.waitFor(() => expect(test.updater.status()[test.id]?.state).toBe("idle"));
  expect(await readdir(test.store.directory(test.id))).toEqual(prior);
  expect(test.updater.current(test.id)?.version).toBe("v1");
  await writeFile(test.gate, "complete");
  expect(await turn.result).toMatchObject({ content: "v1:slow", interrupted: false });
});

it("keeps a wake and queued sends on the original session if work appears after commit", async () => {
  const test = await idleScenario();
  const open = vi.spyOn(test.driver, "open");
  const session = test.open();
  const result = open.mock.results[0];
  if (result.type !== "return") throw new Error("Driver did not open a session");
  const inner = result.value;
  const state = inner.state.bind(inner);
  const abort = vi.spyOn(inner, "abort");
  let waking = false;
  vi.spyOn(inner, "state").mockImplementation(() => ({
    ...state(),
    wake: waking ? { at: Date.now() + 1000, reason: "continue" } : null,
  }));
  let queued: ReturnType<typeof session.send> | undefined;
  test.updater.on((event) => {
    if (event.type === "staged") {
      waking = true;
      queued = session.send({ text: "queued" });
    }
  });
  await test.tick();
  await test.swapped;
  expect(await queued?.result).toMatchObject({ content: "v1:queued", interrupted: false });
  expect(await session.send({ text: "later" }).result).toMatchObject({ content: "v1:later" });
  expect(abort).not.toHaveBeenCalled();
  waking = false;
  expect(await session.send({ text: "next" }).result).toMatchObject({ content: "v2:next" });
});

it("rolls back the active slot without interrupting another turn on the rejected release", async () => {
  const test = await idleScenario();
  await test.updater.apply(test.id);
  const session = test.open();
  const turn = session.send({ text: "slow" });
  for await (const event of turn) {
    if (event.kind === "text_delta") break;
  }
  const slot = test.updater.current(test.id)!;
  await test.updater.launchResult(test.id, slot, new Error("first failure"));
  await test.updater.launchResult(test.id, slot, new Error("second failure"));
  expect(test.updater.current(test.id)?.version).toBe("v1");
  expect(await readFile(test.store.executable(test.id, slot), "utf8")).toBe("v2");
  await writeFile(test.gate, "complete");
  expect(await turn.result).toMatchObject({ content: "v2:slow", interrupted: false });
  expect(await session.send({ text: "next" }).result).toMatchObject({ content: "v1:next" });
  await vi.waitFor(async () => {
    expect(await readdir(test.store.directory(test.id))).not.toContain(slot.directory);
  });
});

it.each(["close", "upgrade"])(
  "retires a shared rejected slot after the last session releases it via %s",
  async (action) => {
    const test = await idleScenario();
    await test.updater.apply(test.id);
    const sessions = [test.open(), test.open()];
    const turns = sessions.map((session) => session.send({ text: "slow" }));
    for (const turn of turns)
      for await (const event of turn) {
        if (event.kind === "text_delta") break;
      }
    const slot = test.updater.current(test.id)!;
    const binary = test.store.executable(test.id, slot);
    await test.updater.launchResult(test.id, slot, new Error("first failure"));
    await test.updater.launchResult(test.id, slot, new Error("second failure"));
    await writeFile(test.gate, "complete");
    for (const turn of turns)
      expect(await turn.result).toMatchObject({ content: "v2:slow", interrupted: false });
    await sessions[0].close();
    expect(await readFile(binary, "utf8")).toBe("v2");
    if (action === "close") await sessions[1].close();
    else {
      test.release("v3");
      expect(await test.updater.apply(test.id)).toMatchObject({ applied: true });
      expect(await sessions[1].send({ text: "new" }).result).toMatchObject({ content: "v3:new" });
      await test.updater.rollback(test.id);
      expect(await sessions[1].send({ text: "old" }).result).toMatchObject({ content: "v1:old" });
    }
    expect(await readdir(test.store.directory(test.id))).not.toContain(slot.directory);
    expect(test.store.load(test.id).current?.version).toBe("v1");
  },
);

it("can stop while a background handshake is pending", async () => {
  const test = await idleScenario();
  const pending = deferred();
  const started = deferred();
  test.updater.track({
    driver: test.id,
    canSwitch: () => true,
    switchVersion: () => {
      started.resolve();
      return pending.promise;
    },
  });
  try {
    await test.tick();
    await started.promise;
    await test.updater.stop();
    expect(test.store.load(test.id).failures).toBe(0);
  } finally {
    pending.resolve();
  }
});

it("runs the default ACP smoke handshake with the staged executable and isolated environment", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "avionics-smoke-test-"));
  cleanup.push(() => rm(cwd, { recursive: true, force: true }));
  const probe = createAcpSmokeProbe([fixture]);
  const context = {
    cwd,
    executable: process.execPath,
    driver: "fixture",
    env: { SYSTEMROOT: process.env.SYSTEMROOT, HOME: cwd, AVIONICS_FIXTURE_VERSION: "v1" },
    signal: AbortSignal.timeout(2_000),
  };
  await expect(probe(context)).resolves.toBeUndefined();
});

it("starts the final version slot directly and keeps an explicit executable before the first install", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "avionics-executable-test-"));
  cleanup.push(() => rm(cwd, { recursive: true, force: true, maxRetries: 4 }));
  const hash = createHash("sha256");
  const executable = createReadStream(process.execPath, { highWaterMark: 1024 * 1024 });
  for await (const chunk of executable as AsyncIterable<Buffer>) hash.update(chunk);
  const digest = hash.digest("hex");
  const updater = createHarnessUpdater({
    store: new SlotStore(join(cwd, "updates")),
    harnesses: {
      fixture: {
        latest: () =>
          Promise.resolve({
            version: "v1",
            url: "https://fixture.invalid/standalone",
            entrypoint: process.platform === "win32" ? "fixture.exe" : "fixture",
            sha256: digest,
          }),
        download: (_, destination) => copyFile(process.execPath, destination),
        smoke: createAcpSmokeProbe([fixture]),
      },
    },
  });
  cleanup.push(() => updater.stop());
  const driver = createAcpDriver({
    id: "fixture",
    command: join(cwd, "nonexistent"),
    args: [fixture],
    capabilities,
  });
  const avionics = createAvionics({ drivers: [driver], updater });
  cleanup.push(() => avionics.dispose());
  const session = avionics.open({ driver: driver.id, cwd }, { executable: process.execPath });
  expect(await session.send({ text: "before" }).result).toMatchObject({
    content: "default:before",
  });
  expect(await updater.apply(driver.id)).toMatchObject({ applied: true });
  expect(
    await avionics.open({ driver: driver.id, cwd }).send({ text: "installed" }).result,
  ).toMatchObject({ content: "default:installed" });
  expect(session.state().driverVersion).toBe("v1");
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
  await writeFile(test.gate, "complete");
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

it("rolls back the first managed release to the original executable after session handshakes fail", async () => {
  const test = await scenario();
  const first = test.open();
  const second = test.open();
  await Promise.all([first.ready?.(), second.ready?.()]);
  test.release("broken-in-session");
  expect(await test.updater.apply(test.id)).toMatchObject({ applied: false, rolledBack: true });
  expect(test.updater.current(test.id)).toBeUndefined();
  expect(await first.send({ text: "safe" }).result).toMatchObject({ content: "default:safe" });
  expect(await second.send({ text: "safe" }).result).toMatchObject({ content: "default:safe" });
  expect(await test.updater.check(test.id)).toMatchObject([{ updateAvailable: false }]);
});

it("finishes an update when an injected smoke probe ignores its deadline", async () => {
  const test = await scenario({ smokeTimeoutMs: 30 });
  let finish!: () => void;
  test.smoke.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  try {
    expect(await test.updater.apply(test.id)).toMatchObject({ applied: false });
    expect(test.updater.current(test.id)).toBeUndefined();
  } finally {
    finish?.();
  }
});

it("counts failed handshakes in their completion order", async () => {
  const test = await scenario();
  await test.updater.apply(test.id);
  const first = deferred();
  const second = deferred();
  const third = deferred();
  for (const pending of [second, first, third]) {
    test.updater.track({ driver: test.id, switchVersion: () => pending.promise });
  }
  test.release("v2");
  const result = test.updater.apply(test.id);
  await vi.waitFor(() => expect(test.updater.status()[test.id]?.state).toBe("draining"));
  first.reject(new Error("failed first"));
  await Promise.resolve();
  second.resolve();
  await Promise.resolve();
  third.reject(new Error("failed third"));
  expect(await result).toMatchObject({ applied: true, toVersion: "v2" });
  expect(test.store.load(test.id)).toMatchObject({ failures: 1 });
});

it("keeps a pending turn on the recovered slot when rollback races a v2 retry", async () => {
  const test = await scenario();
  await test.updater.apply(test.id);
  const session = test.open();
  await session.ready?.();
  test.release("broken-in-session");
  expect(await test.updater.apply(test.id)).toMatchObject({ applied: true });
  expect(session.state().driverVersion).toBe("v1");
  const retry = test.pauseRetry();
  const turn = session.send({ text: "after rollback" });
  await retry.started;
  const rollback = test.updater.rollback(test.id);
  await vi.waitFor(() => expect(test.updater.current(test.id)?.version).toBe("v1"));
  await retry.resume();
  await rollback;
  expect(await turn.result).toMatchObject({ content: "v1:after rollback" });
  expect(session.state().driverVersion).toBe("v1");
});

it("does not count a turn on an already connected session as a successful new handshake", async () => {
  const test = await scenario();
  await test.updater.apply(test.id);
  test.release("v2");
  await test.updater.apply(test.id);
  const existing = test.open();
  await existing.ready?.();
  const slot = test.updater.current(test.id)!;
  await test.updater.launchResult(test.id, slot, new Error("first failure"));
  expect(await existing.send({ text: "cached" }).result).toMatchObject({ content: "v2:cached" });
  await test.updater.launchResult(test.id, slot, new Error("second failure"));
  expect(test.updater.current(test.id)?.version).toBe("v1");
});

it("counts a new connection in the same session as a successful handshake", async () => {
  const test = await scenario();
  await test.updater.apply(test.id);
  test.release("v2");
  await test.updater.apply(test.id);
  const existing = test.open();
  await existing.ready?.();
  const originalEpoch = existing.startupEpoch;
  const slot = test.updater.current(test.id)!;
  await test.updater.launchResult(test.id, slot, new Error("first failure"));
  await existing.setMcpServers({});
  expect(await existing.send({ text: "reconnected" }).result).toMatchObject({
    content: "v2:reconnected",
  });
  expect(existing.startupEpoch).toBeGreaterThan(originalEpoch ?? 0);
  await test.updater.launchResult(test.id, slot, new Error("second failure"));
  expect(test.store.load(test.id)).toMatchObject({ current: { version: "v2" }, failures: 1 });
});
