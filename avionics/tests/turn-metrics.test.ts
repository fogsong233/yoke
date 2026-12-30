import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  BackgroundUpdater,
  BaseTurnHandle,
  SlotStore,
  createCodexDriver,
  type AvionicsEvent,
  type TurnHandle,
} from "../src";
import { ManagedSession } from "../src/update/managed-session";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function replay(turn: TurnHandle) {
  const events: AvionicsEvent[] = [];
  for await (const event of turn) events.push(event);
  return events;
}

it("times the first main-agent milestones on emission and preserves replay", async () => {
  const turn = new BaseTurnHandle("one");
  const events: AvionicsEvent[] = [
    { kind: "thinking_delta", content: "thinking" },
    { kind: "text_delta", content: "  " },
    {
      kind: "subagent_progress",
      subagent: {
        taskId: "child",
        description: "child",
        agentType: "worker",
        innerEvent: { kind: "text", content: "nested" },
      },
    },
    { kind: "tool_result", content: "output" },
    { kind: "tool_use", toolName: "Read", content: "read" },
    { kind: "text_delta", content: "hello" },
    { kind: "text_delta", content: "!" },
    { kind: "result", content: "" },
  ];
  expect(turn.metrics).toEqual({});
  for (const event of events) {
    vi.advanceTimersByTime(10);
    turn.emit(event);
  }
  const expected = { firstEventMs: 10, firstToolMs: 50, firstTextMs: 60, durationMs: 80 };
  expect(turn.metrics).toEqual(expected);
  expect((await turn.result).content).toBe("  hello!");
  vi.advanceTimersByTime(500);
  expect(await replay(turn)).toEqual(events);
  expect(await replay(turn)).toEqual(events);
  expect(turn.metrics).toEqual(expected);
});

it("retains zero offsets and stops timing a tool-only turn on error", async () => {
  const turn = new BaseTurnHandle("two");
  const tool = { kind: "tool_use", toolName: "Read", content: "read" } as const;
  turn.emit(tool);
  const pending = turn.metrics;
  vi.advanceTimersByTime(15);
  turn.emit(tool);
  turn.emit({ kind: "error", content: "failed" });
  vi.advanceTimersByTime(15);
  turn.emit({ kind: "text", content: "late" });
  turn.finish({ content: "ignored", interrupted: true });
  expect(pending).toEqual({ firstEventMs: 0, firstToolMs: 0 });
  expect(turn.metrics).toEqual({ ...pending, durationMs: 15 });
  expect((await turn.result).error).toBe("failed");
});

it("records duration alone when a driver finishes without emitting events", () => {
  const turn = new BaseTurnHandle("three");
  vi.advanceTimersByTime(7);
  turn.finish({ content: "done", interrupted: false });
  expect(turn.metrics).toEqual({ durationMs: 7 });
});

function managed() {
  const updater = new BackgroundUpdater({
    store: new SlotStore("/unused"),
    policy: { enabled: false },
    harnesses: {},
  });
  vi.spyOn(updater, "current").mockReturnValue(undefined);
  const driver = createCodexDriver();
  const spec = { driver: driver.id, cwd: process.cwd() };
  const inner = driver.open(spec);
  inner.ready = () => {
    vi.advanceTimersByTime(25);
    return Promise.resolve();
  };
  inner.send = () => {
    const turn = new BaseTurnHandle("inner");
    vi.advanceTimersByTime(10);
    turn.emit({ kind: "text", content: "answer" });
    turn.emit({ kind: "result", content: "" });
    return turn;
  };
  return new ManagedSession({ ...driver, open: () => inner }, updater, spec, {});
}

it("includes startup in managed turn timings and counts a complete text event", async () => {
  const session = managed();
  const turn = session.send({ text: "hello" });
  expect(session.state()).toMatchObject({ isRunning: true, runState: "working" });
  expect((await turn.result).content).toBe("answer");
  expect(session.state()).toMatchObject({ isRunning: false, runState: "idle" });
  expect(turn.metrics).toEqual({ firstEventMs: 35, firstTextMs: 35, durationMs: 35 });
  await session.close();
});

it("updates the managed turn before a session observer reads it", async () => {
  const updater = new BackgroundUpdater({
    store: new SlotStore("/unused"),
    policy: { enabled: false },
    harnesses: {},
  });
  vi.spyOn(updater, "current").mockReturnValue(undefined);
  const driver = createCodexDriver();
  const spec = { driver: driver.id, cwd: process.cwd() };
  const inner = driver.open(spec);
  const source = new BaseTurnHandle("source");
  let notify!: (event: AvionicsEvent) => void;
  inner.on = (listener) => {
    notify = listener;
    return () => {};
  };
  inner.ready = () => Promise.resolve();
  inner.send = () => {
    queueMicrotask(() => {
      const events: AvionicsEvent[] = [
        { kind: "tool_use", toolUseId: "id", toolName: "Read", content: "Read" },
        { kind: "tool_result", toolUseId: "id", content: "read" },
        { kind: "result", content: "ok" },
      ];
      for (const event of events) {
        source.emit(event);
        notify(event);
      }
    });
    return source;
  };
  const session = new ManagedSession({ ...driver, open: () => inner }, updater, spec, {});
  const observed: string[][] = [];
  const turn = session.send({ text: "run" });
  session.on((event) => {
    const state = turn.state();
    observed.push([event.kind, state.status, state.tools[0]?.status]);
  });
  await turn.result;
  expect(observed).toEqual([
    ["tool_use", "running", "in_progress"],
    ["tool_result", "running", "completed"],
    ["result", "completed", "completed"],
  ]);
  await session.close();
});

it("counts the terminal event when aborted during managed startup", async () => {
  const session = managed();
  const turn = session.send({ text: "hello" });
  await session.abort();
  expect((await turn.result).interrupted).toBe(true);
  expect(turn.metrics).toEqual({ firstEventMs: 25, durationMs: 25 });
  await session.close();
});
