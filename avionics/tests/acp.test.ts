import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  createAcpDriver,
  createAvionics,
  type DriverCapabilities,
  type AvionicsEvent,
} from "../src";
import type { RpcMessage } from "../src/transport/json-rpc";

export const capabilities = {
  steer: "none",
  effort: [],
  fastMode: false,
  attachments: ["image", "file"],
  mcp: ["http", "stdio"],
  backgroundTasks: false,
  scheduledWake: false,
  autoUpdate: true,
} as const satisfies DriverCapabilities;

const fixture = join(__dirname, "fixtures", "acp.mjs");
const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

it("negotiates ACP, attaches multiple named MCP transports, maps a prompt and loads the same session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "avionics-acp-test-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const log = join(directory, "rpc.jsonl");
  const driver = createAcpDriver({
    id: "fixture",
    command: process.execPath,
    args: [fixture],
    capabilities,
    env: { AVIONICS_FIXTURE_LOG: log },
  });
  const avionics = createAvionics({ drivers: [driver] });
  cleanup.push(() => avionics.dispose());
  expect(await driver.probe()).toMatchObject({ available: true, version: "default" });
  const mcpServers = {
    panel: { transport: "in_process", tools: [] } as const,
    plugin: {
      transport: "stdio",
      command: process.execPath,
      args: [join(__dirname, "fixtures", "stdio-mcp.mjs")],
    } as const,
  };
  const session = avionics.open({
    driver: "fixture",
    cwd: directory,
    model: "special",
    mcpServers,
  });
  const events: AvionicsEvent[] = [];
  const storedEvents: AvionicsEvent[] = [];
  session.on((event) => storedEvents.push(event));
  const sent = session.send({ text: "hello" });
  for await (const event of sent) events.push(event);
  expect(events.map(({ kind }) => kind)).toEqual([
    "thinking_delta",
    "text_delta",
    "tool_use",
    "tool_result",
    "result",
  ]);
  expect(events).toEqual(storedEvents);
  expect(await sent.result).toMatchObject({
    content: "default:hello",
    interrupted: false,
    context: { tokens: 20, window: 1000 },
  });
  expect(session.state()).toMatchObject({
    runState: "idle",
    usage: { inputTokens: 4, outputTokens: 2, turns: 1 },
  });
  const snapshot = { ...session.snapshot(), opaque: { backendCursor: "a" } };
  expect(snapshot).not.toHaveProperty("spec.mcpServers");
  await session.close();

  const resumed = avionics.resume(snapshot, { mcpServers });
  expect(await resumed.send({ text: "again" }).result).toMatchObject({ content: "default:again" });
  expect(resumed.snapshot()).toMatchObject({
    sessionId: snapshot.sessionId,
    opaque: { backendCursor: "a" },
    usage: { turns: 2 },
  });
  const frames = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as RpcMessage);
  expect(frames.find(({ method }) => method === "session/new")?.params).toMatchObject({
    cwd: directory,
    mcpServers: [
      { name: "panel", type: "http", headers: [{ name: "Authorization" }] },
      { name: "plugin", command: process.execPath },
    ],
  });
  expect(frames.find(({ method }) => method === "session/load")?.params).toMatchObject({
    sessionId: snapshot.sessionId,
  });
  expect(frames.find(({ method }) => method === "session/set_config_option")?.params).toMatchObject(
    { value: "special" },
  );
});

it("cancels a live prompt without losing its connection, and aborts the owned process", async () => {
  const driver = createAcpDriver({
    id: "fixture",
    command: process.execPath,
    args: [fixture],
    capabilities,
  });
  const session = driver.open({ driver: driver.id, cwd: process.cwd() });
  cleanup.push(() => session.close());
  const turn = session.send({ text: "hold" });
  for await (const event of turn) {
    if (event.kind === "text_delta") break;
  }
  expect(await session.interrupt()).toBe(true);
  expect(await turn.result).toMatchObject({ interrupted: true, content: "default:hold" });
  const id = session.id;
  const next = session.send({ text: "hold" });
  for await (const event of next) {
    if (event.kind === "text_delta") break;
  }
  await session.abort();
  expect(await next.result).toMatchObject({ interrupted: true });
  expect(await session.send({ text: "new" }).result).toMatchObject({ content: "default:new" });
  expect(session.id).toBe(id);
});

it("bounds failed startup and rejects incompatible ACP handshakes", async () => {
  const bad = createAcpDriver({
    id: "fixture",
    command: process.execPath,
    args: [fixture],
    capabilities,
    env: { AVIONICS_FIXTURE_VERSION: "broken" },
  });
  const badSession = bad.open({ driver: bad.id, cwd: process.cwd() });
  cleanup.push(() => badSession.close());
  expect(await badSession.send({ text: "hello" }).result).toMatchObject({
    error: "Unsupported ACP protocol version",
  });

  const silent = createAcpDriver({
    id: "silent",
    command: process.execPath,
    args: [fixture],
    capabilities,
    startupTimeoutMs: 100,
    env: { AVIONICS_FIXTURE_VERSION: "silent" },
  });
  expect(await silent.probe()).toMatchObject({ available: false, reason: "initialize timed out" });
});

