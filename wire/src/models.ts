import catalog from "./model-catalog.json";

export type Backend = "claude" | "codex" | "cursor" | "agy" | "qoder" | "acp";

export interface ModelOption {
  id: string;
  label: string;
  backend: Backend;
  harness?: string;
  effort?: string;
  // Effort levels the model actually supports. Empty array = no effort support.
  // Omitted = unknown model, fall back to the full canonical set.
  effortLevels?: string[];
  // Input context window in tokens, when it differs from the backend default
  // (codex reads it from `model_context_window`; Claude encodes it in the id).
  contextWindow?: number;
  // Codex: the `service_tier` that the model metadata lists as its Fast mode.
  fastTier?: string;
  // Effort the backend runs at when none is set explicitly (codex model
  // metadata `default_reasoning_level`); shown so the status row is never blank.
  defaultEffort?: string;
  // Cursor: the model parameter effort is sent as (its name varies by model)
  // and whether the model has a `fast` parameter. A parameter left out runs
  // at its first allowed value, not the catalog's default variant.
  cursorParams?: { effort?: string; fast?: boolean };
}

// xhigh was introduced with Opus 4.7; older models support the 4 base levels.

const CLAUDE_CONTEXT_1M = 1_000_000;
const CURSOR_PREFIX = "cursor/";
const AGY_PREFIX = "agy/";
const EFFORT_FIVE = ["low", "medium", "high", "xhigh", "max"];

export const MODEL_OPTIONS = catalog.models as ModelOption[];
export const LEGACY_MODELS = catalog.legacy as ModelOption[];

export function findModelOption(
  modelId: string,
  models?: readonly ModelOption[],
): ModelOption | undefined {
  const base = modelId.replace(/\[1m\]$/, "");
  const lists = models ? [models, MODEL_OPTIONS, LEGACY_MODELS] : [MODEL_OPTIONS, LEGACY_MODELS];
  for (const list of lists) {
    const hit = list.find((m) => m.id === modelId) ?? list.find((m) => m.id === base);
    if (hit) return hit;
  }
  return undefined;
}

// An id in neither list is a Claude model newer than both (tried with /model
// before it is added): it gets what current Claude models have.
function isNewClaude(modelId: string, models?: readonly ModelOption[]): boolean {
  return !findModelOption(modelId, models) && modelId.startsWith("claude-");
}

export function backendForModel(modelId: string, models?: readonly ModelOption[]): Backend {
  if (modelId.startsWith(CURSOR_PREFIX)) return "cursor";
  if (modelId.startsWith("qoder/")) return "qoder";
  if (modelId.startsWith(AGY_PREFIX)) return "agy";
  const known = findModelOption(modelId, models)?.backend;
  if (known) return known;
  return modelId.startsWith("gpt-") ? "codex" : "claude";
}

// The model as the Cursor SDK takes it: its own id, effort and fast mode as
// the model's parameters.
export function cursorModel(
  modelId: string,
  effort: string | undefined,
  fast: boolean | undefined,
  models?: readonly ModelOption[],
): { id: string; params?: Array<{ id: string; value: string }> } {
  const id = modelId.startsWith(CURSOR_PREFIX) ? modelId.slice(CURSOR_PREFIX.length) : modelId;
  const opt = findModelOption(modelId, models);
  const params: Array<{ id: string; value: string }> = [];
  const level = effort ?? opt?.defaultEffort;
  if (opt?.cursorParams?.effort && level)
    params.push({ id: opt.cursorParams.effort, value: level });
  if (opt?.cursorParams?.fast) params.push({ id: "fast", value: fast ? "true" : "false" });
  return params.length ? { id, params } : { id };
}

// The model as agy's model config option takes it.
export function agyModelId(modelId: string): string {
  return modelId.startsWith(AGY_PREFIX) ? modelId.slice(AGY_PREFIX.length) : modelId;
}

// The id the backend CLI understands: codex has no `[1m]` suffix convention,
// the window is a config value instead (see codexContextWindow).
export function codexModelId(modelId: string): string {
  return modelId.replace(/\[1m\]$/, "");
}

// Context window to configure for a codex model, or null for the CLI default.
export function codexContextWindow(
  modelId: string,
  models?: readonly ModelOption[],
): number | null {
  const opt = findModelOption(modelId, models);
  if (opt?.backend !== "codex" || !opt.contextWindow) return null;
  // Only the 1M variants need an override; the plain ids use the CLI default.
  return /\[1m\]$/.test(modelId) ? opt.contextWindow : null;
}

// Known input context window for a Claude model before a turn's result
// reports modelUsage.contextWindow authoritatively.
export function claudeContextWindow(
  modelId: string | undefined,
  models?: readonly ModelOption[],
): number | null {
  if (!modelId) return null;
  if (/\[1m\]$/.test(modelId)) return CLAUDE_CONTEXT_1M;
  const lists = models ? [models, MODEL_OPTIONS, LEGACY_MODELS] : [MODEL_OPTIONS, LEGACY_MODELS];
  for (const list of lists) {
    const exact = list.find((m) => m.id === modelId);
    if (exact?.backend === "claude" && exact.contextWindow) return exact.contextWindow;
  }
  return null;
}

// Fast mode: Claude runs it via the SDK's fastMode option (models that lack
// it report a disabled reason at init); codex needs a service tier.
export function supportsFastMode(modelId: string, models?: readonly ModelOption[]): boolean {
  const opt = findModelOption(modelId, models);
  if (!opt) return isNewClaude(modelId, models);
  if (opt.backend === "cursor") return Boolean(opt.cursorParams?.fast);
  return opt.backend === "claude" ? opt.id.startsWith("claude-") : Boolean(opt.fastTier);
}

export function codexFastTier(modelId: string, models?: readonly ModelOption[]): string | null {
  return findModelOption(modelId, models)?.fastTier ?? null;
}

// Effort a fresh agent on this model runs at: the preset's initial level,
// else the backend default when we know it.
export function defaultEffortForModel(
  modelId: string,
  models?: readonly ModelOption[],
): string | null {
  const opt = findModelOption(modelId, models);
  return opt?.effort ?? opt?.defaultEffort ?? null;
}

// A Cursor or agy model the list lacks gets none: which levels it takes
// only the list names.
export function effortLevelsForModel(modelId: string, models?: readonly ModelOption[]): string[] {
  if (modelId.startsWith("qoder/")) return [];
  const known = findModelOption(modelId, models)?.effortLevels;
  if (known) return known;
  return modelId.startsWith(CURSOR_PREFIX) || modelId.startsWith(AGY_PREFIX) ? [] : EFFORT_FIVE;
}

// Adaptive thinking (with a display option) is a Claude 4.6+ feature; codex
// models carry effort levels too, so gate on backend as well.
export function supportsAdaptiveThinking(
  modelId: string,
  models?: readonly ModelOption[],
): boolean {
  const opt = findModelOption(modelId, models);
  if (!opt) return isNewClaude(modelId, models);
  return opt.backend === "claude" && (opt.effortLevels?.length ?? 0) > 0;
}
