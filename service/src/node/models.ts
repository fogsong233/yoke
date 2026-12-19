import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  MODEL_OPTIONS,
  effortLevelsForModel,
  type Backend,
  type ModelOption,
} from "../config/presets";
import { agyBinary } from "./platform/executables";
import { spawnAgy, type SessionResponse } from "./session/acp";
import { AppServerClient, type Transport } from "./session/codex-rpc";

const AGY_PREFIX = "agy/";
const AGY_PROBE_TIMEOUT_MS = 12_000;
const AGY_VERSION_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 60_000;
const AGY_VERSION_INTERVAL_MS = 10 * 60_000;

const EFFORT_ORDER = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
];

function sortEffortLevels(levels: Iterable<string>): string[] {
  const unique: string[] = [];
  for (const raw of levels) {
    const level = raw.trim();
    if (level && !unique.includes(level)) unique.push(level);
  }
  return unique.sort((a, b) => {
    const ia = EFFORT_ORDER.indexOf(a);
    const ib = EFFORT_ORDER.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return 0;
  });
}

function pickDefaultEffort(levels: string[], preferred?: string): string | undefined {
  if (levels.length === 0) return undefined;
  if (preferred && levels.includes(preferred)) return preferred;
  if (levels.includes("high")) return "high";
  if (levels.includes("medium")) return "medium";
  return levels[0];
}

// Parses `agy acp` `session/new` response (`configOptions` + `models.availableModels`)
// into ModelOption entries for every model agy exposes (Gemini, Claude/Opus, GPT, etc.).
export function parseAgyModels(response: SessionResponse | null | undefined): ModelOption[] | null {
  if (!response || typeof response !== "object") return null;
  const configOptions = Array.isArray(response.configOptions) ? response.configOptions : [];
  const modelConfig = configOptions.find((o) => o && o.id === "model");
  const thoughtConfig = configOptions.find((o) => o && o.id === "thought_level");
  const available = Array.isArray(response.models?.availableModels)
    ? response.models.availableModels.filter(
        (m): m is { modelId: string; name?: string } =>
          !!m && typeof m.modelId === "string" && m.modelId.trim().length > 0,
      )
    : [];

  const modelOptions = Array.isArray(modelConfig?.options)
    ? modelConfig.options.filter(
        (o): o is { value: string; name?: string } =>
          !!o && typeof o.value === "string" && o.value.trim().length > 0,
      )
    : [];

  if (modelOptions.length > 0) {
    const uniqueOptions: Array<{ value: string; name?: string }> = [];
    const knownValues = new Set<string>();
    for (const opt of modelOptions) {
      const value = opt.value.trim();
      if (knownValues.has(value)) continue;
      knownValues.add(value);
      uniqueOptions.push({ value, name: opt.name?.trim() });
    }
    const sortedByLength = [...knownValues].sort((a, b) => b.length - a.length);
    const levelsByModel = new Map<string, string[]>();
    for (const { value } of uniqueOptions) levelsByModel.set(value, []);

    for (const entry of available) {
      const modelId = entry.modelId.trim();
      // Exact match to a model value means no thought-level suffix (e.g. gpt-oss-120b-medium,
      // gemini-pro-orchestrator-neon).
      if (knownValues.has(modelId)) continue;
      const base = sortedByLength.find((v) => modelId.startsWith(`${v}-`));
      if (!base) continue;
      const suffix = modelId.slice(base.length + 1).trim();
      if (!suffix || /\s/.test(suffix)) continue;
      levelsByModel.get(base)?.push(suffix);
    }

    const currentModel = modelConfig?.currentValue?.trim();
    if (currentModel && knownValues.has(currentModel) && Array.isArray(thoughtConfig?.options)) {
      const currentLevels = levelsByModel.get(currentModel)!;
      for (const opt of thoughtConfig.options) {
        if (typeof opt?.value === "string" && opt.value.trim()) {
          currentLevels.push(opt.value.trim());
        }
      }
    }

    const currentModelId = response.models?.currentModelId?.trim();
    return uniqueOptions.map(({ value, name }) => {
      const effortLevels = sortEffortLevels(levelsByModel.get(value) ?? []);
      let preferred: string | undefined;
      if (value === currentModel) {
        if (typeof thoughtConfig?.currentValue === "string") {
          preferred = thoughtConfig.currentValue.trim();
        } else if (currentModelId?.startsWith(`${value}-`)) {
          preferred = currentModelId.slice(value.length + 1).trim();
        }
      }
      const defaultEffort = pickDefaultEffort(effortLevels, preferred);
      return {
        id: `${AGY_PREFIX}${value}`,
        label: name || value,
        backend: "agy" as const,
        effortLevels,
        ...(defaultEffort ? { defaultEffort } : {}),
      };
    });
  }

  // Fallback when only `models.availableModels` is returned without `configOptions`.
  if (available.length === 0) return null;
  const suffixRe = new RegExp(`-(${EFFORT_ORDER.join("|")})$`);
  const grouped = new Map<string, { label: string; levels: string[]; count: number }>();
  for (const entry of available) {
    const id = entry.modelId.trim();
    const match = suffixRe.exec(id);
    const hasLevelLabel = match && entry.name ? /\([^)]+\)\s*$/.test(entry.name.trim()) : false;
    if (match && hasLevelLabel) {
      const base = id.slice(0, -match[0].length);
      const level = match[1];
      const baseLabel = entry.name!.replace(/\s*\([^)]+\)\s*$/, "").trim() || base;
      const item = grouped.get(base) ?? { label: baseLabel, levels: [], count: 0 };
      item.levels.push(level);
      item.count++;
      grouped.set(base, item);
    } else {
      const item = grouped.get(id) ?? { label: entry.name?.trim() || id, levels: [], count: 0 };
      item.count++;
      grouped.set(id, item);
    }
  }
  const currentModelId = response.models?.currentModelId?.trim();
  const out: ModelOption[] = [];
  for (const [value, info] of grouped) {
    const effortLevels = sortEffortLevels(info.levels);
    const preferred =
      currentModelId && currentModelId.startsWith(`${value}-`)
        ? currentModelId.slice(value.length + 1)
        : undefined;
    const defaultEffort = pickDefaultEffort(effortLevels, preferred);
    out.push({
      id: `${AGY_PREFIX}${value}`,
      label: info.label,
      backend: "agy",
      effortLevels,
      ...(defaultEffort ? { defaultEffort } : {}),
    });
  }
  return out.length ? out : null;
}

