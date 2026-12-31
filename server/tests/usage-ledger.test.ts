import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { UsageLedger, usageWindow } from "../core/usage/ledger";
import { aggregateUsage } from "../core/usage/aggregate";
import { estimateUsage } from "../core/usage/prices";
import { usageResult, type TurnTelemetry } from "yoke-wire/protocol/usage";

const timestamp = Date.UTC(2026, 11, 31, 4);
const turn: TurnTelemetry = {
  id: "2d956ce2-974e-4244-bf21-2d89b898ba07",
  backend: "codex",
  timestamp,
  requestedModel: "gpt-6.2-sol",
  granularity: "turn",
  usage: [
    {
      model: "gpt-6.2-sol",
      inputTokens: 10,
      outputTokens: 7,
      cacheReadTokens: 8,
      cacheCreationTokens: 0,
      reasoningTokens: 2,
      completeness: "complete",
    },
  ],
  fingerprint: {
    status: "inconclusive",
    protocol: "app-server",
    observedModels: [],
    usageFields: [],
    reasoning: null,
    stopReason: "completed",
  },
};

it("stores a replayed turn once and uses the same filtered rows for time and model totals", () => {
  using db = new DatabaseSync(":memory:");
  const ledger = new UsageLedger((sql, ...args) => db.prepare(sql).all(...args));
  expect(ledger.record("workspace", "project", "agent", turn)).toBe(true);
  expect(ledger.record("workspace", "project", "agent", turn)).toBe(false);
  const query = { scope: { kind: "project", projectId: "project" }, window: "today" } as const;
  const window = usageWindow(query.window, timestamp + 1);
  const rows = ledger.read(query.scope, window);
  const result = aggregateUsage(rows, window);
  expect(result.turns).toHaveLength(1);
  expect(result.totals.tokens.inputTokens).toEqual({ known: 10, reported: 1 });
  expect(result.totals.tokens.cacheReadTokens).toEqual({ known: 8, reported: 1 });
  expect(result.models[0].totals).toEqual(result.totals);
  expect(result.series.find((point) => point.start === timestamp)?.totals).toEqual(result.totals);
  expect(ledger.read({ kind: "session", workspaceId: "other" }, window)).toEqual([]);
});

it("looks up passive observations for the current selection even if another model answered later", () => {
  using db = new DatabaseSync(":memory:");
  const ledger = new UsageLedger((sql, ...args) => db.prepare(sql).all(...args));
  ledger.record("workspace", null, "agent", turn);
  ledger.record("workspace", null, "agent", {
    ...turn,
    id: "39016a15-09ea-4651-8b69-a82d6d49a237",
    timestamp: timestamp + 1,
    requestedModel: "different-model",
  });
  expect(
    ledger.latest({ workspaceId: "workspace", agentId: "agent" }, "gpt-6.2-sol"),
  ).toMatchObject({ timestamp, model: "gpt-6.2-sol" });
});

it("uses explicit relay pricing and keeps absent counters out of the estimate", () => {
  const selected = { ...turn, requestedModel: "relay/gpt-6.2-sol" };
  const usage = { ...turn.usage[0], cacheReadTokens: null, outputTokens: 1_000_000 };
  const overrides = { models: {}, providers: { relay: { input: 0.5, output: 4 } } };
  expect(estimateUsage(selected, usage, { overrides, relayForModel: () => "relay" })).toEqual({
    source: "custom",
    basis: "provider",
    usd: 4.000005,
    coverage: "partial",
    reference: { kind: "provider", key: "relay" },
  });
  expect(estimateUsage(selected, { ...usage, model: "unknown-model" })).toMatchObject({
    source: "unknown",
    usd: null,
    coverage: "unpriced",
  });
  expect(estimateUsage(turn, turn.usage[0])).toMatchObject({
    usd: 0.0000908,
    source: "official-api",
    coverage: "complete",
  });
  expect(estimateUsage(turn, { ...usage, model: "unlisted/gpt-6.2-sol" })).toMatchObject({
    source: "unknown",
    usd: null,
  });
});

it("round-trips a maximum-length model override and applies a device override at the center", () => {
  using db = new DatabaseSync(":memory:");
  const ledger = new UsageLedger((sql, ...args) => db.prepare(sql).all(...args));
  const identifier = "m".repeat(200);
  ledger.record(
    "workspace",
    null,
    "agent",
    {
      ...turn,
      requestedModel: identifier,
      usage: [{ ...turn.usage[0], model: identifier }],
    },
    { overrides: { models: { [identifier]: { input: 1, output: 3 } }, providers: {} } },
  );
  const window = usageWindow("today", timestamp + 1);
  const result = usageResult.parse(aggregateUsage(ledger.read({ kind: "all" }, window), window));
  expect(result.turns[0].usage[0].estimate).toMatchObject({
    source: "custom",
    reference: { kind: "model", key: identifier },
  });
  expect(result.turns[0]).not.toHaveProperty("devicePricing");
});

it("reads legacy rows without route or anomalies alongside rows that include both", () => {
  using db = new DatabaseSync(":memory:");
  const ledger = new UsageLedger((sql, ...args) => db.prepare(sql).all(...args));
  const legacyId = "6e4a8c32-1111-4444-8888-2d89b898ba07";
  db.prepare("INSERT INTO usage_ledger VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    legacyId,
    "workspace",
    null,
    "agent",
    turn.requestedModel,
    timestamp,
    JSON.stringify({ ...turn, id: legacyId }),
  );
  const enrichedId = "6e4a8c32-2222-4444-8888-2d89b898ba07";
  const enriched: TurnTelemetry = {
    ...turn,
    id: enrichedId,
    timestamp: timestamp + 1,
    fingerprint: {
      ...turn.fingerprint,
      status: "mismatch",
      route: {
        kind: "custom-endpoint",
        endpointOrigin: "https://relay.example",
        reportedProvider: "relay",
      },
      anomalies: ["inline-think-markup"],
    },
  };
  ledger.record("workspace", null, "agent", enriched);
  const window = usageWindow("today", timestamp + 10);
  const rows = ledger.read({ kind: "session", workspaceId: "workspace", agentId: "agent" }, window);
  expect(rows).toHaveLength(2);
  expect(rows[0].fingerprint.route).toEqual({
    kind: "custom-endpoint",
    endpointOrigin: "https://relay.example",
    reportedProvider: "relay",
  });
  expect(rows[0].fingerprint.anomalies).toEqual(["inline-think-markup"]);
  expect(rows[1].fingerprint.route).toBeUndefined();
  expect(rows[1].fingerprint.anomalies).toBeUndefined();
  expect(
    ledger.latest({ workspaceId: "workspace", agentId: "agent" }, turn.requestedModel!),
  ).toMatchObject({
    evidence: {
      status: "mismatch",
      route: { kind: "custom-endpoint", endpointOrigin: "https://relay.example" },
      anomalies: ["inline-think-markup"],
    },
  });
});
