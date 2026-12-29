import { EventEmitter } from "node:events";
import type { SDKMessage } from "@qodercn-ai/qodercn-agent-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { AgySession } from "../src/drivers/agy/session";
import { CodexSession } from "../src/drivers/codex/session";
import { CursorSession } from "../src/drivers/cursor/session";
import { QoderSession } from "../src/drivers/qoder/session";
import { extractToolInput } from "../src/drivers/shared/events";
import type { StreamEvent } from "../src/drivers/shared/session-state";

type NotificationSink = (method: string, params: Record<string, unknown>) => void;

class FakeCodexSession extends CodexSession {
  notify(method: string, params: Record<string, unknown>): void {
    (this as unknown as { onNotification: NotificationSink }).onNotification(method, params);
  }
}

class FakeAgySession extends AgySession {
  notify(method: string, params: Record<string, unknown>): void {
    (this as unknown as { onNotification: NotificationSink }).onNotification(method, params);
  }
}

class FakeCursorSession extends CursorSession {
  update(u: Record<string, unknown>): void {
    (this as unknown as { handleUpdate: (update: Record<string, unknown>) => void }).handleUpdate(
      u,
    );
  }
}

function collectEvents(emitter: EventEmitter): StreamEvent[] {
  const events: StreamEvent[] = [];
  emitter.on("event", (event: StreamEvent) => events.push(event));
  return events;
}

afterEach(() => {
  QoderSession.replay = null;
});

describe("extractToolInput", () => {
  it("normalizes Edit, Write, MultiEdit, NotebookEdit, and Bash and ignores read-only tools", () => {
    expect(
      extractToolInput({
        name: "Edit",
        input: { file_path: "/a.ts", old_string: "old", new_string: "new" },
      }),
    ).toEqual({
      tool: "Edit",
      file_path: "/a.ts",
      old_string: "old",
      new_string: "new",
    });

    expect(
      extractToolInput({
        name: "Write",
        input: { file_path: "/b.ts", content: "hello" },
      }),
    ).toEqual({
      tool: "Write",
      file_path: "/b.ts",
      old_string: undefined,
      new_string: undefined,
    });

    expect(
      extractToolInput({
        name: "MultiEdit",
        input: { file_path: "/c.ts", edits: [] },
      }),
    ).toEqual({
      tool: "Edit",
      file_path: "/c.ts",
    });

    expect(
      extractToolInput({
        name: "NotebookEdit",
        input: { notebook_path: "/nb.ipynb", file_path: "/fallback.ipynb" },
      }),
    ).toEqual({
      tool: "Edit",
      file_path: "/nb.ipynb",
    });

    expect(
      extractToolInput({
        name: "NotebookEdit",
        input: { file_path: "/fallback.ipynb" },
      }),
    ).toEqual({
      tool: "Edit",
      file_path: "/fallback.ipynb",
    });

    expect(
      extractToolInput({
        name: "Bash",
        input: { command: "git status" },
      }),
    ).toEqual({
      tool: "Bash",
      command: "git status",
    });

    expect(extractToolInput({ name: "Bash", input: { command: "   " } })).toBeUndefined();
    expect(extractToolInput({ name: "Read", input: { file_path: "/a.ts" } })).toBeUndefined();
    expect(extractToolInput({ name: "Grep", input: { pattern: "foo" } })).toBeUndefined();
    expect(extractToolInput({ name: "Glob", input: { pattern: "*.ts" } })).toBeUndefined();
    expect(extractToolInput({ name: "Edit" })).toBeUndefined();
  });
});