export interface ProbeAgyOptions {
  cwd?: string;
  tempRoot?: string;
  timeoutMs?: number;
  transport?: (cwd: string) => Transport;
  onTransport?: (transport: Transport | null) => void;
}

// Zero-quota discovery: spawns `agy acp` in a fresh empty directory, sends ONLY
// `initialize` + `session/new` (never `session/prompt`), parses models, and tears down.
export async function probeAgyModels(opts: ProbeAgyOptions = {}): Promise<ModelOption[] | null> {
  if (process.env.VITEST && !opts.transport) return null;
  let tempDir: string | null = null;
  let cwd = opts.cwd;
  if (!cwd) {
    try {
      tempDir = fs.mkdtempSync(path.join(opts.tempRoot ?? os.tmpdir(), "agent-team-agy-models-"));
      cwd = tempDir;
    } catch {
      return null;
    }
  }
  const cleanupDir = () => {
    if (!tempDir) return;
    const dir = tempDir;
    tempDir = null;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Child process may still hold the directory briefly on Windows; retry async.
      setTimeout(() => {
        fs.rm(dir, { recursive: true, force: true }, () => {});
      }, 250).unref();
    }
  };

  let transport: Transport;
  try {
    transport = opts.transport ? opts.transport(cwd) : spawnAgy({ cwd, args: [] });
  } catch {
    cleanupDir();
    return null;
  }
  opts.onTransport?.(transport);

  const client = new AppServerClient(transport, {
    notification: () => {},
    request: () => Promise.reject(new Error("agent-team model probe handles no requests")),
    close: () => {
      cleanupDir();
    },
  });

  let timer: NodeJS.Timeout | null = null;
  const timeoutMs = opts.timeoutMs ?? AGY_PROBE_TIMEOUT_MS;
  try {
    const run = (async () => {
      await client.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "agent-team", version: "0" },
      });
      const res = await client.request<SessionResponse>("session/new", {
        cwd,
        mcpServers: [],
      });
      return parseAgyModels(res);
    })();
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        client.close();
        resolve(null);
      }, timeoutMs);
      timer.unref();
    });
    return await Promise.race([run, timeout]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    opts.onTransport?.(null);
    client.close();
    cleanupDir();
  }
}

