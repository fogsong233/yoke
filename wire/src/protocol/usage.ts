import { z } from "zod";
import { builtinHarnessIds } from "./harness";

const id = z.string().min(1).max(200);
const stamp = z.int().nonnegative();
const count = z.int().nonnegative();
const usd = z.number().nonnegative();
export const tokenField = z.enum([
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheCreationTokens",
  "reasoningTokens",
]);
const tokens = z.object({
  inputTokens: count.nullable(),
  outputTokens: count.nullable(),
  cacheReadTokens: count.nullable(),
  cacheCreationTokens: count.nullable(),
  reasoningTokens: count.nullable(),
});
const backend = z.enum(builtinHarnessIds);
const modelUsage = tokens.extend({
  model: id.nullable(),
  completeness: z.enum(["complete", "partial", "unavailable"]),
});
export const fingerprintEvidence = z.object({
  status: z.enum(["consistent", "mismatch", "inconclusive", "unchecked"]),
  protocol: z.enum([
    "agent-sdk",
    "app-server",
    "cursor-sdk",
    "acp",
    "messages",
    "chat-completions",
    "responses",
  ]),
  observedModels: z.array(id).max(32),
  usageFields: z.array(tokenField).max(5),
  reasoning: z.enum(["signature-present", "reasoning-present"]).nullable(),
  stopReason: id.nullable(),
});
export const turnTelemetry = z.object({
  id: z.uuid(),
  backend,
  timestamp: stamp,
  requestedModel: id.nullable(),
  granularity: z.enum(["turn", "prompt-with-wakeups", "subagent-turn"]),
  usage: z.array(modelUsage).min(1).max(256),
  fingerprint: fingerprintEvidence,
});
export type TurnTelemetry = z.infer<typeof turnTelemetry>;
export type ModelUsage = z.infer<typeof modelUsage>;

export const usageScope = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("session"), workspaceId: id, agentId: id.optional() }),
  z.object({ kind: z.literal("project"), projectId: id }),
  z.object({ kind: z.literal("all") }),
]);
export const usagePeriod = z.enum(["today", "7d", "30d"]);
export type UsageScope = z.infer<typeof usageScope>;
export type UsagePeriod = z.infer<typeof usagePeriod>;

export const rate = z.strictObject({
  input: usd,
  output: usd,
  cache_read: usd.optional(),
  cache_creation: usd.optional(),
});
export const usagePricing = z.strictObject({
  models: z.record(id, rate).default({}),
  providers: z.record(id, rate).default({}),
});
export type UsagePricing = z.infer<typeof usagePricing>;
export const deviceUsagePricing = z.object({
  overrides: usagePricing,
  relay: id.optional(),
});
export type DeviceUsagePricing = z.infer<typeof deviceUsagePricing>;
export const usageDelivery = z.object({
  agentId: id,
  turn: turnTelemetry,
  pricing: deviceUsagePricing.optional(),
});
export type UsageDelivery = z.infer<typeof usageDelivery>;
export const usageDeliveryReceipt = z.object({
  id: z.uuid(),
  status: z.enum(["saved", "gone", "retry"]),
});

const priced = z.object({
  basis: z.enum(["observed-model", "requested-model", "backend", "provider"]),
  usd: usd.nullable(),
  coverage: z.enum(["complete", "partial", "missing-usage"]),
});
export const usageEstimate = z.discriminatedUnion("source", [
  priced.extend({
    source: z.literal("official-api"),
    reference: z.object({ model: id, revision: z.iso.date(), url: z.url() }),
  }),
  priced.extend({
    source: z.literal("custom"),
    reference: z.object({ kind: z.enum(["model", "provider"]), key: id }),
  }),
  z.object({ source: z.literal("unknown"), usd: z.null(), coverage: z.literal("unpriced") }),
]);
export type UsageEstimate = z.infer<typeof usageEstimate>;
const measured = z.object({ known: count.nullable(), reported: count });
export const usageTotals = z.object({
  modelRecords: count,
  tokens: z.record(tokenField, measured),
  cost: z.object({
    officialApiUsd: usd.nullable(),
    customUsd: usd.nullable(),
    unpricedRecords: count,
    incompletePriceRecords: count,
  }),
});
export const usageWindow = z.object({
  start: stamp,
  end: stamp,
  interval: z.enum(["hour", "day"]),
  zone: z.literal("UTC"),
});
export const usageTurn = turnTelemetry.extend({
  workspaceId: id,
  agentId: id,
  projectId: id.nullable(),
  usage: z
    .array(modelUsage.extend({ estimate: usageEstimate }))
    .min(1)
    .max(256),
});
export type UsageTurn = z.infer<typeof usageTurn>;
export const usageResult = z.object({
  window: usageWindow,
  totals: usageTotals,
  series: z.array(z.object({ start: stamp, totals: usageTotals })).max(30),
  models: z.array(
    z.object({
      backend,
      model: id.nullable(),
      attribution: z.enum(["observed", "requested", "unknown"]),
      totals: usageTotals,
    }),
  ),
  turns: z.array(usageTurn).max(100),
  turnCount: count,
  unavailableHosts: z.array(id),
});
export type UsageResult = z.infer<typeof usageResult>;

