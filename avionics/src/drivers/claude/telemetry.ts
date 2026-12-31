import { z } from "zod";
import {
  label,
  reportedTokens,
  tokenFields,
  turnTelemetry,
  usageFor,
  type FingerprintAnomaly,
  type FingerprintEvidence,
  type FingerprintRoute,
  type Tokens,
} from "../../telemetry";

const breakdowns = z.record(
  z.string(),
  z.object({
    inputTokens: z.unknown().optional(),
    outputTokens: z.unknown().optional(),
    cacheReadInputTokens: z.unknown().optional(),
    cacheCreationInputTokens: z.unknown().optional(),
    thinkingTokens: z.unknown().optional(),
  }),
);
const resultUsage = z.object({
  input_tokens: z.unknown().optional(),
  output_tokens: z.unknown().optional(),
  cache_read_input_tokens: z.unknown().optional(),
  cache_creation_input_tokens: z.unknown().optional(),
  output_tokens_details: z.object({ thinking_tokens: z.unknown().optional() }).nullish(),
});

export class ClaudeUsageTotals {
  private readonly models = new Map<string, Tokens>();

  reset() {
    this.models.clear();
  }

  note(value: unknown) {
    const rows = Object.entries(breakdowns.safeParse(value).data ?? {});
    return rows.flatMap(([model, raw]) => {
      const current = reportedTokens({
        ...raw,
        cacheReadTokens: raw.cacheReadInputTokens,
        cacheCreationTokens: raw.cacheCreationInputTokens,
        reasoningTokens: raw.thinkingTokens,
      });
      const previous = this.models.get(model);
      this.models.set(model, current);
      if (!previous) return [usageFor(model, current)];
      const delta = reportedTokens();
      for (const field of tokenFields) {
        const now = current[field];
        const before = previous[field];
        if (now !== null && before !== null && now >= before) delta[field] = now - before;
      }
      return tokenFields.some((field) => current[field] !== previous[field])
        ? [usageFor(model, delta)]
        : [];
    });
  }
}

export function claudeTelemetry(
  result: Record<string, unknown>,
  requested: string | undefined,
  observed: Set<string>,
  reasoning: FingerprintEvidence["reasoning"],
  groups: ReturnType<ClaudeUsageTotals["note"]>,
  extra?: { route?: FingerprintRoute; inlineThinkMarkup?: boolean },
) {
  const actual = resultUsage.safeParse(result.usage).data;
  const model = observed.size === 1 ? [...observed][0] : null;
  const main = reportedTokens({
    inputTokens: actual?.input_tokens,
    outputTokens: actual?.output_tokens,
    cacheReadTokens: actual?.cache_read_input_tokens,
    cacheCreationTokens: actual?.cache_creation_input_tokens,
    reasoningTokens: actual?.output_tokens_details?.thinking_tokens,
  });
  const usage = groups.map((group) => {
    if (group.model !== model) return group;
    const filled = { ...group };
    for (const field of tokenFields) filled[field] ??= main[field];
    return usageFor(model, filled);
  });
  if (
    !usage.length ||
    (model &&
      !usage.some((group) => group.model === model) &&
      tokenFields.some((field) => (main[field] ?? 0) > 0))
  ) {
    usage.push(usageFor(model, main));
  }
  const expected = label(requested?.split("[", 1)[0]);
  const anomalies: FingerprintAnomaly[] = [];
  if (reasoning === "reasoning-present") anomalies.push("missing-thinking-signature");
  if (extra?.inlineThinkMarkup && !reasoning) anomalies.push("inline-think-markup");
  const telemetry = turnTelemetry(
    "claude",
    "agent-sdk",
    requested,
    expected,
    usage,
    observed,
    result.stop_reason,
    reasoning,
    "turn",
    {
      ...(extra?.route && { route: extra.route }),
      ...(anomalies.length > 0 && { anomalies }),
    },
  );
  return { ...telemetry, id: z.uuid().safeParse(result.uuid).data ?? telemetry.id };
}
