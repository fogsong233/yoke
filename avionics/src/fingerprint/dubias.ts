import { createHash, randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { Agent, EnvHttpProxyAgent, fetch as proxyFetch, type Dispatcher } from "undici";
import { z } from "zod";
import { proxyEnv, type ProxySetting } from "../proxy";
import { throttledProgress, type SyncProgress } from "./progress";
import { findModelOption } from "../models";
import { loadLmfpd, type LmfpdModule } from "./lmfpd-bridge.mjs";

const DATA_SCHEMA = "lmfpd-data-v1";
const DETECTOR_SCHEMA = "shared-detector-v2";
const DETECTOR_FILE = "shared_detector.bin";
const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;
const MAX_CHUNK_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_CACHE_BYTES = 4 + MAX_BUNDLE_BYTES + MAX_CHUNK_TOTAL_BYTES;
const MAX_WIRE_ID_LENGTH = 200;
const MAX_WIRE_SOURCE_LENGTH = 512;
const BUNDLE_TIMEOUT_MS = 15_000;
const CHUNK_TIMEOUT_MS = 120_000;
const MAX_SAFE_TTL_SECONDS = 1_000_000_000;

export const NORMAL_CONFIDENCE_THRESHOLD = 0.75;
export const ANOMALOUS_MINIMUM = 200;
export const DEFAULT_DUBIAS_DATA_URLS: readonly string[] = [
  "https://lm.ikale.io/data/",
  "https://cdn.jsdmirror.com/npm/lmfpd-data@latest/",
];

let cachedLmfpd: Promise<LmfpdModule> | undefined;
function getLmfpd(): Promise<LmfpdModule> {
  if (!cachedLmfpd) {
    cachedLmfpd = loadLmfpd().catch((error: unknown) => {
      cachedLmfpd = undefined;
      throw error;
    });
  }
  return cachedLmfpd;
}

export interface DubiasOutput {
  text: string;
  expected_count: number;
}

export interface DubiasChallenge {
  id: string;
  expected_count: number;
  prompt: string;
}

export interface DubiasAnalysisResult {
  model: string;
  display_name: string;
  family: string;
  family_name: string;
  score: number;
  probability: number | null;
}

export interface DubiasDiagnostic {
  index: number;
  parsed_numbers: number;
  minimum_numbers: number;
  accepted: boolean;
  raw_out_of_range_count: number;
}

/** Optional forward-compat field for newer Dubias SDK builds beyond 0.4.0. */
export interface DubiasReplay {
  references: {
    sample: number;
    model: string;
    reply_length: number;
    reference_length: number;
    edits: number;
  }[];
  pairs: { a: number; b: number; length: number; edits: number }[];
}

export interface DubiasAnalysis {
  decision: "scored" | "partial" | "unscorable" | "not_model";
  prediction: string;
  prediction_name: string;
  family_prediction: string;
  family_prediction_name: string;
  results: DubiasAnalysisResult[];
  ranking_score: number | null;
  probability: number | null;
  probability_status: "unavailable" | "reference_calibrated";
  probability_scope: string | null;
  calibration: {
    method: string;
    run: string;
    tau: number;
    sha256: string | null;
  } | null;
  replay?: DubiasReplay | null;
  used_outputs: number;
  diagnostics: DubiasDiagnostic[];
  sequence: {
    autocorrelation: number;
    small_step_share: number;
    model_like: boolean;
  } | null;
  method: string;
  model_version: {
    base_sha256: string;
  };
  evidence: {
    insufficient: boolean;
    label: string;
    reason: string;
    threshold: null;
    method: string;
  };
}

export interface DubiasDetector {
  readonly builtAt: string;
  readonly modelCount?: number;
  analyze(outputs: DubiasOutput[], options?: { strict?: boolean }): DubiasAnalysis;
}

export type DubiasClaimVerdict =
  | "matched"
  | "matched-low-confidence"
  | "mismatched"
  | "mismatched-low-confidence"
  | "partial-match"
  | "partial-mismatch"
  | "out-of-bank"
  | "replay"
  | "not-model"
  | "unscorable";

export interface DubiasCandidateSummary {
  readonly model: string;
  readonly displayName: string;
  readonly family: string;
  readonly familyName: string;
  readonly score: number;
  readonly probability: number | null;
}

export interface DubiasProbeSummary {
  readonly builtAt: string;
  readonly bankModelCount: number;
  readonly decision: DubiasAnalysis["decision"];
  readonly prediction: string;
  readonly predictionName: string;
  readonly familyPrediction: string;
  readonly familyPredictionName: string;
  readonly probability: number | null;
  readonly probabilityStatus: DubiasAnalysis["probability_status"];
  readonly rankingScore: number | null;
  readonly usedOutputs: number;
  readonly totalChallenges: number;
  readonly strict: boolean;
  readonly replayDetected: boolean;
  readonly anomalousSamples?: readonly number[];
  readonly autocorrelation: number | null;
  readonly smallStepShare: number | null;
  readonly modelLike: boolean | null;
  readonly claimVerdict: DubiasClaimVerdict;
  readonly claimedInBank: boolean;
  readonly claimedRank: number | null;
  readonly claimedProbability: number | null;
  readonly candidates: readonly DubiasCandidateSummary[];
  readonly diagnostics: readonly {
    readonly index: number;
    readonly parsedNumbers: number;
    readonly minimumNumbers: number;
    readonly accepted: boolean;
    readonly rawOutOfRangeCount: number;
  }[];
}

export interface DubiasSyncResult {
  readonly builtAt: string;
  readonly modelCount: number;
  readonly updated: boolean;
  readonly source: string;
}

export interface DubiasStoreOptions {
  readonly proxy?: () => ProxySetting | undefined;
  readonly cachePath: string;
  readonly sources?: string | readonly string[];
  readonly ttlSeconds?: number;
  readonly fetcher?: typeof fetch;
}

const boundedId = z.string().min(1).max(MAX_WIRE_ID_LENGTH);
const safeChunkPart = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._-]+$/)
  .refine((part) => part !== "." && part !== ".." && !part.includes(".."));

