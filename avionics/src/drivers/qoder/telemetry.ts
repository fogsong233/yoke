import {
  label,
  reportedTokens,
  tokenFields,
  turnTelemetry,
  usageFor,
  type FingerprintAnomaly,
  type FingerprintEvidence,
  type FingerprintRoute,
} from "../../telemetry";

export function qoderTelemetry(
  result: {
    usage?: {
      input_tokens?: unknown;
      output_tokens?: unknown;
      cache_read_input_tokens?: unknown;
      cache_creation_input_tokens?: unknown;
    };
    stop_reason?: unknown;
    total_credits?: unknown;
    modelUsage?: unknown;
  },
  requested?: string,
  observed: ReadonlySet<string> = new Set(),
  extra?: {
    route?: FingerprintRoute;
    reasoning?: FingerprintEvidence["reasoning"];
    inlineThinkMarkup?: boolean;
  },
) {
  const upstream = result.usage;
  const tokens = reportedTokens({
    inputTokens: upstream?.input_tokens,
    outputTokens: upstream?.output_tokens,
    cacheReadTokens: upstream?.cache_read_input_tokens,
    cacheCreationTokens: upstream?.cache_creation_input_tokens,
  });
  // Qoder's recorded successful CLI result charges credits while every token counter is zero.
  const padded =
    typeof result.total_credits === "number" &&
    result.total_credits > 0 &&
    tokenFields.every((key) => tokens[key] === 0 || tokens[key] === null);
  const reportedModel = observed.size === 1 ? [...observed][0] : null;
  const model = reportedModel === "auto" ? null : label(reportedModel);
  const rawExpected = requested?.startsWith("qoder/")
    ? requested.slice("qoder/".length)
    : requested;
  const expected = rawExpected && rawExpected !== "auto" ? label(rawExpected) : null;
  const reasoning = extra?.reasoning ?? null;
  const anomalies: FingerprintAnomaly[] = [];
  if (extra?.inlineThinkMarkup && !reasoning) anomalies.push("inline-think-markup");
  return turnTelemetry(
    "qoder",
    "agent-sdk",
    requested,
    expected,
    [usageFor(model, padded ? reportedTokens() : tokens)],
    observed,
    result.stop_reason,
    reasoning,
    "turn",
    {
      ...(extra?.route && { route: extra.route }),
      ...(anomalies.length > 0 && { anomalies }),
    },
  );
}
