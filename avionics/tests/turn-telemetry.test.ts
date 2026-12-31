import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { reportedTokens, addTokens } from "../src/telemetry";
import { qoderTelemetry } from "../src/drivers/qoder/telemetry";
import { ClaudeSession } from "../src/drivers/claude/session";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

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
