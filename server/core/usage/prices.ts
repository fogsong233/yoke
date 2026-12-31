import type {
  DeviceUsagePricing,
  ModelUsage,
  TurnTelemetry,
  UsageEstimate,
  UsagePricing,
} from "yoke-wire/protocol/usage";

type Rate = UsagePricing["models"][string];
export type PricingContext = {
  overrides?: UsagePricing;
  relayForModel?: (model: string) => string | undefined;
};
// USD / million, standard short-context text rates and the shortest write TTL.
// Preserve exact API identifiers and cite the source of each group.
export const priceRevision = "2026-12-31";
const official: Record<string, { provider: string; rate: Rate; url: string }> = {};
function catalog(
  provider: string,
  url: string,
  models: Record<string, [number, number, number, number?]>,
) {
  for (const [model, [input, output, cache_read, cache_creation]] of Object.entries(models)) {
    official[model] = { provider, url, rate: { input, output, cache_read, cache_creation } };
  }
}
catalog("openai", "https://developers.openai.com/api/docs/pricing", {
  "gpt-6.3-astra": [8, 40, 0.4, 10],
  "gpt-6.2-astra": [8, 40, 0.4, 10],
  "gpt-6.2-sol": [2, 10, 0.1, 2.5],
  "gpt-6.1-terra": [1, 5, 0.05, 1.25],
  "gpt-6-luna": [0.1, 0.5, 0.01, 0.125],
  "gpt-5.4": [2.5, 15, 0.25],
});
catalog("anthropic", "https://platform.claude.com/docs/en/about-claude/pricing", {
  "claude-fable-5-2": [8, 40, 0.2, 10],
  "claude-fable-5-1": [10, 50, 0.25, 12.5],
  "claude-fable-5": [10, 50, 1, 12.5],
  "claude-opus-5-5": [4, 20, 0.2, 5],
  "claude-opus-5": [5, 25, 0.5, 6.25],
  "claude-opus-4-8": [5, 25, 0.5, 6.25],
  "claude-opus-4-6": [5, 25, 0.5, 6.25],
  "claude-sonnet-5": [2, 10, 0.2, 2.5],
  "claude-sonnet-4-6": [3, 15, 0.3, 3.75],
  "claude-haiku-4-5": [1, 5, 0.1, 1.25],
});
catalog("google", "https://ai.google.dev/gemini-api/docs/pricing", {
  "gemini-4-neon": [3, 15, 0.15],
});
const snapshots = {
  "gpt-5.4-2026-03-05": "gpt-5.4",
  "claude-haiku-4-5-20251001": "claude-haiku-4-5",
};

function own<T>(entries: Record<string, T> | undefined, key: string) {
  return entries && Object.hasOwn(entries, key) ? entries[key] : undefined;
}

function catalogId(turn: TurnTelemetry, usage: ModelUsage) {
  const prefix = turn.backend + "/";
  const requested = turn.requestedModel;
  const selected = requested?.startsWith(prefix) ? requested.slice(prefix.length) : requested;
  const windowSuffix = "[1m]";
  const configured = selected?.endsWith(windowSuffix)
    ? selected.slice(0, -windowSuffix.length)
    : selected;
  const model = usage.model ?? configured;
  return model ? (own(snapshots, model) ?? model) : undefined;
}

export function estimateUsage(
  turn: TurnTelemetry,
  usage: ModelUsage,
  context?: PricingContext,
  device?: DeviceUsagePricing,
): UsageEstimate {
  const model = catalogId(turn, usage);
  const reference = model ? own(official, model) : undefined;
  const selected = usage.model === null || turn.usage.length === 1 ? turn.requestedModel : null;
  function override(overrides: UsagePricing | undefined, relay: string | undefined) {
    const rules = [
      { kind: "model", key: usage.model, basis: "observed-model" },
      { kind: "model", key: selected, basis: "requested-model" },
      { kind: "provider", key: relay, basis: "provider" },
      { kind: "provider", key: turn.backend, basis: "backend" },
      { kind: "provider", key: reference?.provider, basis: "provider" },
    ] as const;
    for (const { kind, key, basis } of rules) {
      if (!key) continue;
      const rate = own(kind === "model" ? overrides?.models : overrides?.providers, key);
      if (rate) return { reference: { kind, key }, rate, basis };
    }
  }
  const custom =
    override(
      context?.overrides,
      turn.requestedModel ? context?.relayForModel?.(turn.requestedModel) : undefined,
    ) ?? override(device?.overrides, device?.relay);
  const rate = custom?.rate ?? reference?.rate;
  if (!rate) return { source: "unknown", usd: null, coverage: "unpriced" };
  const parts = [
    [usage.inputTokens, rate.input],
    [usage.outputTokens, rate.output],
    [usage.cacheReadTokens, rate.cache_read],
    [usage.cacheCreationTokens, rate.cache_creation],
  ] as const;
  let priced = 0;
  let missing = 0;
  let usd = 0;
  for (const [tokens, price] of parts) {
    if (tokens !== null && price !== undefined) {
      usd += (tokens / 1_000_000) * price;
      priced++;
    } else if (tokens !== 0 && price !== 0) missing++;
  }
  const known = priced && Number.isFinite(usd) ? usd : null;
  const coverage = known === null ? "missing-usage" : missing ? "partial" : "complete";
  if (custom)
    return {
      source: "custom",
      basis: custom.basis,
      reference: custom.reference,
      usd: known,
      coverage,
    };
  if (!reference || !model) return { source: "unknown", usd: null, coverage: "unpriced" };
  return {
    source: "official-api",
    basis: usage.model ? "observed-model" : "requested-model",
    reference: { model, revision: priceRevision, url: reference.url },
    usd: known,
    coverage,
  };
}