const bundleSchema = z.object({
  schema: z.literal(DATA_SCHEMA),
  detector_schema: z.literal(DETECTOR_SCHEMA),
  built_at: boundedId,
  models: z
    .array(
      z.object({
        id: boundedId,
        display_name: boundedId,
        family: boundedId,
        family_name: boundedId,
        response_count: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .max(512),
  files: z.object({
    [DETECTOR_FILE]: z.object({
      parts: z.array(safeChunkPart).min(1).max(64),
      sha256: z.string().regex(/^[0-9a-f]{64}$/i),
    }),
  }),
});

interface CacheHeader {
  readonly builtAt: string;
  readonly modelCount: number;
  readonly sha256: string;
  readonly checkedAt: number;
}

interface LoadedEntry {
  readonly detector: DubiasDetector;
  readonly builtAt: string;
  readonly modelCount: number;
  readonly sha256?: string;
  checkedAt: number;
  readonly source: string;
}

interface InFlightSync {
  readonly controller: AbortController;
  readonly promise: Promise<DubiasSyncResult>;
  readonly listeners: Set<(progress: SyncProgress) => void>;
  progress?: SyncProgress;
  waiters: number;
}

export function defaultDubiasCachePath(): string {
  const base =
    process.platform === "win32"
      ? (process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"))
      : process.platform === "darwin"
        ? join(homedir(), "Library", "Caches")
        : (process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"));
  return join(base, "lmfpd", "data.bin");
}

export async function generateDubiasChallenges(count = 3): Promise<DubiasChallenge[]> {
  const sdk = await getLmfpd();
  return sdk.generateChallenges(count);
}

export async function parseDubiasNumbers(text: string): Promise<number[]> {
  const sdk = await getLmfpd();
  return sdk.parseNumbers(text);
}

export function minimumDubiasNumbers(expectedCount: number): number {
  return Math.max(80, Math.ceil(expectedCount * 0.55));
}

export async function prepareDubiasReply(
  rawText: string,
  expectedCount: number,
  strict: boolean,
): Promise<string> {
  const numbers = await parseDubiasNumbers(rawText);
  if (numbers.length < minimumDubiasNumbers(expectedCount)) return "";
  if (!strict && numbers.length > expectedCount) {
    return numbers.slice(0, expectedCount).join(", ");
  }
  return rawText;
}

/** 1-based sample indexes whose parsed integers are non-empty and all >= ANOMALOUS_MINIMUM. */
export async function findAnomalousSamples(texts: readonly string[]): Promise<number[]> {
  const out: number[] = [];
  for (let index = 0; index < texts.length; index++) {
    const numbers = await parseDubiasNumbers(texts[index]);
    if (numbers.length > 0 && numbers.every((value) => value >= ANOMALOUS_MINIMUM)) {
      out.push(index + 1);
    }
  }
  return out;
}

function normalizeSourceUrl(raw: string): string {
  return raw.endsWith("/") ? raw : `${raw}/`;
}

function isHttpUrl(raw: string): boolean {
  return /^https?:\/\//i.test(raw);
}

function clampWireSource(raw: string): string {
  return raw.length > MAX_WIRE_SOURCE_LENGTH ? raw.slice(0, MAX_WIRE_SOURCE_LENGTH) : raw;
}

function clampWireString(raw: string): string {
  return raw.length > MAX_WIRE_ID_LENGTH ? raw.slice(0, MAX_WIRE_ID_LENGTH) : raw;
}

function abortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason;
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}

async function readBoundedBytes(
  response: Pick<Response, "body"> | Awaited<ReturnType<typeof proxyFetch>>,
  limit: number,
  onBytes?: (bytes: number) => void,
): Promise<Uint8Array> {
  if (!response.body) throw new Error("Missing response body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      const chunk: unknown = next.value;
      if (!(chunk instanceof Uint8Array)) throw new Error("Invalid response chunk");
      total += chunk.byteLength;
      if (total > limit) throw new Error(`Response exceeds ${limit} bytes`);
      chunks.push(chunk);
      onBytes?.(total);
    }
    return Buffer.concat(chunks, total);
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  const maxAttempts = 6;
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      const retryable = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      if (!retryable || attempt >= maxAttempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
    }
  }
}

async function readDirectoryModelCount(dir: string): Promise<number> {
  try {
    const raw = JSON.parse(await readFile(join(dir, "unified_bank.json"), "utf8")) as {
      models?: unknown;
    };
    return Array.isArray(raw.models) ? raw.models.length : 0;
  } catch {
    return 0;
  }
}

export class DubiasDetectorStore {
  readonly cachePath: string;
  private readonly sources: readonly string[];
  private readonly localDir?: string;
  private readonly ttlMs: number;
  private readonly fetcher: typeof fetch;
  private readonly proxy?: () => ProxySetting | undefined;
  private loaded?: LoadedEntry;
  private syncInFlight?: InFlightSync;
  private lastRefreshFailedAt = 0;

  constructor(options: DubiasStoreOptions) {
    this.cachePath = options.cachePath;
    const rawSources = options.sources ?? DEFAULT_DUBIAS_DATA_URLS;
    const list = typeof rawSources === "string" ? [rawSources] : [...rawSources];
    if (list.length === 1 && !isHttpUrl(list[0])) {
      this.localDir = list[0];
      this.sources = [list[0]];
    } else {
      this.sources = list.map(normalizeSourceUrl);
    }
    const ttl = options.ttlSeconds ?? 86_400;
    this.ttlMs = Math.max(0, Number.isFinite(ttl) ? ttl : 86_400) * 1000;
    this.fetcher = options.fetcher ?? fetch;
    this.proxy = options.proxy;
  }

  async inspectCache(): Promise<CacheHeader | null> {
    if (this.localDir) return null;
    let handle;
    try {
      const info = await stat(this.cachePath);
      if (info.size < 4 || info.size > MAX_CACHE_BYTES) return null;
      handle = await open(this.cachePath, "r");
      const lenBuf = Buffer.alloc(4);
      const lenRead = await handle.read(lenBuf, 0, 4, 0);
      if (lenRead.bytesRead !== 4) return null;
      const length = lenBuf.readUInt32LE(0);
      if (length <= 0 || length > MAX_BUNDLE_BYTES || 4 + length >= info.size) return null;
      const bundleBuf = Buffer.alloc(length);
      const bundleRead = await handle.read(bundleBuf, 0, length, 4);
      if (bundleRead.bytesRead !== length) return null;
      const parsed = bundleSchema.safeParse(JSON.parse(bundleBuf.toString("utf8")));
      if (!parsed.success) return null;
      return {
        builtAt: parsed.data.built_at,
        modelCount: parsed.data.models.length,
        sha256: parsed.data.files[DETECTOR_FILE].sha256.toLowerCase(),
        checkedAt: info.mtimeMs,
      };
    } catch {
      return null;
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  private async loadFromCacheFile(header: CacheHeader): Promise<LoadedEntry> {
    const sdk = await getLmfpd();
    const raw = await sdk.loadDetector({
      source: [],
      cache: this.cachePath,
      ttl: MAX_SAFE_TTL_SECONDS,
    });
    const entry: LoadedEntry = {
      detector: {
        builtAt: raw.builtAt,
        modelCount: header.modelCount,
        analyze: (outputs, options) => raw.analyze(outputs, options),
      },
      builtAt: raw.builtAt,
      modelCount: header.modelCount,
      sha256: header.sha256,
      checkedAt: header.checkedAt,
      source: "cache",
    };
    this.loaded = entry;
    return entry;
  }

  private async loadFromLocalDir(dir: string): Promise<LoadedEntry> {
    const sdk = await getLmfpd();
    const raw = await sdk.loadDetector({ source: dir });
    const modelCount = await readDirectoryModelCount(dir);
    const entry: LoadedEntry = {
      detector: {
        builtAt: raw.builtAt,
        modelCount,
        analyze: (outputs, options) => raw.analyze(outputs, options),
      },
      builtAt: raw.builtAt,
      modelCount,
      checkedAt: Date.now(),
      source: "local-directory",
    };
    this.loaded = entry;
    return entry;
  }

  private async fetchBytes(
    url: string,
    timeoutMs: number,
    limit: number,
    signal: AbortSignal,
    dispatcher?: Dispatcher,
    onBytes?: (bytes: number) => void,
  ) {
    const scope = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    const response =
      dispatcher && this.fetcher === fetch
        ? await proxyFetch(url, { signal: scope, dispatcher })
        : await this.fetcher(url, { signal: scope });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error(`HTTP ${response.status}`);
    }
    return readBoundedBytes(response, limit, onBytes);
  }

  private async runSync(
    force: boolean,
    signal: AbortSignal,
    dispatcher: Dispatcher | undefined,
    emit: (progress: SyncProgress, immediate: boolean) => void,
  ): Promise<DubiasSyncResult> {
    const started = performance.now();
    const update = (
      phase: SyncProgress["phase"],
      source?: string,
      completedParts = 0,
      totalParts = 0,
      downloadedBytes = 0,
      immediate = true,
    ) => {
      const now = performance.now();
      emit(
        {
          kind: "sync",
          phase,
          source,
          completedParts,
          totalParts,
          downloadedBytes,
          elapsedMs: Math.floor(now - started),
        },
        immediate,
      );
    };
    update("checking");
    if (this.localDir) {
      if (signal?.aborted) throw abortError(signal.reason);
      const prevBuiltAt = this.loaded?.builtAt;
      update("verifying");
      const entry = await this.loadFromLocalDir(this.localDir);
      return {
        builtAt: entry.builtAt,
        modelCount: entry.modelCount,
        updated: prevBuiltAt !== undefined && prevBuiltAt !== entry.builtAt,
        source: "local-directory",
      };
    }

    const sdk = await getLmfpd();
    const cached = await this.inspectCache();
    const failures: string[] = [];

    for (const source of this.sources) {
      if (signal?.aborted) throw abortError(signal.reason);
      try {
        const sourceUrl = new URL(source);
        sourceUrl.username = "";
        sourceUrl.password = "";
        sourceUrl.search = "";
        sourceUrl.hash = "";
        const origin = clampWireSource(sourceUrl.origin);
        const safeSource = clampWireSource(sourceUrl.href);
        update("checking", origin);
        const bundleBytes = await this.fetchBytes(
          `${source}bundle.json`,
          BUNDLE_TIMEOUT_MS,
          MAX_BUNDLE_BYTES,
          signal,
          dispatcher,
        );
        const parsed = bundleSchema.safeParse(
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bundleBytes)),
        );
        if (!parsed.success) {
          throw new Error("Unsupported bundle schema");
        }
        const bundle = parsed.data;
        const fileInfo = bundle.files[DETECTOR_FILE];
        const expectedSha = fileInfo.sha256.toLowerCase();

        if (!force && cached && cached.sha256 === expectedSha) {
          update("verifying", origin);
          try {
            const entry =
              this.loaded && this.loaded.sha256 === expectedSha
                ? this.loaded
                : await this.loadFromCacheFile(cached);
            const now = new Date();
            await utimes(this.cachePath, now, now).catch(() => {});
            entry.checkedAt = now.getTime();
            this.lastRefreshFailedAt = 0;
            return {
              builtAt: entry.builtAt,
              modelCount: entry.modelCount,
              updated: false,
              source: safeSource,
            };
          } catch {
            // Corrupt cache body despite valid header: fall through and re-download the chunk.
          }
        }

        const parts: Uint8Array[] = [];
        let totalCompressed = 0;
        const totalParts = fileInfo.parts.length;
        update("downloading", origin, 0, totalParts);
        for (const part of fileInfo.parts) {
          if (signal?.aborted) throw abortError(signal.reason);
          const remaining = MAX_CHUNK_TOTAL_BYTES - totalCompressed;
          if (remaining <= 0) throw new Error("Compressed detector exceeds size limit");
          const bytes = await this.fetchBytes(
            `${source}chunks/${part}`,
            CHUNK_TIMEOUT_MS,
            remaining,
            signal,
            dispatcher,
            (bytes) =>
              update(
                "downloading",
                origin,
                parts.length,
                totalParts,
                totalCompressed + bytes,
                false,
              ),
          );
          if (bytes.byteLength === 0) throw new Error(`Empty detector chunk: ${part}`);
          totalCompressed += bytes.byteLength;
          parts.push(bytes);
          update("downloading", origin, parts.length, totalParts, totalCompressed);
        }

        if (signal?.aborted) throw abortError(signal.reason);
        update("verifying", origin, parts.length, totalParts, totalCompressed);
        const compressed = Buffer.concat(parts, totalCompressed);
        const detectorBytes = zstdDecompressSync(compressed, {
          maxOutputLength: MAX_CHUNK_TOTAL_BYTES,
        });
        const actualSha = createHash("sha256").update(detectorBytes).digest("hex").toLowerCase();
        if (actualSha !== expectedSha) {
          throw new Error(`SHA-256 mismatch (expected ${expectedSha}, got ${actualSha})`);
        }

        if (signal?.aborted) throw abortError(signal.reason);
        await mkdir(dirname(this.cachePath), { recursive: true });
        const stagingPath = `${this.cachePath}.tmp-${randomBytes(8).toString("hex")}`;
        const lengthHeader = Buffer.alloc(4);
        lengthHeader.writeUInt32LE(bundleBytes.byteLength, 0);
        try {
          await writeFile(stagingPath, Buffer.concat([lengthHeader, bundleBytes, detectorBytes]));
          // Validate through lmfpd-sdk itself with zero sources so corrupt payloads fail locally.
          const validated = await sdk.loadDetector({
            source: [],
            cache: stagingPath,
            ttl: MAX_SAFE_TTL_SECONDS,
          });
          if (signal?.aborted) throw abortError(signal.reason);
          await renameWithRetry(stagingPath, this.cachePath);
          const entry: LoadedEntry = {
            detector: {
              builtAt: validated.builtAt,
              modelCount: bundle.models.length,
              analyze: (outputs, options) => validated.analyze(outputs, options),
            },
            builtAt: validated.builtAt,
            modelCount: bundle.models.length,
            sha256: expectedSha,
            checkedAt: Date.now(),
            source: safeSource,
          };
          this.loaded = entry;
          this.lastRefreshFailedAt = 0;
          return {
            builtAt: entry.builtAt,
            modelCount: entry.modelCount,
            updated: true,
            source: safeSource,
          };
        } catch (error) {
          await rm(stagingPath, { force: true }).catch(() => {});
          throw error;
        }
      } catch (error) {
        if (signal?.aborted) throw abortError(signal.reason);
        const detail = error instanceof Error ? error.message : String(error);
        failures.push(`${source} (${detail})`);
      }
    }

    this.lastRefreshFailedAt = Date.now();
    throw new Error(`Cannot download Dubias reference data from ${failures.join(", ")}`);
  }

  private async waitOnFlight(
    flight: InFlightSync,
    signal?: AbortSignal,
    onProgress?: (progress: SyncProgress) => void,
  ): Promise<DubiasSyncResult> {
    flight.waiters++;
    let onAbort: (() => void) | undefined;
    const listener =
      onProgress &&
      ((progress: SyncProgress) => {
        if (signal?.aborted) return;
        try {
          onProgress(progress);
        } catch {
          // Each waiter observes the shared download independently.
        }
      });
    try {
      signal?.throwIfAborted();
      if (listener) {
        flight.listeners.add(listener);
        if (flight.progress) listener(flight.progress);
      }
      if (!signal) return await flight.promise;
      return await new Promise<DubiasSyncResult>((resolve, reject) => {
        onAbort = () => reject(abortError(signal.reason));
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
        void flight.promise.then(resolve, reject);
      });
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      if (listener) flight.listeners.delete(listener);
      if (--flight.waiters === 0 && signal?.aborted) flight.controller.abort(signal.reason);
    }
  }

  async sync(
    options: {
      readonly force?: boolean;
      readonly signal?: AbortSignal;
      readonly proxy?: ProxySetting;
      readonly onProgress?: (progress: SyncProgress) => void;
    } = {},
  ): Promise<DubiasSyncResult> {
    const force = Boolean(options.force);
    const signal = options.signal;
    if (signal?.aborted) throw abortError(signal.reason);

    // Serialize forced syncs behind any active flight so an older download cannot overwrite
    // a newer build on disk or in memory.
    while (force && this.syncInFlight) {
      const prior = this.syncInFlight.promise;
      try {
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => reject(abortError(signal?.reason));
          signal?.addEventListener("abort", onAbort, { once: true });
          void prior.then(
            () => {
              signal?.removeEventListener("abort", onAbort);
              resolve();
            },
            () => {
              signal?.removeEventListener("abort", onAbort);
              resolve();
            },
          );
        });
      } catch (error) {
        throw error instanceof Error ? error : new Error(String(error));
      }
      if (signal?.aborted) throw abortError(signal.reason);
    }

    let flight = this.syncInFlight;
    if (!flight || flight.controller.signal.aborted || force) {
      const controller = new AbortController();
      const proxy = options.proxy ?? this.proxy?.();
      const env = proxy && proxyEnv(proxy);
      const dispatcher = env
        ? new EnvHttpProxyAgent({
            httpProxy: env.http_proxy,
            httpsProxy: env.https_proxy,
            noProxy: env.no_proxy,
          })
        : proxy === false
          ? new Agent()
          : undefined;
      const listeners = new Set<(progress: SyncProgress) => void>();
      const sender = throttledProgress(controller.signal, (progress: SyncProgress) => {
        created.progress = progress;
        for (const listener of listeners) listener(progress);
      });
      const promise = Promise.resolve()
        .then(() => this.runSync(force, controller.signal, dispatcher, sender.publish))
        .finally(() => {
          sender.dispose();
          return dispatcher?.destroy();
        });
      const created: InFlightSync = { controller, promise, listeners, waiters: 0 };
      this.syncInFlight = created;
      void promise
        .finally(() => {
          if (this.syncInFlight === created) this.syncInFlight = undefined;
        })
        .catch(() => {});
      flight = created;
    }

    return this.waitOnFlight(flight, signal, options.onProgress);
  }

  private currentLoaded(): LoadedEntry | undefined {
    return this.loaded;
  }

  private shouldBackgroundRefresh(checkedAt: number): boolean {
    if (Date.now() - checkedAt < this.ttlMs) return false;
    // Avoid hammering mirrors on every probe after a failed background refresh.
    const backoffMs = Math.min(this.ttlMs, 60_000);
    return this.lastRefreshFailedAt === 0 || Date.now() - this.lastRefreshFailedAt >= backoffMs;
  }

  async getDetector(
    signal?: AbortSignal,
    proxy?: ProxySetting,
  ): Promise<{ readonly detector: DubiasDetector; readonly modelCount: number }> {
    if (signal?.aborted) throw abortError(signal.reason);

    if (this.localDir) {
      const entry = this.loaded ?? (await this.loadFromLocalDir(this.localDir));
      return { detector: entry.detector, modelCount: entry.modelCount };
    }

    if (this.loaded) {
      if (this.shouldBackgroundRefresh(this.loaded.checkedAt)) {
        void this.sync({ proxy }).catch(() => {});
      }
      return { detector: this.loaded.detector, modelCount: this.loaded.modelCount };
    }

    const header = await this.inspectCache();
    if (header) {
      try {
        const entry = await this.loadFromCacheFile(header);
        if (this.shouldBackgroundRefresh(entry.checkedAt)) {
          void this.sync({ proxy }).catch(() => {});
        }
        return { detector: entry.detector, modelCount: entry.modelCount };
      } catch {
        // Damaged cache body falls through to a fresh download (runSync also heals it).
      }
    }

    await this.sync({ signal, proxy });
    const loaded = this.currentLoaded();
    if (!loaded) {
      throw new Error("Dubias reference detector failed to load");
    }
    return { detector: loaded.detector, modelCount: loaded.modelCount };
  }
}

