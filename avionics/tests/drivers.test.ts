import { join } from "node:path";
import { expect, it } from "vitest";
import {
  BUILTIN_CAPABILITIES,
  createBuiltinDrivers,
  createAvionics,
  proxyEnv,
  type UsageStats,
} from "../src";
import { cursorWorker } from "../src/drivers/cursor/worker";
import { asRecord } from "../src/transport/json-rpc";

const usage: UsageStats = {
  inputTokens: 11,
  outputTokens: 3,
  cacheReadTokens: 8,
  cacheCreationTokens: 2,
  turns: 2,
  durationMs: 500,
};

it("registers all native drivers with distinct capabilities and model catalogs", async () => {
  const drivers = createBuiltinDrivers();
  const avionics = createAvionics({ drivers });
  expect(avionics.drivers()).toEqual(["claude", "codex", "cursor", "agy", "qoder"]);
  expect(avionics.driver("codex").capabilities).toMatchObject({
    steer: "native",
    mcp: ["stdio"],
    autoUpdate: true,
  });
  expect(avionics.driver("claude").capabilities).toMatchObject({
    scheduledWake: true,
    backgroundTasks: true,
    fastMode: true,
  });
  expect(avionics.driver("cursor").capabilities.autoUpdate).toBe(false);
  expect(avionics.driver("agy").capabilities.mcp).toEqual(["stdio"]);
  expect(avionics.driver("qoder").capabilities.effort).toEqual([]);
  for (const driver of drivers) {
    expect((await driver.models()).every((model) => model.driver === driver.id)).toBe(true);
    expect(driver.capabilities).toEqual(
      BUILTIN_CAPABILITIES[driver.id as keyof typeof BUILTIN_CAPABILITIES],
    );
    expect(() =>
      driver.open({ driver: driver.id, cwd: process.cwd(), policy: { network: "deny" } }),
    ).toThrow("cannot enforce");
  }
  await avionics.dispose();
});

it("does not deliver a previous Cursor turn's late updates through the proxy worker", async () => {
  const sdk = join(__dirname, "fixtures", "cursor.mjs");
  const agent = await cursorWorker({ apiKey: "fixture" }, proxyEnv(false), undefined, sdk);
  try {
    const next: unknown[] = [];
    await (await agent.send("first")).wait();
    const second = await agent.send("second", {
      onDelta: ({ update }) => {
        next.push(asRecord(update).text);
      },
    });
    await second.wait();
    expect(next).toEqual(["second"]);
  } finally {
    await agent[Symbol.asyncDispose]();
  }
});

it("loads each backend's persisted id and usage and round-trips private continuation state in opaque", async () => {
  const drivers = createBuiltinDrivers();
  const avionics = createAvionics({ drivers });
  try {
    for (const driver of drivers) {
      const opaque = {
        ...(driver.id === "cursor" && { panelInstructions: "agent remembered" }),
        ...(driver.id === "agy" && {
          mediaContext: { bytes: 100, files: 2 },
          pendingTaskNotes: [
            {
              id: "t1",
              command: "test",
              end: {
                exitCode: 0,
                signal: null,
                output: "ok",
                log: "",
                durationMs: 2,
                stopped: false,
              },
            },
          ],
        }),
      };
      const saved = {
        driver: driver.id,
        sessionId: "existing",
        usage,
        spec: { driver: driver.id, cwd: process.cwd() },
        opaque,
      };
      const session = avionics.resume(saved);
      expect(session.id).toBe("existing");
      expect(session.snapshot()).toMatchObject(saved);
      expect(session.snapshot().spec).not.toHaveProperty("panelInstructions");
      expect(session.snapshot()).not.toHaveProperty("mediaContext");
      expect(session.snapshot()).not.toHaveProperty("pendingTaskNotes");
    }
  } finally {
    await avionics.dispose();
  }
});

it("isolates Cursor SDK proxy state while relaying updates and host tool callbacks", async () => {
  const sdk = join(__dirname, "fixtures", "cursor.mjs");
  const env = process.env.HTTPS_PROXY;
  const shared = proxyEnv({ url: "http://127.0.0.1:8040" });
  const direct = proxyEnv(false);
  const a = await cursorWorker({ apiKey: "local-fake" }, shared, "proxy-cursor", sdk);
  const b = await cursorWorker({ apiKey: "local-fake" }, direct, "direct-cursor", sdk);
  try {
    const deltas: string[] = [];
    const run = async (agent: typeof a) => {
      const handle = await agent.send("test", {
        onDelta: ({ update }) => {
          deltas.push(update.type);
        },
        local: { customTools: { echo: { execute: (_args, context) => context.sessionId ?? "" } } },
      });
      return handle.wait();
    };
    const output = await Promise.all([run(a), run(b)]);
    expect(output[0]).toMatchObject({ env: "http://127.0.0.1:8040/", tool: "proxy-cursor" });
    expect(output[1]).toMatchObject({ env: null, tool: "direct-cursor" });
    expect(deltas).toEqual(["text-delta", "text-delta"]);
    expect(process.env.HTTPS_PROXY).toBe(env);
  } finally {
    await Promise.all([a[Symbol.asyncDispose](), b[Symbol.asyncDispose]()]);
  }
});
