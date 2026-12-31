import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  BaseTurnHandle,
  DEFAULT_TURN_IDLE_TIMEOUT_MS,
  createAcpDriver,
  createAvionics,
  createCodexDriver,
  type DriverCapabilities,
} from "../src";
import type { RpcMessage } from "../src/drivers/codex/app-server";
import { CodexSession } from "../src/drivers/codex/session";

const capabilities = {
  steer: "none",
  effort: [],
  fastMode: false,
  attachments: [],
  mcp: ["stdio"],
  backgroundTasks: false,
  scheduledWake: false,
  autoUpdate: false,
} as const satisfies DriverCapabilities;

afterEach(() => {
  CodexSession.hooks = null;
  vi.useRealTimers();
});

it("stalls only after the idle window passes with no tool or subagent running", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const handle = new BaseTurnHandle("turn");
  const stall = vi.fn();
  handle.watch(1_000, stall);
  await vi.advanceTimersByTimeAsync(900);
  handle.emit({ kind: "text_delta", content: "working" });
  await vi.advanceTimersByTimeAsync(900);
  expect(stall).not.toHaveBeenCalled();

  handle.emit({ kind: "tool_use", toolUseId: "t", toolName: "Bash", content: "npm test" });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(stall).not.toHaveBeenCalled();
  handle.emit({ kind: "tool_result", toolUseId: "t", content: "ok" });

  handle.emit({
    kind: "subagent_start",
    subagent: { taskId: "child", description: "review", status: "running" },
  });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(stall).not.toHaveBeenCalled();
  handle.emit({ kind: "subagent_done", subagent: { taskId: "child", description: "review" } });

  await vi.advanceTimersByTimeAsync(1_000);
  expect(stall).toHaveBeenCalledOnce();
});

it("disarms on completion and ignores a non-positive window", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const done = new BaseTurnHandle("done");
  const stall = vi.fn();
  done.watch(1_000, stall);
  expect(vi.getTimerCount()).toBe(1);
  done.emit({ kind: "error", content: "failed", code: "timeout" });
  expect(vi.getTimerCount()).toBe(0);
  expect(await done.result).toMatchObject({ error: "failed", errorCode: "timeout" });
  const off = new BaseTurnHandle("off");
  off.watch(0, stall);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(DEFAULT_TURN_IDLE_TIMEOUT_MS * 2);
  expect(stall).not.toHaveBeenCalled();
});

it("waits while the host reports pending work such as an approval", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const handle = new BaseTurnHandle("approval");
  const stall = vi.fn();
  let pending = true;
  handle.watch(1_000, stall, () => pending);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(stall).not.toHaveBeenCalled();
  pending = false;
  await vi.advanceTimersByTimeAsync(1_000);
  expect(stall).toHaveBeenCalledOnce();
  handle.emit({ kind: "text_delta", content: "late" });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(stall).toHaveBeenCalledOnce();
});

it("fails a wedged native turn with a typed timeout and recovers on the next turn", async () => {
  let processes = 0;
  CodexSession.hooks = {
    transport: () => {
      const wedged = processes++ === 0;
      let receive: (message: RpcMessage) => void;
      return {
        onMessage(listener) {
          receive = listener;
        },
        onClose() {},
        close() {},
        write({ id, method }) {
          if (id === undefined || !method) return;
          queueMicrotask(() => {
            if (method !== "turn/start") {
              receive({ id, result: { thread: { id: "main" } } });
              return;
            }
            receive({ id, result: { turn: { id: "turn", status: "inProgress" } } });
            if (wedged) return;
            receive({
              method: "turn/completed",
              params: { threadId: "main", turn: { id: "turn", status: "completed" } },
            });
          });
        },
      };
    },
  };
  const app = createAvionics({ drivers: [createCodexDriver()], turnIdleTimeoutMs: 1_000 });
  try {
    const session = app.open({ driver: "codex", cwd: process.cwd() });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const turn = session.send({ text: "hang" });
    const queued = session.dispatch({ text: "queued" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await turn.result).toMatchObject({
      errorCode: "timeout",
      error: "The harness showed no activity for 1 seconds, so the turn was stopped.",
    });
    vi.useRealTimers();
    expect((await (await queued).result).error).toBeUndefined();
    const next = await session.send({ text: "again" }).result;
    expect(next.error).toBeUndefined();
    expect(processes).toBe(2);
  } finally {
    await app.dispose();
  }
});

it("fails a silent ACP prompt with a typed timeout and keeps the session usable", async () => {
  const driver = createAcpDriver({
    id: "fixture",
    command: process.execPath,
    args: [join(__dirname, "fixtures", "acp.mjs")],
    capabilities,
  });
  const session = driver.open(
    { driver: driver.id, cwd: process.cwd() },
    { turnIdleTimeoutMs: 200 },
  );
  try {
    const result = await session.send({ text: "hold" }).result;
    expect(result).toMatchObject({ errorCode: "timeout", interrupted: false });
    expect(await session.send({ text: "new" }).result).toMatchObject({ content: "default:new" });
  } finally {
    await session.close();
  }
});