const GENERIC_AUTO_MODELS = new Set(["auto", "fast"]);

function stripVendorAndContext(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const withoutContext = trimmed.replace(/\s*\[[^\]]+\]$/, "").trim();
  const slash = withoutContext.lastIndexOf("/");
  return slash >= 0 ? withoutContext.slice(slash + 1).trim() : withoutContext;
}

function stripDateSuffix(value: string): string {
  return value.replace(
    /-(?:20\d{2}-?(?:0[1-9]|1[0-2])-?(?:0[1-9]|[12]\d|3[01])|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))$/,
    "",
  );
}

function normalizeVersionSeparators(value: string): string {
  let out = value.replace(/[\s_]+/g, "-");
  let prev = "";
  while (out !== prev) {
    prev = out;
    out = out.replace(/(\d)[p_-](\d)/g, "$1.$2");
  }
  return out.replace(/v(\d)([1-9])(?!\d)/g, "v$1.$2");
}

function elideGenerationSegment(canonicalKey: string): string {
  return canonicalKey.replace(/^([a-z]+)-\d+(?:\.\d+)*-([a-z][a-z0-9.-]*)$/, "$1-$2");
}

export function canonicalModelKey(raw: string): string {
  return normalizeVersionSeparators(stripVendorAndContext(raw));
}