interface CodexCacheEntry {
  slug?: unknown;
  display_name?: unknown;
  default_reasoning_level?: unknown;
  supported_reasoning_levels?: unknown;
  visibility?: unknown;
  priority?: unknown;
  context_window?: unknown;
  max_context_window?: unknown;
  additional_speed_tiers?: unknown;
  service_tiers?: unknown;
}

function extractCodexEfforts(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const levels: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      if (!levels.includes(item.trim())) levels.push(item.trim());
    } else if (
      item &&
      typeof item === "object" &&
      typeof (item as { effort?: unknown }).effort === "string"
    ) {
      const effort = (item as { effort: string }).effort.trim();
      if (effort && !levels.includes(effort)) levels.push(effort);
    }
  }
  return levels;
}

function extractCodexFastTier(entry: CodexCacheEntry): string | undefined {
  if (Array.isArray(entry.service_tiers)) {
    for (const tier of entry.service_tiers) {
      if (!tier || typeof tier !== "object") continue;
      const id =
        typeof (tier as { id?: unknown }).id === "string" ? (tier as { id: string }).id : "";
      const name =
        typeof (tier as { name?: unknown }).name === "string"
          ? (tier as { name: string }).name
          : "";
      if (id && (name.toLowerCase() === "fast" || id === "priority")) return id;
    }
  }
  if (
    Array.isArray(entry.additional_speed_tiers) &&
    entry.additional_speed_tiers.some((t) => t === "fast")
  ) {
    return "priority";
  }
  return undefined;
}