describe("driver toolInput emission", () => {
  it("emits structured toolInput for Codex fileChange and commandExecution", () => {
    const session = new FakeCodexSession({ cwd: "/repo" });
    session.sessionId = "thread-1";
    const events = collectEvents(session);

    session.notify("item/started", {
      threadId: "thread-1",
      item: {
        type: "fileChange",
        id: "fc-1",
        changes: [{ path: " /wt/a.ts ", kind: { type: "update" }, diff: "" }],
        status: "inProgress",
      },
    });
    session.notify("item/started", {
      threadId: "thread-1",
      item: {
        type: "fileChange",
        id: "fc-2",
        changes: [
          { path: "/wt/a.ts", kind: { type: "update" }, diff: "" },
          { path: " ", kind: { type: "add" }, diff: "" },
          { path: "/wt/b.ts", kind: { type: "add" }, diff: "" },
        ],
        status: "inProgress",
      },
    });
    session.notify("item/started", {
      threadId: "thread-1",
      item: {
        type: "fileChange",
        id: "fc-empty",
        changes: [{ path: "   ", kind: { type: "update" }, diff: "" }],
        status: "inProgress",
      },
    });
    session.notify("item/started", {
      threadId: "thread-1",
      item: {
        type: "commandExecution",
        id: "cmd-1",
        command: "/bin/bash -lc 'cd /wt && npm test'",
        commandActions: [],
        status: "inProgress",
        aggregatedOutput: null,
        exitCode: null,
        durationMs: null,
      },
    });
    session.notify("item/started", {
      threadId: "thread-1",
      item: {
        type: "commandExecution",
        id: "cmd-empty",
        command: "   ",
        commandActions: [],
        status: "inProgress",
        aggregatedOutput: null,
        exitCode: null,
        durationMs: null,
      },
    });
    session.notify("item/started", {
      threadId: "thread-1",
      item: {
        type: "subAgentActivity",
        id: "sub-1",
        kind: "started",
        agentThreadId: "child-1",
        agentPath: "/root/worker",
      },
    });
    session.notify("item/started", {
      threadId: "child-1",
      item: {
        type: "commandExecution",
        id: "sub-cmd-1",
        command: "cd /wt-child && pnpm test",
        commandActions: [{ type: "unknown", command: "cd /wt-child && pnpm test" }],
        status: "inProgress",
        aggregatedOutput: null,
        exitCode: null,
        durationMs: null,
      },
    });

    const toolUses = events.filter((e) => e.kind === "tool_use");
    expect(toolUses.map((e) => e.toolInput)).toEqual([
      { tool: "Edit", file_path: "/wt/a.ts" },
      { tool: "Edit", file_path: "/wt/a.ts", file_paths: ["/wt/a.ts", "/wt/b.ts"] },
      undefined,
      { tool: "Bash", command: "cd /wt && npm test" },
      undefined,
    ]);

    const subProgress = events.find(
      (e) => e.kind === "subagent_progress" && e.subagent?._innerEvent?.kind === "tool_use",
    );
    expect(subProgress?.subagent?._innerEvent?.toolInput).toEqual({
      tool: "Bash",
      command: "cd /wt-child && pnpm test",
    });
  });

  it("emits structured toolInput for Agy edit_file, write_file, run_command, and panel.run", () => {
    const session = new FakeAgySession({ cwd: "/repo" });
    session.sessionId = "conv-1";
    const events = collectEvents(session);
    const sendCall = (toolCallId: string, name: string, args: Record<string, unknown>) =>
      session.notify("session/update", {
        sessionId: "conv-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId,
          name,
          status: "in_progress",
          args,
        },
      });

    sendCall("c1", "edit_file", { Path: "/wt/single.ts", Target: "a", Replacement: "b" });
    sendCall("c2", "edit_file", {
      Path: "/wt/multi.ts",
      Edits: [{ Target: "a", Replacement: "b" }],
    });
    sendCall("c3", "write_file", { Path: "/wt/new.ts", Content: "export {};" });
    sendCall("c4", "run_command", { CommandLine: "Set-Location /wt; git status" });
    sendCall("c5", "mcp_panel_run", { command: "cd /wt && npm test" });
    sendCall("c6", "call_mcp_tool", {
      ServerName: "panel",
      ToolName: "run",
      Arguments: { command: "cd /wt-lazy && npm test" },
    });
    sendCall("c7", "read_file", { Path: "/wt/read.ts" });

    expect(events.filter((e) => e.kind === "tool_use").map((e) => e.toolInput)).toEqual([
      { tool: "Edit", file_path: "/wt/single.ts", old_string: "a", new_string: "b" },
      { tool: "Edit", file_path: "/wt/multi.ts" },
      { tool: "Write", file_path: "/wt/new.ts", old_string: undefined, new_string: undefined },
      { tool: "Bash", command: "Set-Location /wt; git status" },
      { tool: "Bash", command: "cd /wt && npm test" },
      { tool: "Bash", command: "cd /wt-lazy && npm test" },
      undefined,
    ]);
  });

  it("emits structured toolInput for Cursor shell, write, and edit", () => {
    const session = new FakeCursorSession({ cwd: "/repo" });
    const events = collectEvents(session);

    session.update({
      type: "tool-call-started",
      callId: "k1",
      toolCall: { type: "shell", args: { command: "cd /wt && npm test" } },
    });
    session.update({
      type: "tool-call-started",
      callId: "k2",
      toolCall: { type: "write", args: { path: "/wt/out.ts", fileText: "hi" } },
    });
    session.update({
      type: "tool-call-started",
      callId: "k3",
      toolCall: { type: "edit", args: { path: "/wt/edit.ts" } },
    });
    session.update({
      type: "tool-call-started",
      callId: "k4",
      toolCall: { type: "read", args: { path: "/wt/read.ts" } },
    });

    expect(events.filter((e) => e.kind === "tool_use").map((e) => e.toolInput)).toEqual([
      { tool: "Bash", command: "cd /wt && npm test" },
      { tool: "Write", file_path: "/wt/out.ts", old_string: undefined, new_string: undefined },
      { tool: "Edit", file_path: "/wt/edit.ts" },
      undefined,
    ]);
  });

  it("emits structured toolInput for Qoder Edit, Write, MultiEdit, NotebookEdit, and Bash", async () => {
    const messages = [
      {
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "q1",
              name: "Edit",
              input: { file_path: "/wt/a.ts", old_string: "x", new_string: "y" },
            },
            {
              type: "tool_use",
              id: "q2",
              name: "Write",
              input: { file_path: "/wt/b.ts", content: "hello" },
            },
            {
              type: "tool_use",
              id: "q3",
              name: "MultiEdit",
              input: { file_path: "/wt/c.ts", edits: [] },
            },
            {
              type: "tool_use",
              id: "q4",
              name: "NotebookEdit",
              input: { notebook_path: "/wt/n.ipynb" },
            },
            {
              type: "tool_use",
              id: "q5",
              name: "Bash",
              input: { command: "cd /wt && vitest" },
            },
            {
              type: "tool_use",
              id: "q6",
              name: "Read",
              input: { file_path: "/wt/read.ts" },
            },
          ],
        },
      },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: "q-sess",
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    ] as unknown as SDKMessage[];

    QoderSession.replay = () =>
      (async function* () {
        for (const msg of messages) yield await Promise.resolve(msg);
      })();

    const session = new QoderSession({ cwd: "/repo" });
    const events = collectEvents(session);
    await session.send("run tools");

    expect(events.filter((e) => e.kind === "tool_use").map((e) => e.toolInput)).toEqual([
      { tool: "Edit", file_path: "/wt/a.ts", old_string: "x", new_string: "y" },
      { tool: "Write", file_path: "/wt/b.ts", old_string: undefined, new_string: undefined },
      { tool: "Edit", file_path: "/wt/c.ts" },
      { tool: "Edit", file_path: "/wt/n.ipynb" },
      { tool: "Bash", command: "cd /wt && vitest" },
      undefined,
    ]);
  });
});
