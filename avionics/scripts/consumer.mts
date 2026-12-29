import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createAcpDriver, createAvionics } from "avionics";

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
  const turn = await app.dispatch(session, { text: "hello" });
  assert.equal((await turn.result).content, "default:hello");
  assert.ok(turn.metrics?.firstTextMs !== undefined);
  const saved = session.snapshot();
  await session.close();
  const restored = app.resume(saved);
  const result = await restored.send({ text: "again" }).result;
  assert.equal(result.content, "default:again");
  assert.equal(restored.state().usage.turns, 2);
  console.log("ACP consumer passed with model routing, metrics and resume");
} finally {
  await app.dispose();
}