export function parseCodexModelsCache(
  raw: string,
): { models: ModelOption[]; clientVersion?: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as { models?: unknown; client_version?: unknown };
  if (!Array.isArray(record.models)) return null;

  const indexed = record.models
    .map((item, idx) => ({ item: item as CodexCacheEntry, idx }))
    .filter(
      ({ item }) =>
        item &&
        typeof item === "object" &&
        item.visibility === "list" &&
        typeof item.slug === "string" &&
        item.slug.trim().length > 0,
    );

  indexed.sort((a, b) => {
    const pa = typeof a.item.priority === "number" ? a.item.priority : Number.POSITIVE_INFINITY;
    const pb = typeof b.item.priority === "number" ? b.item.priority : Number.POSITIVE_INFINITY;
    return pa !== pb ? pa - pb : a.idx - b.idx;
  });

  const models: ModelOption[] = [];
  const seen = new Set<string>();
  for (const { item } of indexed) {
    const slug = (item.slug as string).trim();
    if (seen.has(slug)) continue;
    seen.add(slug);
    const label =
      typeof item.display_name === "string" && item.display_name.trim()
        ? item.display_name.trim()
        : slug;
    const effortLevels = extractCodexEfforts(item.supported_reasoning_levels);
    const defaultEffort =
      typeof item.default_reasoning_level === "string" && item.default_reasoning_level.trim()
        ? item.default_reasoning_level.trim()
        : undefined;
    const contextWindow =
      typeof item.context_window === "number" &&
      Number.isFinite(item.context_window) &&
      item.context_window > 0
        ? Math.round(item.context_window)
        : undefined;
    const maxContextWindow =
      typeof item.max_context_window === "number" &&
      Number.isFinite(item.max_context_window) &&
      item.max_context_window > 0
        ? Math.round(item.max_context_window)
        : undefined;
    const fastTier = extractCodexFastTier(item);

    models.push({
      id: slug,
      label,
      backend: "codex",
      effortLevels,
      ...(defaultEffort ? { defaultEffort } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      ...(fastTier ? { fastTier } : {}),
    });

    const oneMId = `${slug}[1m]`;
    if (maxContextWindow && maxContextWindow > (contextWindow ?? 0) && !seen.has(oneMId)) {
      seen.add(oneMId);
      models.push({
        id: oneMId,
        label: `${label} (1M)`,
        backend: "codex",
        effortLevels,
        ...(defaultEffort ? { defaultEffort } : {}),
        contextWindow: maxContextWindow,
        ...(fastTier ? { fastTier } : {}),
      });
    }
  }

  if (models.length === 0) return null;
  const clientVersion =
    typeof record.client_version === "string" && record.client_version.trim()
      ? record.client_version.trim()
      : undefined;
  return { models, clientVersion };
}

export function codexModelsCachePath(codexHome?: string): string {
  const home = codexHome ?? process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
  return path.join(home, "models_cache.json");
}

export function statCodexModelsCache(codexHome?: string): string | null {
  try {
    const st = fs.statSync(codexModelsCachePath(codexHome));
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

export function readCodexModels(
  codexHome?: string,
): { models: ModelOption[]; clientVersion?: string; signature: string } | null {
  const file = codexModelsCachePath(codexHome);
  try {
    const st = fs.statSync(file);
    const raw = fs.readFileSync(file, "utf8");
    const parsed = parseCodexModelsCache(raw);
    if (!parsed) return null;
    return { ...parsed, signature: `${st.mtimeMs}:${st.size}` };
  } catch {
    return null;
  }
}

function statAgyBinary(): string | null {
  try {
    const bin = agyBinary();
    const real = fs.realpathSync(bin);
    const st = fs.statSync(real);
    return `${real}:${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

function readAgyVersion(): Promise<string | null> {
  if (process.env.VITEST) return Promise.resolve(null);
  let bin: string;
  try {
    bin = agyBinary();
  } catch {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    execFile(
      bin,
      ["--version"],
      { timeout: AGY_VERSION_TIMEOUT_MS, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(null);
        const version = stdout.trim();
        resolve(version || null);
      },
    );
  });
}

function normalizeStatic(opt: ModelOption): ModelOption {
  return {
    ...opt,
    effortLevels: opt.effortLevels ? [...opt.effortLevels] : effortLevelsForModel(opt.id),
  };
}

function mergeOne(staticOpt: ModelOption | undefined, dynamicOpt: ModelOption): ModelOption {
  const effortLevels =
    dynamicOpt.effortLevels !== undefined
      ? [...dynamicOpt.effortLevels]
      : staticOpt?.effortLevels
        ? [...staticOpt.effortLevels]
        : [];
  const effort =
    staticOpt?.effort && effortLevels.includes(staticOpt.effort) ? staticOpt.effort : undefined;
  const defaultEffort =
    dynamicOpt.defaultEffort && effortLevels.includes(dynamicOpt.defaultEffort)
      ? dynamicOpt.defaultEffort
      : staticOpt?.defaultEffort && effortLevels.includes(staticOpt.defaultEffort)
        ? staticOpt.defaultEffort
        : undefined;
  const contextWindow = dynamicOpt.contextWindow ?? staticOpt?.contextWindow;
  const fastTier = dynamicOpt.fastTier ?? staticOpt?.fastTier;
  return {
    ...(staticOpt?.cursorParams ? { cursorParams: staticOpt.cursorParams } : {}),
    id: dynamicOpt.id,
    label: staticOpt?.label || dynamicOpt.label,
    backend: dynamicOpt.backend,
    ...(effort ? { effort } : {}),
    effortLevels,
    ...(defaultEffort ? { defaultEffort } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(fastTier ? { fastTier } : {}),
  };
}

export type DiscoveredModels = Partial<Record<Backend, readonly ModelOption[] | null>>;

// Merges dynamically discovered models with the static baseline by model ID:
// - Backends with successful discovery place discovered models first (preserving live
//   priority/order), update matching static IDs with the latest effortLevels/defaults/
//   contextWindow/fastTier, and retain any static-only IDs for fallback compatibility.
// - Backends without discovery (or whose probe failed/returned empty) fall back cleanly
//   to the static MODEL_OPTIONS entries.
export function mergeModels(
  staticModels: readonly ModelOption[],
  discovered: DiscoveredModels,
): ModelOption[] {
  const staticNormalized = staticModels.map(normalizeStatic);
  const staticById = new Map(staticNormalized.map((m) => [m.id, m]));
  const backendOrder: Backend[] = [];
  const staticByBackend = new Map<Backend, ModelOption[]>();
  for (const m of staticNormalized) {
    if (!staticByBackend.has(m.backend)) {
      backendOrder.push(m.backend);
      staticByBackend.set(m.backend, []);
    }
    staticByBackend.get(m.backend)!.push(m);
  }
  for (const backend of Object.keys(discovered) as Backend[]) {
    if (!staticByBackend.has(backend) && discovered[backend]?.length) {
      backendOrder.push(backend);
      staticByBackend.set(backend, []);
    }
  }

  const result: ModelOption[] = [];
  const seen = new Set<string>();
  for (const backend of backendOrder) {
    const dyn = discovered[backend];
    if (dyn && dyn.length > 0) {
      for (const item of dyn) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        result.push(mergeOne(staticById.get(item.id), { ...item, backend }));
      }
    }
    for (const item of staticByBackend.get(backend) ?? []) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      result.push(item);
    }
  }
  return result;
}

export interface ModelDiscoveryOptions {
  staticModels?: readonly ModelOption[];
  codexHome?: string;
  probeAgy?: () => Promise<ModelOption[] | null>;
  readCodex?: () => { models: ModelOption[]; signature: string } | null;
  statCodex?: () => string | null;
  statAgy?: () => string | null;
  readAgyVersion?: () => Promise<string | null>;
  onChange?: (models: ModelOption[]) => void;
  pollIntervalMs?: number;
  agyVersionIntervalMs?: number;
  autoStart?: boolean;
}

export class ModelDiscovery {
  private readonly staticModels: readonly ModelOption[];
  private readonly onChange?: (models: ModelOption[]) => void;
  private readonly probeAgyFn: () => Promise<ModelOption[] | null>;
  private readonly readCodexFn: () => { models: ModelOption[]; signature: string } | null;
  private readonly statCodexFn: () => string | null;
  private readonly statAgyFn: () => string | null;
  private readonly readAgyVersionFn: () => Promise<string | null>;
  private readonly agyVersionIntervalMs: number;
  private readonly customAgyVersion: boolean;

  private discovered: DiscoveredModels = {};
  private current: ModelOption[];
  private serialized: string;
  private codexSignature: string | null = null;
  private agySignature: string | null = null;
  private agyVersion: string | null = null;
  private agyVersionCheckedAt = 0;
  private inFlight: Promise<ModelOption[]> | null = null;
  private activeTransport: Transport | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(opts: ModelDiscoveryOptions = {}) {
    this.staticModels = opts.staticModels ?? MODEL_OPTIONS;
    this.onChange = opts.onChange;
    const isTest = Boolean(process.env.VITEST);
    this.probeAgyFn =
      opts.probeAgy ??
      (isTest
        ? () => Promise.resolve(null)
        : () =>
            probeAgyModels({
              onTransport: (t) => {
                this.activeTransport = t;
              },
            }));
    this.readCodexFn =
      opts.readCodex ??
      (isTest && !opts.codexHome ? () => null : () => readCodexModels(opts.codexHome));
    this.statCodexFn =
      opts.statCodex ??
      (isTest && !opts.codexHome ? () => null : () => statCodexModelsCache(opts.codexHome));
    this.statAgyFn = opts.statAgy ?? (isTest ? () => null : statAgyBinary);
    this.readAgyVersionFn =
      opts.readAgyVersion ?? (isTest ? () => Promise.resolve(null) : readAgyVersion);
    this.agyVersionIntervalMs = opts.agyVersionIntervalMs ?? AGY_VERSION_INTERVAL_MS;
    this.customAgyVersion = Boolean(opts.readAgyVersion);

    this.current = mergeModels(this.staticModels, this.discovered);
    this.serialized = JSON.stringify(this.current);

    if (opts.autoStart !== false) {
      this.start(opts.pollIntervalMs ?? POLL_INTERVAL_MS);
    }
  }

  get models(): ModelOption[] {
    return this.current;
  }

  start(pollIntervalMs = POLL_INTERVAL_MS): void {
    if (this.closed) return;
    void this.refresh();
    if (!this.pollTimer && pollIntervalMs > 0) {
      this.pollTimer = setInterval(() => {
        void this.checkForUpdates();
      }, pollIntervalMs);
      this.pollTimer.unref();
    }
  }

  refresh(): Promise<ModelOption[]> {
    if (this.closed) return Promise.resolve(this.current);
    if (this.inFlight) return this.inFlight;
    const run = this.runProbe({ agy: true, codex: true }).finally(() => {
      if (this.inFlight === run) this.inFlight = null;
    });
    this.inFlight = run;
    return run;
  }

  async checkForUpdates(): Promise<boolean> {
    if (this.closed || this.inFlight) return false;
    const nextCodexSig = this.statCodexFn();
    const codexChanged = nextCodexSig !== this.codexSignature;

    const nextAgySig = this.statAgyFn();
    let agyChanged = nextAgySig !== this.agySignature;
    if (
      !agyChanged &&
      (nextAgySig !== null || this.customAgyVersion) &&
      Date.now() - this.agyVersionCheckedAt >= this.agyVersionIntervalMs
    ) {
      this.agyVersionCheckedAt = Date.now();
      const nextVersion = await this.readAgyVersionFn().catch(() => null);
      if (nextVersion && nextVersion !== this.agyVersion) {
        this.agyVersion = nextVersion;
        agyChanged = true;
      }
    }

    if (!codexChanged && !agyChanged) return false;
    const before = this.serialized;
    const run = this.runProbe({ agy: agyChanged, codex: codexChanged }).finally(() => {
      if (this.inFlight === run) this.inFlight = null;
    });
    this.inFlight = run;
    await run;
    return this.serialized !== before;
  }

  private async runProbe(targets: { agy: boolean; codex: boolean }): Promise<ModelOption[]> {
    if (targets.codex) {
      this.codexSignature = this.statCodexFn();
      const codex = this.readCodexFn();
      if (codex?.models.length) {
        this.discovered.codex = codex.models;
        this.codexSignature = codex.signature;
      } else if (this.codexSignature === null) {
        delete this.discovered.codex;
      }
      this.applyMerged();
    }

    if (targets.agy && !this.closed) {
      this.agySignature = this.statAgyFn();
      const [agyModels, version] = await Promise.all([
        this.probeAgyFn().catch(() => null),
        this.readAgyVersionFn().catch(() => null),
      ]);
      this.agyVersionCheckedAt = Date.now();
      if (version) this.agyVersion = version;
      if (this.closed) return this.current;
      if (agyModels && agyModels.length > 0) {
        this.discovered.agy = agyModels;
      }
      this.applyMerged();
    }

    return this.current;
  }

  private applyMerged(): void {
    const next = mergeModels(this.staticModels, this.discovered);
    const nextSerialized = JSON.stringify(next);
    if (nextSerialized === this.serialized) return;
    this.current = next;
    this.serialized = nextSerialized;
    this.onChange?.(this.current);
  }

  close(): void {
    this.closed = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.activeTransport?.close();
    this.activeTransport = null;
  }
}
