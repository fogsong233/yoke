import assert from "node:assert/strict";
import { resolve } from "node:path";
import {
  DubiasDetectorStore,
  createAcpDriver,
  createAvionics,
  createClaudeDriver,
  defineTool,
  generateDubiasChallenges,
  parseDubiasNumbers,
  probeEndpointFingerprint,
  probeHarnessModel,
  probeModel,
  type DubiasAnalysis,
  type DubiasDetector,
} from "avionics";
import { z } from "zod";

// An executable alone cannot replace the SDK used by the Claude adapter.
process.env.AGENT_TEAM_CLAUDE_EXECUTABLE = process.execPath;
assert.equal((await createClaudeDriver().probe()).available, false);
assert.equal(typeof DubiasDetectorStore, "function");
assert.equal(typeof probeModel, "function");
assert.equal(typeof probeEndpointFingerprint, "function");
assert.equal(typeof probeHarnessModel, "function");

const challenges = await generateDubiasChallenges(3);
assert.equal(challenges.length, 3);
assert.deepEqual(await parseDubiasNumbers("x 1, 2, 3"), [1, 2, 3]);

const stubDetector: DubiasDetector = {
  builtAt: "2026-12-30T00:00:00.000Z",
  modelCount: 1,
  analyze: (): DubiasAnalysis => ({
    decision: "unscorable",
    prediction: "",
    prediction_name: "Not scored",
    family_prediction: "",
    family_prediction_name: "",
    results: [],
    ranking_score: null,
    probability: null,
    probability_status: "unavailable",
    probability_scope: null,
    calibration: null,
    replay: null,
    used_outputs: 0,
    diagnostics: [],
    sequence: null,
    method: "shared-detector-v2",
    model_version: { base_sha256: "fixture" },
    evidence: {
      insufficient: true,
      label: "Not enough valid samples",
      reason: "Received 0/3 valid samples.",
      threshold: null,
      method: "complete-three-answers",
    },
  }),
};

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

  const probed = await app.probeModel(
    { model: "local" },
    { detector: stubDetector, count: 1, signal: new AbortController().signal },
  );
  assert.equal(probed.status, "completed");
  assert.notEqual(probed.report.evidence.status, "mismatch");
  assert.equal(probed.report.dubias?.claimVerdict, "unscorable");
  console.log("ACP consumer passed with typed tools, dispatch, turn state, metrics and resume");
} finally {
  await app.dispose();
}
