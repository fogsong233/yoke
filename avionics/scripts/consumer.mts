import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createAcpDriver, createAvionics, createClaudeDriver, defineTool } from "avionics";
import { z } from "zod";

// An executable alone cannot replace the SDK used by the Claude adapter.
process.env.AGENT_TEAM_CLAUDE_EXECUTABLE = process.execPath;
assert.equal((await createClaudeDriver().probe()).available, false);

const driver = createAcpDriver({
  id: "fixture",
  command: process.execPath,
  args: [resolve("acp.mjs")],
  capabilities: {
    steer: "none",
    effort: [],
    fastMode: false,
    attachments: [],
    mcp: [],
    backgroundTasks: false,
    scheduledWake: false,
    autoUpdate: false,
  },
});
const app = createAvionics({
  drivers: [driver],
  routes: { local: { driver: driver.id, model: "base" } },
});
try {
  const session = app.open({ model: "local", cwd: process.cwd() });
  const tool = defineTool({
    name: "echo",
    description: "Echo text",
    shape: { text: z.string() },
    call: ({ text }) => text,
  });
  const text = await tool.call({ text: "hello" }, new AbortController().signal);
  const turn = await session.dispatch({ text });
  assert.equal((await turn.result).content, "default:hello");
  assert.ok(turn.metrics?.firstTextMs !== undefined);
  assert.equal(turn.state().status, "completed");
  assert.equal(turn.state().tools[0].rawOutput, "read");
  assert.equal(session.state().queued, 0);
  const saved = session.snapshot();
  await session.close();
  const restored = app.resume(saved);
  const result = await restored.send({ text: "again" }).result;
  assert.equal(result.content, "default:again");
  assert.equal(restored.state().usage.turns, 2);
  console.log("ACP consumer passed with typed tools, dispatch, turn state, metrics and resume");
} finally {
  await app.dispose();
}