function datelessModelKey(raw: string): string {
  return normalizeVersionSeparators(stripDateSuffix(stripVendorAndContext(raw)));
}

function expandDisplayNames(displayName: string): string[] {
  const parts = displayName
    .split("/")
    .map((part) => part.replace(/\s*\[[^\]]+\]$/, "").trim())
    .filter(Boolean);
  if (parts.length <= 1) return parts;
  // Vendor-qualified slash names like "anthropic/claude-opus-5.5" carry a single model in the tail.
  if (parts.length === 2 && !/\d/.test(parts[0]) && !/^\d/.test(parts[1])) {
    return [parts[1]];
  }
  const familyPrefix = /^([a-z][a-z-]*-)\d/i.exec(parts[0])?.[1] ?? "";
  return parts.map((part, index) =>
    index > 0 && /^\d/.test(part) && familyPrefix ? `${familyPrefix}${part}` : part,
  );
}

interface CandidateMatch {
  readonly rank: number;
  readonly probability: number | null;
}

function collectKeys(raw: string | undefined): { exact: string[]; dateless: string[] } {
  if (!raw) return { exact: [], dateless: [] };
  const bare = stripVendorAndContext(raw);
  if (!bare || GENERIC_AUTO_MODELS.has(bare)) return { exact: [], dateless: [] };
  return {
    exact: [normalizeVersionSeparators(bare)],
    dateless: [normalizeVersionSeparators(stripDateSuffix(bare))],
  };
}