it("keeps a busy ACP turn on its original configuration and changes the next one without loading history", async () => {
  const driver = createAcpDriver({
    id: "fixture",
    command: process.execPath,
    args: [fixture],
    env: { AVIONICS_FIXTURE_NO_LOAD: "1" },
    capabilities,
  });
  const session = driver.open({ driver: driver.id, cwd: process.cwd(), effort: "low" });
  cleanup.push(() => session.close());
  const turn = session.send({ text: "hold" });
  for await (const event of turn) if (event.kind === "text_delta") break;
  expect(await session.configure({ effort: "high" })).toEqual({ applied: "next_turn" });
  await session.ready?.();
  expect(await session.interrupt()).toBe(true);
  expect(await turn.result).toMatchObject({ interrupted: true, effort: "low" });
  expect(await session.send({ text: "next" }).result).toMatchObject({
    content: "default:next",
    effort: "high",
  });
  const resumed = driver.resume(session.snapshot());
  cleanup.push(() => resumed.close());
  await expect(resumed.ready?.()).rejects.toThrow("does not support session loading");
});

it("applies ACP options in place and reconnects only for changed launch settings", async () => {
  const directory = await mkdtemp(join(tmpdir(), "avionics-acp-config-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const log = join(directory, "rpc.jsonl");
  const driver = createAcpDriver({
    id: "fixture",
    command: process.execPath,
    args: [fixture],
    env: { AVIONICS_FIXTURE_LOG: log },
    capabilities,
  });
  const session = driver.open({ driver: driver.id, cwd: directory, systemPrompt: "first" });
  cleanup.push(() => session.close());
  await session.ready!();
  await session.configure({ env: null, goal: null, systemPrompt: "first", model: "special" });
  await session.ready!();
  expect(session.startupEpoch).toBe(1);
  const env = { AVIONICS_FIXTURE_VERSION: "second" };
  await session.configure({ env });
  await session.configure({ env: { ...env } });
  env.AVIONICS_FIXTURE_VERSION = "third";
  expect((await session.send({ text: "hello" }).result).content).toBe("second:hello");
  expect(session.startupEpoch).toBe(2);
  await session.configure({ env: { AVIONICS_FIXTURE_VERSION: "second" }, effort: "high" });
  await session.ready!();
  expect(session.startupEpoch).toBe(2);
  await session.configure({ systemPrompt: "changed" });
  await session.ready!();
  expect(session.startupEpoch).toBe(3);
  await session.setMcpServers({ local: { transport: "stdio", command: process.execPath } });
  await session.configure({ systemPrompt: "changed" });
  await session.ready!();
  expect(session.startupEpoch).toBe(4);
  const frames = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as RpcMessage);
  expect(frames.find(({ method }) => method === "session/set_config_option")?.params).toMatchObject(
    { configId: "model", value: "special" },
  );
  expect(frames.filter(({ method }) => method === "session/load").at(-1)?.params).toMatchObject({
    systemPrompt: "changed",
    mcpServers: [{ name: "local", command: process.execPath }],
  });
});

it("isolates environment and policy objects across open, snapshot and resume", async () => {
  const driver = createAcpDriver({ id: "fixture", command: process.execPath, capabilities });
  const env = { A: "1" };
  const policy = { strictVerify: false };
  const session = driver.open({ driver: driver.id, cwd: process.cwd(), env, policy });
  cleanup.push(() => session.close());
  const saved = session.snapshot();
  const restored = driver.resume(saved);
  cleanup.push(() => restored.close());
  env.A = "2";
  policy.strictVerify = true;
  expect(saved.spec).toMatchObject({ env: { A: "1" }, policy: { strictVerify: false } });
  for (const current of [session, restored]) {
    const snapshot = current.snapshot();
    expect(snapshot.spec).toEqual(saved.spec);
    expect(snapshot.spec.env).not.toBe(saved.spec.env);
    expect(snapshot.spec.policy).not.toBe(saved.spec.policy);
    await expect(current.configure({ env, policy })).rejects.toThrow("cannot enforce");
    expect(current.snapshot().spec).toEqual(saved.spec);
  }
});

it("keeps an explicit policy from silently becoming an unrestricted ACP session", async () => {
  const driver = createAcpDriver({
    id: "fixture",
    command: process.execPath,
    args: [fixture],
    capabilities,
  });
  const spec = { driver: driver.id, cwd: process.cwd() };
  expect(() => driver.open({ ...spec, policy: { filesystem: "deny" } })).toThrow("cannot enforce");
  const session = driver.open(spec);
  cleanup.push(() => session.close());
  await expect(session.configure({ policy: { shell: "deny" } })).rejects.toThrow("cannot enforce");
});

it("applies defaults, per-harness overrides, and direct mode to isolated child environments", async () => {
  const drivers = ["default", "separate", "direct"].map((id) =>
    createAcpDriver({
      id,
      command: process.execPath,
      args: [fixture],
      capabilities,
    }),
  );
  const inherited = process.env.HTTPS_PROXY;
  const avionics = createAvionics({
    drivers,
    proxy: { url: "http://127.0.0.1:8001" },
    harnessProxies: {
      separate: { url: "https://127.0.0.1:8002", noProxy: ["custom.invalid"] },
      direct: false,
    },
  });
  cleanup.push(() => avionics.dispose());
  const output = await Promise.all(
    drivers.map(async ({ id }) => {
      const session = avionics.open({ driver: id, cwd: process.cwd() });
      const result = await session.send({ text: "proxy" }).result;
      return JSON.parse(result.content) as [string | null, string | null];
    }),
  );
  expect(output[0]).toEqual(["http://127.0.0.1:8001/", expect.stringContaining("127.0.0.1")]);
  expect(output[1]).toEqual(["https://127.0.0.1:8002/", expect.stringContaining("custom.invalid")]);
  expect(output[2]).toEqual([null, null]);
  expect(process.env.HTTPS_PROXY).toBe(inherited);
});
