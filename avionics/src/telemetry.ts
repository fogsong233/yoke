import { randomUUID } from "node:crypto";
import type { FingerprintAnomaly, FingerprintRoute } from "./fingerprint/route";

export type { FingerprintAnomaly, FingerprintRoute } from "./fingerprint/route";

export const tokenFields = [
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheCreationTokens",
  "reasoningTokens",
] as const;
export type TokenField = (typeof tokenFields)[number];
export type Tokens = Record<TokenField, number | null>;
type Backend = "claude" | "codex" | "cursor" | "qoder" | "agy";
type Protocol =
  "agent-sdk" | "app-server" | "cursor-sdk" | "acp" | "messages" | "chat-completions" | "responses";

export interface ModelUsage extends Tokens {
  model: string | null;
  completeness: "complete" | "partial" | "unavailable";
}

export interface FingerprintEvidence {
  status: "consistent" | "mismatch" | "inconclusive" | "unchecked";
  protocol: Protocol;
  observedModels: string[];
  usageFields: TokenField[];
  reasoning: "signature-present" | "reasoning-present" | null;
  stopReason: string | null;
  route?: FingerprintRoute;
  anomalies?: FingerprintAnomaly[];
}

export interface FingerprintExtra {
  route?: FingerprintRoute;
  anomalies?: readonly FingerprintAnomaly[];
}

export interface TurnTelemetry {
  id: string;
  timestamp: number;
  backend: Backend;
  requestedModel: string | null;
  granularity: "turn" | "prompt-with-wakeups" | "subagent-turn";
  usage: ModelUsage[];
  fingerprint: FingerprintEvidence;
}

export function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function label(value: unknown): string | null {
  return typeof value === "string" && value.trim() && value.length <= 200 ? value : null;
}

export function reportedTokens(source?: Partial<Record<TokenField, unknown>>): Tokens {
  return {
    inputTokens: count(source?.inputTokens),
    outputTokens: count(source?.outputTokens),
    cacheReadTokens: count(source?.cacheReadTokens),
    cacheCreationTokens: count(source?.cacheCreationTokens),
    reasoningTokens: count(source?.reasoningTokens),
  };
}

export function addTokens(a: Tokens, b: Tokens): Tokens {
  const sum = (field: TokenField) => {
    const left = a[field];
    const right = b[field];
    return left === null || right === null ? null : count(left + right);
  };
  return {
    inputTokens: sum("inputTokens"),
    outputTokens: sum("outputTokens"),
    cacheReadTokens: sum("cacheReadTokens"),
    cacheCreationTokens: sum("cacheCreationTokens"),
    reasoningTokens: sum("reasoningTokens"),
  };
}

export function uncachedInput(input: unknown, ...included: unknown[]): number | null {
  let remaining = count(input);
  for (const raw of included) {
    const tokens = count(raw);
    if (remaining === null || tokens === null) return null;
    remaining -= tokens;
  }
  return count(remaining);
}

export function usageFor(model: unknown, tokens: Tokens): ModelUsage {
  const present = tokenFields.filter((field) => tokens[field] !== null).length;
  return {
    ...tokens,
    model: label(model),
    completeness: present === tokenFields.length ? "complete" : present ? "partial" : "unavailable",
  };
}

export function effectiveInputTokens(usage: readonly Tokens[]): number | null {
  if (!usage.length) return null;
  let total = 0;
  for (const row of usage) {
    if (row.inputTokens === null) return null;
    total += row.inputTokens + (row.cacheReadTokens ?? 0) + (row.cacheCreationTokens ?? 0);
  }
  return count(total);
}

export function matchingModel(expected: string, observed: string): boolean {
  return (
    expected === observed ||
    (/^\d{4}-\d{2}-\d{2}$|^\d{8}$/.test(observed.slice(expected.length + 1)) &&
      observed.startsWith(expected + "-"))
  );
}

export function fingerprint(
  protocol: Protocol,
  expected: string | null,
  observed: Iterable<unknown>,
  usage: readonly Tokens[],
  stop: unknown,
  reasoning: FingerprintEvidence["reasoning"] = null,
  extra?: FingerprintExtra,
): FingerprintEvidence {
  const observedModels = [...new Set(Array.from(observed, label).filter((m) => m !== null))].slice(
    0,
    32,
  );
  const usageFields = tokenFields.filter((field) => usage.some((model) => model[field] !== null));
  const stopReason = label(stop);
  const comparable = expected && observedModels.length > 0;
  const mismatchModel =
    comparable && observedModels.some((model) => !matchingModel(expected, model));
  const anomalySet = new Set<FingerprintAnomaly>(extra?.anomalies);
  if (mismatchModel) anomalySet.add("model-id-mismatch");
  const anomalies = [...anomalySet];
  const contradicted =
    mismatchModel ||
    anomalySet.has("inline-think-markup") ||
    anomalySet.has("missing-thinking-signature");
  const status = contradicted
    ? "mismatch"
    : comparable && (usageFields.length > 0 || reasoning !== null) && stopReason
      ? "consistent"
      : observedModels.length || usageFields.length || stopReason || reasoning
        ? "inconclusive"
        : "unchecked";
  return {
    status,
    protocol,
    observedModels,
    usageFields,
    reasoning,
    stopReason,
    ...(extra?.route && { route: extra.route }),
    ...(anomalies.length > 0 && { anomalies }),
  };
}

export function turnTelemetry(
  backend: Backend,
  protocol: Protocol,
  requested: unknown,
  expected: string | null,
  usage: ModelUsage[],
  observed: Iterable<unknown>,
  stop: unknown,
  reasoning?: FingerprintEvidence["reasoning"],
  granularity: TurnTelemetry["granularity"] = "turn",
  extra?: FingerprintExtra,
): TurnTelemetry {
  return {
    id: randomUUID(),
    timestamp: Date.now(),
    backend,
    requestedModel: label(requested),
    granularity,
    usage,
    fingerprint: fingerprint(protocol, expected, observed, usage, stop, reasoning, extra),
  };
}