function findClaimedCandidate(
  claimedModel: string,
  results: readonly DubiasAnalysisResult[],
): CandidateMatch | null {
  const idKeys = collectKeys(claimedModel);
  const labelKeys = collectKeys(findModelOption(claimedModel)?.label);
  const idExact = new Set(idKeys.exact);
  const labelExact = new Set(labelKeys.exact);
  const idDateless = new Set(idKeys.dateless);
  const labelDateless = new Set(labelKeys.dateless);
  if (!idExact.size && !labelExact.size) return null;

  const entries = results.map((result, index) => {
    const aliases = [result.model, ...expandDisplayNames(result.display_name)];
    return {
      rank: index + 1,
      probability: result.probability,
      exact: aliases.map(canonicalModelKey),
      dateless: aliases.map(datelessModelKey),
    };
  });

  // Check exact ID before label alias so dated snapshots (e.g. deepseek-v4.1-flash-1017)
  // are never shadowed by a shorter display label (e.g. "DeepSeek V4.1 Flash").
  for (const target of [idExact, labelExact]) {
    if (!target.size) continue;
    for (const entry of entries) {
      if (entry.exact.some((alias) => target.has(alias))) {
        return { rank: entry.rank, probability: entry.probability };
      }
    }
  }
  for (const target of [idDateless, labelDateless]) {
    if (!target.size) continue;
    for (const entry of entries) {
      if (entry.dateless.some((alias) => target.has(alias))) {
        return { rank: entry.rank, probability: entry.probability };
      }
    }
  }
  // Generation-elided fallback ONLY when the bank alias itself carries no numeric generation
  // segment between family and codename (e.g. agy/gemini-4-helium -> gemini-helium).
  for (const target of [idDateless, labelDateless]) {
    if (!target.size) continue;
    const elidedClaimed = new Set([...target].map(elideGenerationSegment));
    for (const entry of entries) {
      if (
        entry.dateless.some(
          (alias) => elideGenerationSegment(alias) === alias && elidedClaimed.has(alias),
        )
      ) {
        return { rank: entry.rank, probability: entry.probability };
      }
    }
  }
  return null;
}