export const fingerprintTarget = z.object({ workspaceId: id, agentId: id });
export type FingerprintTarget = z.infer<typeof fingerprintTarget>;
const probeTarget = fingerprintTarget.extend({ expectedModel: id });
export type ProbeTarget = z.infer<typeof probeTarget>;
export const fingerprintUpdate = fingerprintTarget.extend({
  type: z.literal("fingerprint_passive"),
  model: id.nullable(),
  timestamp: stamp,
  evidence: fingerprintEvidence,
});
export type FingerprintUpdate = z.infer<typeof fingerprintUpdate>;
export const probeEndpoint = z.strictObject({
  protocol: z.enum(["messages", "chat-completions", "responses"]),
  url: z.url({ protocol: /^https?$/ }).refine((value) => {
    const url = new URL(value);
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    );
  }),
  api_key_env: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/)
    .optional(),
  api_model: id.optional(),
});
export type ProbeEndpoint = z.infer<typeof probeEndpoint>;
export const probeReport = z.object({
  endpoint: id,
  model: id,
  confidence: z.enum(["low", "moderate"]),
  evidence: fingerprintEvidence,
  dimensions: z
    .array(
      z.object({
        dimension: z.enum([
          "model-id",
          "usage-shape",
          "stop",
          "reasoning",
          "output-bound",
          "exact-reply",
        ]),
        status: z.enum(["match", "mismatch", "unavailable"]),
      }),
    )
    .max(6),
});
export type ProbeReport = z.infer<typeof probeReport>;
export const probeOutcome = z.discriminatedUnion("status", [
  z.object({ status: z.literal("completed"), report: probeReport }),
  z.object({
    status: z.enum([
      "unsupported",
      "cancelled",
      "timeout",
      "busy",
      "rate-limited",
      "offline",
      "failed",
      "forbidden",
      "model-changed",
    ]),
  }),
]);
export type ProbeOutcome = z.infer<typeof probeOutcome>;
export const usageClientRequest = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("usage_query"),
    requestId: z.uuid(),
    scope: usageScope,
    window: usagePeriod,
  }),
  fingerprintTarget.extend({ type: z.literal("fingerprint_get"), requestId: z.uuid() }),
  probeTarget.extend({ type: z.literal("fingerprint_run"), requestId: z.uuid() }),
  z.object({ type: z.literal("fingerprint_cancel"), requestId: z.uuid() }),
]);
export const usageClientTypes = new Set<string>(
  usageClientRequest.options.map((s) => s.shape.type.value),
);
export const usageClientReply = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("usage_result"),
    requestId: z.uuid(),
    result: z.union([usageResult, z.enum(["unknown-scope", "failed"])]),
  }),
  fingerprintUpdate,
  z.object({
    type: z.literal("fingerprint_snapshot"),
    requestId: z.uuid(),
    passive: fingerprintUpdate.nullable(),
  }),
  fingerprintTarget.extend({
    type: z.literal("fingerprint_report"),
    requestId: z.uuid(),
    outcome: probeOutcome,
  }),
]);
export const usageReplyTypes = new Set<string>(
  usageClientReply.options.map((s) => s.shape.type.value),
);
export type UsageClientReply = z.infer<typeof usageClientReply>;

export const usageLibraryRequest = z.discriminatedUnion("type", [
  z.object({ type: z.literal("usage_query"), scope: usageScope, window: usagePeriod, now: stamp }),
  fingerprintTarget.extend({ type: z.literal("fingerprint_get") }),
  probeTarget.extend({ type: z.literal("fingerprint_run"), runId: z.uuid() }),
  z.object({ type: z.literal("fingerprint_cancel"), runId: z.uuid() }),
]);
export const probeNodeRequest = z.discriminatedUnion("type", [
  z.object({ type: z.literal("fingerprint_run"), id, model: id, runId: z.uuid() }),
  z.object({ type: z.literal("fingerprint_cancel"), runId: z.uuid() }),
]);
