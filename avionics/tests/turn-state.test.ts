import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
import { BaseTurnHandle, isToolActive, type AvionicsEvent } from "../src";
import { emitTool, nativeToolEvent } from "../src/drivers/shared/tool-event";

const start = {
  kind: "tool_use",
  toolName: "Read",
  toolUseId: "same",
  content: "reading",
} as const;
const result = { kind: "tool_result", toolUseId: "same", content: "one" } as const;
const child = (innerEvent: AvionicsEvent): AvionicsEvent => ({
  kind: "subagent_progress",
  subagent: { taskId: "worker", description: "", innerEvent },
});

it("replays a synchronous prefix and exposes each later transition before the callback", async () => {
  const turn = new BaseTurnHandle("observed");
  turn.emit(start);
  const seen: string[][] = [];
  turn.on((event) => {
    const state = turn.state();
    seen.push([event.kind, state.status, state.tools[0].status]);
  });
  const first: string[] = [];
  const remove = turn.on((event) => first.push(event.kind));
  remove();
  turn.emit(result);
  turn.emit({ kind: "result", content: "ok" });
  expect(seen).toEqual([
    ["tool_use", "running", "in_progress"],
    ["tool_result", "running", "completed"],
    ["result", "completed", "completed"],
  ]);
  expect(first).toEqual(["tool_use"]);
  const replay: AvionicsEvent[] = [];
  turn.on((event) => replay.push(event));
  const events: AvionicsEvent[] = [];
  for await (const event of turn) events.push(event);
  expect(replay).toEqual(events);
});

it("appends standalone text once and retains streamed block summaries only for replay", async () => {
  const turn = new BaseTurnHandle("blocks");
  turn.emit({ kind: "text_delta", content: "one" });
  turn.emit({ kind: "text", content: "one", streamed: true });
  turn.emit({ kind: "text", content: "two" });
  turn.emit({ kind: "text", content: "two" });
  turn.emit({ kind: "result", content: "" });
  expect((await turn.result).content).toBe("onetwotwo");
});

it("keeps one call per scope, merges sparse fields and makes final results sticky", async () => {
  const turn = new BaseTurnHandle("turn");
  turn.emit({ ...start, status: "pending", startedAt: 10, rawInput: { path: "one" } });
  turn.emit({ kind: "tool_progress", toolUseId: "same", content: "ready" });
  const early = turn.state();
  expect(early.tools[0].status).toBe("pending");
  turn.emit({ kind: "tool_progress", toolUseId: "same", status: "in_progress" });
  turn.emit({ kind: "tool_progress", toolUseId: "same", status: "pending" });
  expect(turn.tool("same")?.status).toBe("in_progress");
  turn.emit({ ...start, toolUseId: "other" });
  turn.emit({ ...result, toolUseId: "other", isError: true });
  turn.emit({ ...result, rawOutput: { lines: 7 }, durationMs: 14 });
  turn.emit({ ...result, isError: true, content: "late" });
  turn.emit(start);
  turn.emit({ kind: "result", content: "ok" });
  await turn.result;
  expect(turn.state()).toMatchObject({
    status: "completed",
    tools: [
      {
        toolName: "Read",
        status: "completed",
        startedAt: 10,
        rawInput: { path: "one" },
        rawOutput: { lines: 7 },
        durationMs: 14,
        content: "one",
      },
      { toolUseId: "other", status: "failed" },
    ],
  });
  expect(early.tools[0].status).toBe("pending");
  expect(early.tools.every(isToolActive)).toBe(true);
});

it("tracks nested and resumed tasks without merging identical tool ids", () => {
  const turn = new BaseTurnHandle("scope");
  turn.emit(start);
  turn.emit({
    kind: "subagent_start",
    toolUseId: "spawn",
    subagent: { taskId: "worker", description: "first" },
  });
  turn.emit(child(start));
  turn.emit(child(child(start)));
  turn.emit(child(child(result)));
  turn.emit({
    kind: "subagent_done",
    subagent: { taskId: "worker", description: "", status: "stopped", summary: "pause" },
  });
  const stopped = turn.state().agents[0];
  expect(stopped).toMatchObject({
    toolUseId: "spawn",
    description: "first",
    status: "stopped",
    tools: [{ status: "cancelled" }],
    agents: [{ tools: [{ status: "completed" }] }],
  });
  turn.emit({
    kind: "subagent_start",
    toolUseId: "resume",
    subagent: { taskId: "worker", description: "again" },
  });
  turn.emit(child({ ...start, toolUseId: "new" }));
  turn.emit({ kind: "result", content: "", interrupted: true });
  expect(turn.state()).toMatchObject({
    status: "interrupted",
    tools: [{ status: "cancelled" }],
    agents: [
      {
        description: "again",
        toolUseId: "resume",
        tools: [{ status: "cancelled" }, { status: "cancelled" }],
      },
    ],
  });
  expect(turn.state().agents[0].summary).toBeUndefined();
  expect(stopped.tools).toHaveLength(1);
});

it("does not guess missing ids or leave pending calls after a direct finish or failure", () => {
  const turn = new BaseTurnHandle("failed");
  turn.emit({ ...start, toolUseId: undefined });
  turn.emit(start);
  turn.emit({ kind: "error", content: "failed" });
  turn.emit(result);
  expect(turn.state()).toMatchObject({ status: "failed", tools: [{ status: "incomplete" }] });
  const done = new BaseTurnHandle("done");
  done.emit(start);
  done.finish({ content: "done", interrupted: false });
  expect(done.state().tools[0].status).toBe("incomplete");
});

it("keeps raw SDK payloads out of every argument forwarded by a native host", () => {
  const backend = new EventEmitter();
  const forwarded: unknown[][] = [];
  const local: unknown[][] = [];
  const raw = { rawInput: { private: "value" } };
  backend.on("event", (...args) => forwarded.push(args));
  emitTool(backend, start, raw);
  backend.on(nativeToolEvent, (...args) => local.push(args));
  emitTool(backend, start, raw);
  expect(forwarded).toEqual([[start]]);
  expect(local).toEqual([[start, raw]]);
});
