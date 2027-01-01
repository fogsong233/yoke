import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { reportedTokens, addTokens } from "../src/telemetry";
import { qoderTelemetry } from "../src/drivers/qoder/telemetry";
import { ClaudeSession } from "../src/drivers/claude/session";
import { CodexSession } from "../src/drivers/codex/session";
import { CursorSession } from "../src/drivers/cursor/session";
import { AgySession } from "../src/drivers/agy/session";
import { claudeTelemetry } from "../src/drivers/claude/telemetry";
import { hasInlineThinkMarkup, inspectRoute } from "../src/fingerprint/route";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { RpcMessage } from "../src/drivers/codex/app-server";

function recorded<T>(name: string): T[] {
  return readFileSync(resolve(__dirname, "../../node/tests/snap", name + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { frame?: T }).frame)
    .filter((frame) => frame !== undefined);
}

it("preserves an explicit zero and rejects numbers with missing or malformed components", () => {
  const a = reportedTokens({ inputTokens: 0, cacheReadTokens: 8, reasoningTokens: "2" });
  const b = reportedTokens({ inputTokens: 4, outputTokens: 2, cacheReadTokens: 1 });
  expect(a).toMatchObject({ inputTokens: 0, reasoningTokens: null });
  expect(addTokens(a, b)).toMatchObject({
    inputTokens: 4,
    outputTokens: null,
    cacheReadTokens: 9,
  });
});

it("marks zero-filled Qoder token counters as unavailable when the recorded turn consumed credits", () => {
  const result = recorded<Parameters<typeof qoderTelemetry>[0] & { type: string }>(
    "qoder/panel",
  ).find((frame) => frame.type === "result");
  if (!result) throw Error("Missing Qoder result in recording");
  const telemetry = qoderTelemetry(result, "qoder/auto");
  expect(telemetry.usage).toEqual([
    {
      model: null,
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheCreationTokens: null,
      reasoningTokens: null,
      completeness: "unavailable",
    },
  ]);
  expect(telemetry.fingerprint).toMatchObject({ status: "inconclusive", protocol: "agent-sdk" });
});

it("starts a new fingerprint after aborting a query and switching models", () => {
  const start = (frames: SDKMessage[]) =>
    frames
      .filter((frame) => frame.type === "stream_event")
      .find((frame) => frame.event.type === "message_start");
  const observed = start(recorded<SDKMessage>("claude/interrupt-bg"));
  const next = recorded<SDKMessage>("claude/two-turns");
  const nextStart = start(next);
  const result = next.find((frame) => frame.type === "result");
  if (!observed || !nextStart || !result) throw Error("Missing Claude turn frames");
  const session = new ClaudeSession({ cwd: __dirname, model: "claude-opus-5-5" });
  session["handlePartialMessage"](observed);
  session.abort();
  session.setModel("claude-sonnet-5", undefined, false);
  const reports: unknown[] = [];
  session.on("turnTelemetry", (report) => reports.push(report));
  session["handlePartialMessage"](nextStart);
  session["handleResult"](result);
  expect(reports).toHaveLength(1);
  expect(reports[0]).toMatchObject({
    requestedModel: "claude-sonnet-5",
    fingerprint: { status: "consistent", observedModels: ["claude-sonnet-5"] },
  });
});

it("flags missing thinking signature, inline <think> markup, and strips base URL credentials", () => {
  const route = inspectRoute({
    env: {
      ANTHROPIC_BASE_URL: "https://user:pass@relay.example.com/v1/messages?key=secret",
      HTTPS_PROXY: "http://127.0.0.1:7897",
    },
    baseUrlVars: ["ANTHROPIC_BASE_URL"],
  });
  expect(route).toEqual({
    kind: "custom-and-proxied",
    endpointOrigin: "https://relay.example.com",
    proxied: true,
  });

  const unsigned = claudeTelemetry(
    { stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } },
    "claude-opus-5-5",
    new Set(["claude-opus-5-5"]),
    "reasoning-present",
    [],
    { route },
  );
  expect(unsigned.fingerprint.status).toBe("mismatch");
  expect(unsigned.fingerprint.anomalies).toContain("missing-thinking-signature");
  expect(unsigned.fingerprint.route).toEqual(route);

  const spoofed = claudeTelemetry(
    { stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } },
    "claude-opus-5-5",
    new Set(["claude-opus-5-5"]),
    null,
    [],
    { route, inlineThinkMarkup: true },
  );
  expect(spoofed.fingerprint.status).toBe("mismatch");
  expect(spoofed.fingerprint.anomalies).toContain("inline-think-markup");
});

