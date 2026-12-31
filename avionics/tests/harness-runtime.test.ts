import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BackgroundUpdater,
  createAvionics,
  HarnessRuntime,
  SlotStore,
  type HarnessConfigs,
  type ReleaseSource,
} from "../src";
import { codexTriples, exe, platform, systemExecutables } from "../src/harness/executables";
import { NativeMcpSocket } from "../src/mcp/native-tools";
import { privateSocketAddress } from "../src/platform/ipc";

const folders: string[] = [];
function workspace() {
  const folder = mkdtempSync(join(tmpdir(), "yoke-harness-"));
  folders.push(folder);
  return folder;
}

function program(dir: string, name: string) {
  const file = join(dir, exe(name));
  writeFileSync(file, "fixture");
  if (process.platform !== "win32") chmodSync(file, 0o700);
  return file;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("harness sources", () => {
  it("selects the newest usable Codex Desktop daemon and ignores command shims", async () => {
    const root = workspace();
    const releases = join(root, "packages", "app-server-daemon", "releases");
    const release = (tag: string, triple = codexTriples[platform], binary = true) => {
      const dir = join(releases, `${tag}-${triple}`, "bin");
      mkdirSync(dir, { recursive: true });
      return binary ? program(dir, "codex") : undefined;
    };
    const older = release("0.9.0")!;
    const latest = release("0.10.0")!;
    const staleBuild = release("0.10.0+stale")!;
    utimesSync(latest, 10, 10);
    utimesSync(staleBuild, 5, 5);
    release("0.10.0-rc.1");
    release("0.11.0", codexTriples[platform], false);
    release("9.0.0", "wrong-architecture");
    writeFileSync(join(root, "codex.cmd"), `"${older}" %*`);
    vi.stubEnv("PATH", root);
    vi.stubEnv("CODEX_HOME", root);
    vi.stubEnv("SystemRoot", "");
    vi.stubEnv("YOKE_CODEX_BIN", undefined);
    vi.stubEnv("AGENT_TEAM_CODEX_BIN", undefined);
    let mode: "auto" | "system" = "system";
    const harnesses = new HarnessRuntime({ config: () => ({ codex: { mode } }), releases: {} });
    if (process.platform === "win32") {
      for (mode of ["auto", "system"] as const) {
        expect(await harnesses.launchForTurn("codex")).toMatchObject({ executable: latest });
        expect(await harnesses.statuses()).toContainEqual(harnesses.status("codex"));
      }
    }
    expect(await systemExecutables(["codex"], { PATH: root, CODEX_HOME: root }, root)).toEqual(
      process.platform === "win32" ? new Map([["codex", latest]]) : new Map(),
    );
    const absent = join(root, "absent");
    const missing = new HarnessRuntime({
      config: () => ({ codex: { mode: "system", executable: absent } }),
      releases: {},
    });
    expect(missing.status("codex")).toMatchObject({ available: false, code: "missing_executable" });
  });

  it("prefers explicit config, then finds a native CLI on PATH without an SDK", async () => {
    const root = workspace();
    const alternate = join(root, "alternate");
    mkdirSync(alternate);
    const system = program(root, "codex");
    const legacy = program(alternate, "old-codex");
    vi.stubEnv("PATH", root);
    vi.stubEnv("YOKE_CODEX_BIN", legacy);
    let config: HarnessConfigs = {};
    const harnesses = new HarnessRuntime({ config: () => config, releases: {} });
    expect(harnesses.status("codex")).toMatchObject({
      available: true,
      source: "system",
      executable: system,
    });
    expect(await harnesses.statuses()).toContainEqual(harnesses.status("codex"));
    config = {
      codex: { executable: legacy, args: ["--extra"], env: { TEST_HOME: alternate }, proxy: false },
    };
    expect(await harnesses.launchForTurn("codex")).toMatchObject({
      executable: legacy,
      args: ["--extra"],
      runtimeEnv: { TEST_HOME: alternate },
      proxy: false,
    });
    config = { codex: { enabled: false } };
    expect(harnesses.status("codex")).toMatchObject({ available: false, code: "disabled" });
    config = { agy: { mode: "custom", executable: join(root, "missing") } };
    expect(harnesses.status("agy")).toMatchObject({
      available: false,
      source: "configured",
      code: "missing_executable",
    });
  });

  it("shares a PATH scan while keeping directory order and executable checks", async () => {
    const root = workspace();
    const alternate = join(root, "alternate");
    mkdirSync(alternate);
    mkdirSync(join(root, exe("agy")));
    const codex = program(root, "codex");
    program(alternate, "codex");
    const agy = program(alternate, "agy");
    const path = [join(root, "absent"), root, alternate].join(delimiter);
    expect(await systemExecutables(["codex", "agy"], { PATH: path }, root)).toEqual(
      new Map([
        ["codex", codex],
        ["agy", agy],
      ]),
    );
  });

  it("keeps the current slot when a staged update fails checksum and releases its lock", async () => {
    const root = workspace();
    const payload = "fixed test payload";
    const SHA256 = createHash("sha256").update(payload).digest("hex");
    let version = "1";
    let writes = 0;
    let finish!: () => void;
    let started!: () => void;
    const blocked = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const downloading = new Promise<void>((resolve) => {
      started = resolve;
    });
    const source: ReleaseSource = {
      latest: () =>
        Promise.resolve({
          version,
          url: "https://unused.invalid",
          sha256: version === "2" ? "0".repeat(64) : SHA256,
          entrypoint: exe("codex"),
        }),
      async download(_, file) {
        writes++;
        started();
        await blocked;
        await writeFile(file, payload);
      },
      smoke: async () => {},
    };
    const create = () =>
      new HarnessRuntime({
        config: () => ({ codex: { mode: "managed" } }),
        directory: root,
        releases: { codex: source },
      });
    const one = create();
    const two = create();
    try {
      expect(one.status("codex")).toMatchObject({
        available: false,
        code: "missing_managed",
        canInstall: true,
      });
      expect(one.install("codex")).toBe(true);
      await downloading;
      expect(writes).toBe(1);
      expect(two.install("codex")).toBe(true);
      await vi.waitFor(() => expect(two.status("codex").installState).toBe("failed"));
      finish();
      await one.launchForTurn("codex");
      expect(one.status("codex")).toMatchObject({
        available: true,
        version: "1",
        source: "managed",
      });
      const store = new SlotStore(root);
      const first = store.load("codex").current;
      expect(first?.sha256).toBe(SHA256);
      // A second updater can acquire the lock after the first install finishes.
      const updater = new BackgroundUpdater({ store, harnesses: { codex: source } });
      try {
        version = "2";
        expect(await updater.apply("codex")).toMatchObject({
          applied: false,
          reason: "Harness SHA-256 verification failed",
        });
        expect(store.load("codex").current).toEqual(first);
      } finally {
        await updater.stop();
      }
    } finally {
      finish();
      await Promise.all([one.close(), two.close()]);
    }
  }, 15000);

  it("repairs a missing entrypoint and ignores stale plans for a rejected release", async () => {
    const root = workspace();
    const store = new SlotStore(root);
    const payload = "fixture";
    let version = "1";
    const sources = {
      codex: {
        latest: () =>
          Promise.resolve({
            version,
            url: "https://unused.invalid",
            sha256: createHash("sha256").update(payload).digest("hex"),
            entrypoint: exe("codex"),
          }),
        download: async (_release, file) => writeFile(file, payload),
        smoke: async () => {},
      } satisfies ReleaseSource,
    };
    const one = new BackgroundUpdater({ store, harnesses: sources });
    const two = new BackgroundUpdater({ store, harnesses: sources });
    try {
      expect((await one.apply("codex")).applied).toBe(true);
      const first = store.load("codex").current!;
      rmSync(store.executable("codex", first));
      expect((await one.apply("codex")).applied).toBe(true);
      version = "2";
      expect(await one.check("codex")).toMatchObject([
        { targetVersion: "2", updateAvailable: true },
      ]);
      expect((await two.apply("codex")).applied).toBe(true);
      await two.rollback("codex");
      expect((await one.apply("codex")).applied).toBe(false);
      expect(store.load("codex")).toMatchObject({
        current: { version: "1" },
        rejectedVersion: "2",
      });
    } finally {
      await Promise.all([one.stop(), two.stop()]);
    }
  }, 15000);
});

it("opens native MCP sockets with a long temporary directory", async () => {
  const longPath = join(workspace(), "harness-".repeat(16));
  mkdirSync(longPath);
  vi.stubEnv("TMPDIR", longPath);
  const socket = new NativeMcpSocket(() => null);
  const address = await privateSocketAddress();
  try {
    await socket.listen();
    if (process.platform !== "win32") {
      expect(Buffer.byteLength(socket.path)).toBeLessThanOrEqual(103);
      expect(Buffer.byteLength(address.path)).toBeLessThanOrEqual(103);
    }
  } finally {
    socket.close();
    await address.remove();
  }
});

it("opens a configured ACP route using the model and environment supplied by the node", async () => {
  const root = workspace();
  const script = join(root, "fixture.cjs");
  writeFileSync(
    script,
    `
    const input = require('node:readline').createInterface({input: process.stdin});
    const emit = (body) => console.log(JSON.stringify({jsonrpc: '2.0', ...body}));
    input.on('line', (line) => {
      const { method, params, id } = JSON.parse(line);
      if (id === undefined) return;
      let result = {};
      if (method === 'initialize') result = {protocolVersion: 1, agentInfo: {name: 'fixture', version: '1'}};
      if (method === 'session/new') result = {sessionId: 'session-one', configOptions: [{id: 'model', category: 'model', currentValue: 'old'}]};
      if (method === 'session/set_config_option') global.model = params.value;
      if (method === 'session/prompt') {
        emit({method: 'session/update', params: {sessionId: 'session-one', update: {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text: process.env.FIXTURE + ':' + global.model}}}});
        result = {stopReason: 'end_turn'};
      }
      emit({id, result});
    });
  `,
  );
  const avionics = createAvionics({
    harnesses: {
      sample: {
        driver: "acp",
        executable: process.execPath,
        args: [script],
        models: [{ id: "test" }],
        env: { FIXTURE: "isolated" },
      },
    },
  });
  try {
    expect(await avionics.probe("sample")).toMatchObject([
      { available: true, source: "configured", version: "1" },
    ]);
    const session = avionics.open({ cwd: root, model: "sample/test" });
    expect(await (await session.dispatch({ text: "hi" })).result).toMatchObject({
      content: "isolated:test",
    });
    expect(session.snapshot()).toMatchObject({ driver: "sample", sessionId: "session-one" });
  } finally {
    await avionics.dispose();
  }
}, 15000);
