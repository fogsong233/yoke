import { afterEach, expect, it } from "vitest";
import { createAgyDriver, createCodexDriver } from "../src";
import { AgySession } from "../src/drivers/agy/session";
import { CodexSession } from "../src/drivers/codex/session";
import { pipe } from "./fixtures/acp-pipe";

const cwd = process.cwd();

afterEach(() => {
  CodexSession.hooks = null;
  AgySession.hooks = null;
});

it("keeps a failed Codex command's exit status and details inside a subagent", async () => {
  const { client, server } = pipe();
  CodexSession.hooks = { transport: () => client };
  server.onMessage(({ method, id }) => {
    if (id === undefined) return;
    if (method === "thread/start") {
      server.write({ id, result: { thread: { id: "main" } } });
    } else if (method === "turn/start") {
      const item = {
        type: "commandExecution",
        id: "command",
        command: "exit 3",
        commandActions: [{ type: "unknown", command: "exit 3" }],
        aggregatedOutput: null,
      };
      const start = { ...item, status: "inProgress", exitCode: null, durationMs: null };
      const end = { ...item, status: "failed", exitCode: 3, durationMs: 12 };
      server.write({ id, result: { turn: { id: "turn", status: "inProgress" } } });
      server.write({
        method: "item/started",
        params: {
          threadId: "main",
          item: {
            type: "subAgentActivity",
            id: "spawn",
            kind: "started",
            agentThreadId: "child",
            agentPath: "/root/child",
          },
        },
      });
      for (const threadId of ["main", "child"]) {
        server.write({ method: "item/started", params: { threadId, item: start } });
        server.write({ method: "item/completed", params: { threadId, item: end } });
      }
      server.write({
        method: "turn/completed",
        params: { threadId: "main", turn: { id: "turn", status: "completed" } },
      });
    } else server.write({ id, result: {} });
  });
  const session = createCodexDriver().open({ driver: "codex", cwd });
  try {
    const turn = session.send({ text: "run" });
    await turn.result;
    const command = {
      toolUseId: "command",
      sourceName: "commandExecution",
      rawInput: { command: "exit 3" },
      rawOutput: { output: null, exitCode: 3 },
      status: "failed",
      durationMs: 12,
    };
    expect(turn.state()).toMatchObject({ tools: [command], agents: [{ tools: [command] }] });
  } finally {
    await session.close();
  }
});

it("marks an open agy command as cancelled when the user aborts", async () => {
  const { client, server } = pipe();
  AgySession.hooks = { transport: () => client };
  server.onMessage(({ method, id }) => {
    if (method === "session/prompt") {
      server.write({
        method: "session/update",
        params: {
          sessionId: "current",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "command",
            name: "run_command",
            status: "in_progress",
            args: { CommandLine: "sleep 10" },
          },
        },
      });
    } else if (id !== undefined) {
      const result = method === "initialize" ? { protocolVersion: 1 } : { sessionId: "current" };
      server.write({ id, result });
    }
  });
  const session = createAgyDriver().open({ driver: "agy", cwd });
  try {
    const turn = session.send({ text: "run" });
    await turn[Symbol.asyncIterator]().next();
    expect(turn.state().tools[0].status).toBe("in_progress");
    await session.abort("user");
    expect(turn.state()).toMatchObject({
      status: "interrupted",
      tools: [{ toolUseId: "command", status: "cancelled" }],
    });
  } finally {
    await session.close();
  }
});