it("extracts observed model and provider from recorded Codex thread frames", async () => {
  const frames = recorded<RpcMessage>("codex/resume");
  const startReply = frames.find((frame) => frame.id === 2 && frame.result);
  const settings = frames.find((frame) => frame.method === "thread/settings/updated");
  if (!startReply || !settings) throw Error("Missing recorded Codex frames");
  let receive!: (message: RpcMessage) => void;
  CodexSession.hooks = {
    transport: () => ({
      onMessage(listener) {
        receive = listener;
      },
      onClose() {},
      close() {},
      write({ id, method }) {
        if (id === undefined || !method) return;
        queueMicrotask(() => {
          if (method === "initialize") {
            receive({ id, result: {} });
          } else if (method === "thread/start") {
            receive({ ...startReply, id });
            receive(settings);
          } else if (method === "turn/start") {
            receive({ id, result: { turn: { id: "turn-1", status: "inProgress" } } });
            receive({
              method: "turn/started",
              params: {
                threadId: "01a19c3c-033e-79b1-bbe8-30df8624219c",
                turn: { id: "turn-1", status: "inProgress" },
              },
            });
            receive({
              method: "thread/tokenUsage/updated",
              params: {
                threadId: "01a19c3c-033e-79b1-bbe8-30df8624219c",
                turnId: "turn-1",
                tokenUsage: {
                  total: {
                    totalTokens: 20,
                    inputTokens: 15,
                    cachedInputTokens: 0,
                    cacheWriteInputTokens: 0,
                    outputTokens: 5,
                    reasoningOutputTokens: 0,
                  },
                  last: {
                    totalTokens: 20,
                    inputTokens: 15,
                    cachedInputTokens: 0,
                    cacheWriteInputTokens: 0,
                    outputTokens: 5,
                    reasoningOutputTokens: 0,
                  },
                  modelContextWindow: 128000,
                },
              },
            });
            receive({
              method: "turn/completed",
              params: {
                threadId: "01a19c3c-033e-79b1-bbe8-30df8624219c",
                turn: { id: "turn-1", status: "completed" },
              },
            });
          }
        });
      },
    }),
  };
  try {
    const session = new CodexSession({
      cwd: __dirname,
      model: "gpt-6-luna",
      probeMode: true,
    });
    const reports: Array<{ fingerprint: Record<string, unknown> }> = [];
    session.on("turnTelemetry", (report: { fingerprint: Record<string, unknown> }) =>
      reports.push(report),
    );
    await session.send("hi");
    expect(reports).toHaveLength(1);
    expect(reports[0].fingerprint).toMatchObject({
      status: "consistent",
      observedModels: ["gpt-6-luna"],
      route: { reportedProvider: "openai_https" },
    });
  } finally {
    CodexSession.hooks = null;
  }
});