export async function evaluateDubiasClaim(
  claimedModel: string,
  analysis: DubiasAnalysis,
  builtAt: string,
  bankModelCount: number,
  totalChallenges: number,
  strict: boolean,
  rawTexts: readonly string[],
): Promise<DubiasProbeSummary> {
  const replay = analysis.replay ?? null;
  const replayDetected = Boolean(
    replay && (replay.references.length > 0 || replay.pairs.length > 0),
  );
  const anomalous = await findAnomalousSamples(rawTexts);
  const match = findClaimedCandidate(claimedModel, analysis.results);
  const claimedInBank = match !== null;
  const claimedRank = match?.rank ?? null;
  const claimedProbability = match?.probability ?? null;
  const topProb = analysis.probability;

  let claimVerdict: DubiasClaimVerdict;
  if (analysis.decision === "not_model") {
    claimVerdict = "not-model";
  } else if (analysis.decision === "unscorable") {
    claimVerdict = "unscorable";
  } else if (replayDetected) {
    claimVerdict = "replay";
  } else if (!claimedInBank) {
    claimVerdict = "out-of-bank";
  } else if (analysis.decision === "partial") {
    claimVerdict = claimedRank === 1 ? "partial-match" : "partial-mismatch";
  } else if (claimedRank === 1) {
    claimVerdict =
      topProb !== null && topProb >= NORMAL_CONFIDENCE_THRESHOLD
        ? "matched"
        : "matched-low-confidence";
  } else {
    claimVerdict =
      topProb !== null &&
      topProb >= NORMAL_CONFIDENCE_THRESHOLD &&
      claimedProbability !== null &&
      claimedProbability < 0.25
        ? "mismatched"
        : "mismatched-low-confidence";
  }

  return {
    builtAt: clampWireString(builtAt),
    bankModelCount: bankModelCount > 0 ? bankModelCount : analysis.results.length,
    decision: analysis.decision,
    prediction: clampWireString(analysis.prediction),
    predictionName: clampWireString(analysis.prediction_name),
    familyPrediction: clampWireString(analysis.family_prediction),
    familyPredictionName: clampWireString(analysis.family_prediction_name),
    probability: analysis.probability,
    probabilityStatus: analysis.probability_status,
    rankingScore: analysis.ranking_score,
    usedOutputs: analysis.used_outputs,
    totalChallenges,
    strict,
    replayDetected,
    ...(anomalous.length > 0 && { anomalousSamples: anomalous }),
    autocorrelation: analysis.sequence?.autocorrelation ?? null,
    smallStepShare: analysis.sequence?.small_step_share ?? null,
    modelLike: analysis.sequence?.model_like ?? null,
    claimVerdict,
    claimedInBank,
    claimedRank,
    claimedProbability,
    candidates: analysis.results.slice(0, 5).map((item) => ({
      model: clampWireString(item.model),
      displayName: clampWireString(item.display_name),
      family: clampWireString(item.family),
      familyName: clampWireString(item.family_name),
      score: item.score,
      probability: item.probability,
    })),
    diagnostics: analysis.diagnostics.slice(0, 3).map((item) => ({
      index: item.index,
      parsedNumbers: item.parsed_numbers,
      minimumNumbers: item.minimum_numbers,
      accepted: item.accepted,
      rawOutOfRangeCount: item.raw_out_of_range_count,
    })),
  };
}