it("extracts applied model from recorded agy session config frames", async () => {
  const frames = recorded<RpcMessage>("agy/turn");
  const configUpdate = frames.find(
    (frame) =>
      frame.method === "session/update" &&
      (frame.params as { update?: { sessionUpdate?: string } } | undefined)?.update
        ?.sessionUpdate === "config_option_update",
  );
  const promptReply = frames.find((frame) => frame.id === 5 && frame.result);
  if (!configUpdate || !promptReply) throw Error("Missing recorded agy frames");
  let receive!: (message: RpcMessage) => void;
  AgySession.hooks = {
    transport: () => ({
      onMessage(listener) {
        receive = listener;
      },
      onClose() {},
      close() {},
      write({ id, method }) {
        if (id === undefined || !method) return;
        queueMicrotask(() => {
          if (method === "initialize") {
            receive({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
          } else if (method === "session/new") {
            receive({
              id,
              result: {
                sessionId: "agy-s1",
                configOptions: [
                  {
                    id: "model",
                    category: "model",
                    type: "select",
                    currentValue: "gemini-3.8-flash",
                  },
                ],
              },
            });
          } else if (method === "session/set_config_option") {
            receive({ id, result: { configOptions: [] } });
          } else if (method === "session/prompt") {
            receive({
              method: "session/update",
              params: {
                ...((configUpdate.params ?? {}) as Record<string, unknown>),
                sessionId: "agy-s1",
              },
            });
            receive({ ...promptReply, id });
          }
        });
      },
    }),
  };
  try {
    const session = new AgySession({
      cwd: __dirname,
      model: "agy/gemini-3.8-flash",
      probeMode: true,
    });
    const reports: Array<{ fingerprint: Record<string, unknown> }> = [];
    session.on("turnTelemetry", (report: { fingerprint: Record<string, unknown> }) =>
      reports.push(report),
    );
    await session.send("hi");
    expect(reports).toHaveLength(1);
    expect(reports[0].fingerprint).toMatchObject({
      status: "consistent",
      observedModels: ["gemini-3.8-flash"],
    });
  } finally {
    AgySession.hooks = null;
  }
});

it("checks explicit Qoder model ids while keeping qoder/auto inconclusive", () => {
  const result = {
    stop_reason: "end_turn",
    usage: { input_tokens: 12, output_tokens: 4 },
  };
  expect(
    qoderTelemetry(result, "qoder/qwen3-coder", new Set(["qwen3-coder"])).fingerprint.status,
  ).toBe("consistent");
  expect(
    qoderTelemetry(result, "qoder/qwen3-coder", new Set(["other-model"])).fingerprint,
  ).toMatchObject({
    status: "mismatch",
    anomalies: ["model-id-mismatch"],
  });
  expect(qoderTelemetry(result, "qoder/auto", new Set(["qwen3-coder"])).fingerprint.status).toBe(
    "inconclusive",
  );
});

it("does not flag fenced <think> examples or emit endpointOrigin longer than 200 characters", () => {
  expect(hasInlineThinkMarkup("```xml\n<think>example</think>\n```")).toBe(false);
  expect(hasInlineThinkMarkup("<think>leaked</think>\n42")).toBe(true);
  const longRoute = inspectRoute({
    env: { ANTHROPIC_BASE_URL: `https://${"a".repeat(200)}.example.com` },
    baseUrlVars: ["ANTHROPIC_BASE_URL"],
  });
  expect(longRoute.endpointOrigin).toBeUndefined();
});

it("isolates probeMode across Claude, Codex, Cursor, and agy and clears stale Codex observedModel on setModel", async () => {
  // Claude: tools: [], no hooks, no mcpServers.
  let claudeOptions: Record<string, unknown> | undefined;
  const origClaudeSdk = ClaudeSession.sdk;
  ClaudeSession.sdk = {
    query: (input: { options?: Record<string, unknown> }) => {
      claudeOptions = input.options;
      return {
        async *[Symbol.asyncIterator]() {
          await Promise.resolve();
          yield {
            type: "result",
            subtype: "success",
            stop_reason: "end_turn",
            result: "42",
            usage: { input_tokens: 1, output_tokens: 1 },
          };
        },
        close() {},
        interrupt: () => Promise.resolve(),
        supportedCommands: () => Promise.resolve([]),
      } as unknown as ReturnType<NonNullable<typeof ClaudeSession.sdk>["query"]>;
    },
  };
  try {
    const claude = new ClaudeSession({
      cwd: __dirname,
      model: "claude-opus-5-5",
      probeMode: true,
      effort: "low",
    });
    claude.setPanelTools({
      instructions: "panel",
      tools: [
        {
          name: "secret",
          description: "secret",
          shape: {},
          subagentRefusal: "nope",
          handler: () => Promise.resolve("ok"),
        },
      ],
    });
    await claude.send("hi");
    expect(claudeOptions?.tools).toEqual([]);
    expect(claudeOptions?.effort).toBe("low");
    expect(claudeOptions?.thinking).toBeUndefined();
    expect(claudeOptions?.hooks).toBeUndefined();
    expect(claudeOptions?.mcpServers).toBeUndefined();
  } finally {
    ClaudeSession.sdk = origClaudeSdk;
  }

  // Codex: read-only sandbox, no dynamicTools/mcp_servers, and setModel clears stale observedModel.
  let startParams: Record<string, unknown> | undefined;
  let receive!: (message: RpcMessage) => void;
  let codexTurn = 0;
  CodexSession.hooks = {
    transport: () => ({
      onMessage(listener) {
        receive = listener;
      },
      onClose() {},
      close() {},
      write({ id, method, params }) {
        if (id === undefined || !method) return;
        if (method === "thread/start") startParams = params as Record<string, unknown>;
        queueMicrotask(() => {
          if (method === "initialize") {
            receive({ id, result: {} });
          } else if (method === "thread/start") {
            receive({
              id,
              result: {
                thread: { id: "t-iso", model: "gpt-6-luna", modelProvider: "openai_https" },
              },
            });
          } else if (method === "turn/start") {
            codexTurn++;
            const tid = `turn-${codexTurn}`;
            receive({ id, result: { turn: { id: tid, status: "inProgress" } } });
            receive({
              method: "turn/started",
              params: { threadId: "t-iso", turn: { id: tid, status: "inProgress" } },
            });
            receive({
              method: "turn/completed",
              params: { threadId: "t-iso", turn: { id: tid, status: "completed" } },
            });
          }
        });
      },
    }),
  };
  try {
    const codex = new CodexSession({ cwd: __dirname, model: "gpt-6-luna", probeMode: true });
    codex.setLaunch({
      mcpServers: { x: { transport: "stdio", command: "node", args: [] } },
    });
    const reports: Array<{ fingerprint: { status: string; observedModels: string[] } }> = [];
    codex.on("turnTelemetry", (r: { fingerprint: { status: string; observedModels: string[] } }) =>
      reports.push(r),
    );
    await codex.send("first");
    expect(startParams?.sandbox).toBe("read-only");
    expect(startParams?.dynamicTools).toBeUndefined();
    expect(
      (startParams?.config as Record<string, unknown> | undefined)?.mcp_servers,
    ).toBeUndefined();
    expect(reports[0].fingerprint.observedModels).toEqual(["gpt-6-luna"]);
    codex.setModel("gpt-6.2-sol", undefined, false);
    await codex.send("second");
    expect(reports[1].fingerprint.observedModels).toEqual([]);
    expect(reports[1].fingerprint.status).not.toBe("mismatch");
  } finally {
    CodexSession.hooks = null;
  }

  // Cursor: tools: [], empty settingSources, sandbox enabled, no systemPrompt; stopped() awaits dispose.
  let cursorOpts: Record<string, unknown> | undefined;
  let releaseRun!: () => void;
  let runStarted!: () => void;
  const runStartedPromise = new Promise<void>((res) => {
    runStarted = res;
  });
  let disposeStarted!: () => void;
  const disposeStartedPromise = new Promise<void>((res) => {
    disposeStarted = res;
  });
  let releaseDispose!: () => void;
  let disposeFinished = false;
  const origCursorSdk = CursorSession.sdk;
  CursorSession.sdk = {
    Cursor: { configure() {} },
    Agent: {
      create(opts: Record<string, unknown>) {
        cursorOpts = opts;
        return Promise.resolve({
          agentId: "c-1",
          send: () => {
            return Promise.resolve({
              cancel: () => {
                releaseRun();
                return Promise.resolve();
              },
              wait: () =>
                new Promise((resolveRun) => {
                  releaseRun = () => resolveRun({ status: "cancelled" });
                  runStarted();
                }),
            });
          },
          [Symbol.asyncDispose]: () => {
            disposeStarted();
            return new Promise<void>((res) => {
              releaseDispose = () => {
                disposeFinished = true;
                res();
              };
            });
          },
        });
      },
      resume: () => {
        throw new Error("unexpected resume");
      },
    },
  } as unknown as typeof CursorSession.sdk;
  try {
    const cursor = new CursorSession({
      cwd: __dirname,
      model: "cursor/claude-4.5-sonnet",
      probeMode: true,
      systemPrompt: "should be omitted",
      providerEnv: { CURSOR_API_KEY: "test-key" },
    });
    const sendPromise = cursor.send("hi");
    await runStartedPromise;
    cursor.abort();
    const stopPromise = cursor.stopped();
    await disposeStartedPromise;
    expect(disposeFinished).toBe(false);
    releaseDispose();
    await stopPromise;
    await sendPromise;
    expect(disposeFinished).toBe(true);
    expect(cursorOpts?.tools).toEqual([]);
    expect(cursorOpts?.systemPrompt).toBeUndefined();
    expect(cursorOpts?.local).toMatchObject({
      settingSources: [],
      sandboxOptions: { enabled: true },
    });
  } finally {
    CursorSession.sdk = origCursorSdk;
  }

  // agy: omits --dangerously-skip-permissions even with hostTasks=true, and empty mcpServers.
  let agyArgs: string[] = [];
  let newParams: Record<string, unknown> | undefined;
  let agyReceive!: (message: RpcMessage) => void;
  AgySession.hooks = {
    transport: (_session, args) => {
      agyArgs = args;
      return {
        onMessage(listener) {
          agyReceive = listener;
        },
        onClose() {},
        close() {},
        write({ id, method, params }) {
          if (id === undefined || !method) return;
          if (method === "session/new") newParams = params as Record<string, unknown>;
          queueMicrotask(() => {
            if (method === "initialize") {
              agyReceive({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
            } else if (method === "session/new") {
              agyReceive({ id, result: { sessionId: "agy-iso", configOptions: [] } });
            } else if (method === "session/set_config_option") {
              agyReceive({ id, result: { configOptions: [] } });
            } else if (method === "session/prompt") {
              agyReceive({ id, result: { stopReason: "end_turn" } });
            }
          });
        },
      };
    },
  };
  try {
    const agy = new AgySession({ cwd: __dirname, model: "agy/gemini-3.8-flash", probeMode: true });
    await agy.send("hi");
    expect(agyArgs).not.toContain("--dangerously-skip-permissions");
    expect(newParams?.mcpServers).toEqual([]);
  } finally {
    AgySession.hooks = null;
  }
});

it("stops an isolated Cursor probe while the worker is waiting for the SDK send receipt", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "cursor-probe-send-"));
  const entrypoint = join(cwd, "sdk.cjs");
  const disposed = join(cwd, "disposed");
  await writeFile(
    entrypoint,
    `
    exports.Cursor = { configure() {} };
    exports.Agent = { async create() {
      return {
        agentId: "cursor-probe",
        send(_prompt, { onDelta }) {
          onDelta({ update: { type: "text-delta", text: "Sending" } });
          return new Promise(() => {});
        },
        async [Symbol.asyncDispose]() { require("node:fs").writeFileSync(${JSON.stringify(disposed)}, "closed"); },
      };
    } };
  `,
  );
  const cursor = new CursorSession({
    cwd,
    model: "cursor/claude-4.5-sonnet",
    probeMode: true,
    providerEnv: { CURSOR_API_KEY: "fixture" },
  });
  cursor.setLaunch({ sdkEntrypoint: entrypoint });
  try {
    const text = once(cursor, "event");
    const send = cursor.send("sample");
    expect((await text)[0]).toMatchObject({ kind: "text_delta", content: "Sending" });
    cursor.abort();
    await Promise.all([send, cursor.stopped()]);
    expect(readFileSync(disposed, "utf8")).toBe("closed");
  } finally {
    cursor.abort();
    await cursor.stopped();
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
