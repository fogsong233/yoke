import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agyModelId,
  codexModelId,
  cursorModel,
  findModelOption,
  type ModelOption,
} from "../models";
import type { ProxySetting } from "../proxy";
import type { Driver, DriverLaunchOptions, Session } from "../session";
import {
  fingerprint,
  label,
  type FingerprintAnomaly,
  type FingerprintEvidence,
  type FingerprintRoute,
  type TokenField,
  type TurnTelemetry,
} from "../telemetry";
import type { AvionicsEvent, DriverId, TurnErrorCode } from "../types";
import {
  DubiasDetectorStore,
  defaultDubiasCachePath,
  evaluateDubiasClaim,
  generateDubiasChallenges,
  parseDubiasNumbers,
  prepareDubiasReply,
  type DubiasChallenge,
  type DubiasDetector,
  type DubiasOutput,
  type DubiasProbeSummary,
} from "./dubias";
import {
  createProbeProgress,
  PROBE_BUDGET_MS,
  PROGRESS_INTERVAL_MS,
  runProbeSamples,
  type ProbeProgress,
  type ProbeSampleState,
} from "./progress";
import { defaultBaseUrlVars, hasInlineThinkMarkup, inspectRoute } from "./route";

export type ProbeDimension =
  | "model-id"
  | "usage-shape"
  | "stop"
  | "reasoning"
  | "output-bound"
  | "exact-reply"
  | "route-origin"
  | "think-markup"
  | "signature-validation"
  | "sequence-yield"
  | "dubias-ranking"
  | "dubias-sequence"
  | "dubias-replay";

export type ProbeCheckStatus = "match" | "mismatch" | "unavailable";

export interface ProbeDimensionResult {
  readonly dimension: ProbeDimension;
  readonly status: ProbeCheckStatus;
}

export interface FingerprintProbeReport {
  readonly mode: "harness" | "endpoint";
  readonly endpoint: string;
  readonly model: string;
  readonly route?: FingerprintRoute;
  readonly evidence: FingerprintEvidence;
  readonly dimensions: readonly ProbeDimensionResult[];
  readonly dubias?: DubiasProbeSummary;
  readonly confidence: "low" | "moderate" | "high";
}

export type FingerprintProbeOutcome =
  | { readonly status: "completed"; readonly report: FingerprintProbeReport }
  | {
      readonly status:
        | "unsupported"
        | "cancelled"
        | "timeout"
        | "busy"
        | "rate-limited"
        | "offline"
        | "failed"
        | "forbidden"
        | "model-changed";
      readonly detail?: string;
    };

export interface HarnessProbeOptions {
  readonly driver: Driver;
  readonly driverId: DriverId;
  readonly model: string;
  readonly sessionModel?: string | null;
  readonly effort?: string;
  readonly models?: readonly ModelOption[];
  readonly onProgress?: (progress: ProbeProgress) => void;
  readonly fast?: boolean;
  readonly env?: Readonly<Record<string, string>>;
  readonly proxy?: ProxySetting;
  readonly launch?: DriverLaunchOptions;
  readonly store?: DubiasDetectorStore;
  readonly detector?: DubiasDetector;
  readonly count?: number;
  readonly strict?: boolean;
  readonly parallel?: number;
  readonly challenges?: readonly DubiasChallenge[];
  readonly timeoutMs?: number;
  readonly signal: AbortSignal;
}

function dim(dimension: ProbeDimension, value: boolean | null): ProbeDimensionResult {
  return { dimension, status: value === null ? "unavailable" : value ? "match" : "mismatch" };
}

function protocolForDriver(driver: DriverId): FingerprintEvidence["protocol"] {
  switch (driver) {
    case "claude":
    case "qoder":
      return "agent-sdk";
    case "codex":
      return "app-server";
    case "cursor":
      return "cursor-sdk";
    default:
      return "acp";
  }
}

function mergePassive(
  collected: readonly TurnTelemetry[],
  driverId: DriverId,
  model: string,
  route: FingerprintRoute,
  extraAnomalies: readonly FingerprintAnomaly[],
  sessionModel?: string | null,
): FingerprintEvidence {
  const protocol = collected.at(-1)?.fingerprint.protocol ?? protocolForDriver(driverId);
  const observed = new Set<string>();
  const usageFields = new Set<TokenField>();
  const anomalies = new Set<FingerprintAnomaly>(extraAnomalies);
  let reasoning: FingerprintEvidence["reasoning"] = null;
  let stopReason: string | null = null;
  let resolvedRoute = route;
  for (const item of collected) {
    const ev = item.fingerprint;
    for (const m of ev.observedModels) observed.add(m);
    for (const f of ev.usageFields) usageFields.add(f);
    for (const a of ev.anomalies ?? []) anomalies.add(a);
    if (ev.reasoning === "signature-present") reasoning = "signature-present";
    else if (ev.reasoning === "reasoning-present" && reasoning === null)
      reasoning = "reasoning-present";
    if (ev.stopReason) stopReason = ev.stopReason;
    if (ev.route) resolvedRoute = ev.route;
  }
  const usage = [
    {
      inputTokens: usageFields.has("inputTokens") ? 0 : null,
      outputTokens: usageFields.has("outputTokens") ? 0 : null,
      cacheReadTokens: usageFields.has("cacheReadTokens") ? 0 : null,
      cacheCreationTokens: usageFields.has("cacheCreationTokens") ? 0 : null,
      reasoningTokens: usageFields.has("reasoningTokens") ? 0 : null,
    },
  ];
  const effectiveModel = optionsSessionModel(sessionModel, model);
  const expected =
    driverId === "qoder"
      ? effectiveModel === "qoder/auto" || effectiveModel === "auto"
        ? null
        : effectiveModel.startsWith("qoder/")
          ? effectiveModel.slice("qoder/".length)
          : effectiveModel
      : driverId === "agy"
        ? agyModelId(effectiveModel)
        : driverId === "cursor"
          ? cursorModel(effectiveModel, undefined, undefined).id
          : driverId === "codex"
            ? codexModelId(effectiveModel)
            : driverId === "claude"
              ? effectiveModel.split("[", 1)[0]
              : sessionModel === null
                ? null
                : (sessionModel ?? model);
  return fingerprint(protocol, label(expected), observed, usage, stopReason, reasoning, {
    route: resolvedRoute,
    anomalies: [...anomalies],
  });
}

function optionsSessionModel(sessionModel: string | null | undefined, fallback: string): string {
  return typeof sessionModel === "string" && sessionModel.length > 0 ? sessionModel : fallback;
}

function waitForTurn(
  session: Session,
  text: string,
  signal: AbortSignal,
): Promise<{ content: string; error?: string; errorCode?: TurnErrorCode; interrupted: boolean }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("Probe aborted"));
      return;
    }
    const handle = session.send({ text });
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      void session.abort("user").catch(() => {});
      reject(new Error("Probe aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    void handle.result
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

interface ChallengeRunResult {
  readonly completed: boolean;
  readonly rawText: string;
  readonly preparedText: string;
  readonly sawInlineThink: boolean;
  readonly sawNativeReasoning: boolean;
  readonly sawText: boolean;
  readonly telemetry: readonly TurnTelemetry[];
  readonly errorCode?: TurnErrorCode;
  readonly interrupted: boolean;
  readonly detail?: string;
}

async function runIsolatedChallenge(
  challenge: DubiasChallenge,
  options: HarnessProbeOptions,
  strict: boolean,
  scope: AbortSignal,
  update: (state: ProbeSampleState, parsedNumbers?: number, detail?: string) => void,
): Promise<ChallengeRunResult> {
  const { driver, driverId, model, fast, env, proxy, launch } = options;
  let cwd: string | undefined;
  let session: Session | undefined;
  const telemetry: TurnTelemetry[] = [];
  let sawNativeReasoning = false;
  try {
    scope.throwIfAborted();
    update("starting");
    cwd = await mkdtemp(join(tmpdir(), "avionics-probe-"));
    scope.throwIfAborted();
    const openModel = options.sessionModel === null ? undefined : (options.sessionModel ?? model);
    const levels =
      findModelOption(model, options.models)?.effortLevels ?? driver.capabilities.effort;
    const effort = options.effort ?? (openModel === undefined ? undefined : levels[0]);
    session = driver.open(
      {
        driver: driverId,
        cwd,
        ...(openModel !== undefined && { model: openModel }),
        ...(effort !== undefined && { effort }),
        fast,
        env,
        mcpServers: {},
        probeMode: true,
      },
      {
        ...launch,
        proxy: proxy ?? launch?.proxy,
        turnIdleTimeoutMs: 90_000,
      },
    );
    let streaming = false;
    let output = "";
    let lastParsedAt = -Infinity;
    let listening = true;
    let parseTimer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = session.on((event: AvionicsEvent) => {
      if (scope.aborted) return;
      if (event.kind === "turn_telemetry") {
        telemetry.push(event.telemetry);
        if (event.telemetry.fingerprint.reasoning !== null) sawNativeReasoning = true;
      } else if (
        event.kind === "thinking" ||
        event.kind === "thinking_delta" ||
        event.kind === "thinking_tokens"
      ) {
        if (event.kind === "thinking_tokens" ? event.tokens > 0 : event.content)
          sawNativeReasoning = true;
        if (!streaming) update("thinking");
      } else if (event.kind === "text_delta" || (event.kind === "text" && !event.streamed)) {
        if (!streaming) {
          streaming = true;
          update("streaming");
        }
        if (!options.onProgress) return;
        output += event.content.slice(0, Math.max(0, 65_536 - output.length));
        const remaining = PROGRESS_INTERVAL_MS - (performance.now() - lastParsedAt);
        parseTimer ??= setTimeout(
          () => {
            parseTimer = undefined;
            lastParsedAt = performance.now();
            void parseDubiasNumbers(output)
              .then((numbers) => {
                if (listening && !scope.aborted) update("streaming", numbers.length);
              })
              .catch(() => {});
          },
          Math.max(0, Math.ceil(remaining)),
        );
      }
    });
    try {
      const result = await waitForTurn(session, challenge.prompt, scope);
      scope.throwIfAborted();
      if (result.interrupted || result.error) {
        const state =
          result.errorCode === "timeout" ? "timeout" : result.interrupted ? "cancelled" : "failed";
        const detail =
          result.errorCode === "timeout"
            ? "Harness turn idle timeout"
            : "Harness turn ended before a reply";
        listening = false;
        update(state, undefined, detail);
        return {
          completed: false,
          rawText: "",
          preparedText: "",
          sawInlineThink: false,
          sawNativeReasoning,
          sawText: false,
          telemetry,
          interrupted: result.interrupted,
          errorCode: result.errorCode,
          detail,
        };
      }
      const rawText = result.content;
      const sawText = rawText.trim().length > 0;
      const sawInlineThink = !sawNativeReasoning && hasInlineThinkMarkup(rawText);
      const preparedText = await prepareDubiasReply(rawText, challenge.expected_count, strict);
      const parsed = options.onProgress ? (await parseDubiasNumbers(rawText)).length : undefined;
      scope.throwIfAborted();
      listening = false;
      update("completed", parsed);
      return {
        completed: true,
        rawText,
        preparedText,
        sawInlineThink,
        sawNativeReasoning,
        sawText,
        telemetry,
        interrupted: false,
      };
    } finally {
      listening = false;
      clearTimeout(parseTimer);
      unsubscribe();
    }
  } finally {
    if (session) await session.close().catch(() => {});
    if (cwd) {
      await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(
        () => {},
      );
    }
  }
}

export async function probeHarnessModel(
  options: HarnessProbeOptions,
): Promise<FingerprintProbeOutcome> {
  const { driverId, model, env, proxy, launch, signal } = options;
  const rawCount = Number.isFinite(options.count) ? Math.trunc(options.count!) : 3;
  const count = Math.max(1, Math.min(3, rawCount));
  const strict = Boolean(options.strict);
  const rawTimeout = Number.isFinite(options.timeoutMs) ? options.timeoutMs! : PROBE_BUDGET_MS;
  const timeoutMs = Math.max(5_000, rawTimeout);

  if (signal.aborted) return { status: "cancelled" };
  const deadline = AbortSignal.timeout(timeoutMs);
  const scope = AbortSignal.any([signal, deadline]);
  const initialRoute = inspectRoute({
    env: { ...process.env, ...launch?.runtimeEnv, ...env },
    proxy: proxy ?? launch?.proxy,
    baseUrlVars: defaultBaseUrlVars(driverId),
  });

  const progress = createProbeProgress(count, signal, options.onProgress);
  let stage = "Loading fingerprint bank";
  try {
    progress.emit("loading-bank");
    scope.throwIfAborted();
    let detector: DubiasDetector;
    let bankModelCount: number;
    if (options.detector) {
      detector = options.detector;
      bankModelCount = options.detector.modelCount ?? 0;
    } else {
      const store =
        options.store ?? new DubiasDetectorStore({ cachePath: defaultDubiasCachePath() });
      const loaded = await store.getDetector(scope, proxy ?? launch?.proxy);
      detector = loaded.detector;
      bankModelCount = loaded.modelCount;
    }

    const challenges = options.challenges
      ? options.challenges.slice(0, count)
      : await generateDubiasChallenges(count);
    if (!challenges.length) return { status: "failed", detail: "No challenges available" };
    stage = "Running harness challenges";
    progress.queue(challenges);
    const results = await runProbeSamples(
      challenges.length,
      options.parallel,
      scope,
      async (index, sample) => {
        const update = progress.sample(index);
        try {
          return await runIsolatedChallenge(challenges[index], options, strict, sample, update);
        } catch {
          const state = signal.aborted ? "cancelled" : sample.aborted ? "timeout" : "failed";
          const detail = sample.aborted
            ? "Harness challenge deadline reached"
            : "Harness startup or turn failed";
          update(state, undefined, detail);
          return {
            completed: false,
            rawText: "",
            preparedText: "",
            sawInlineThink: false,
            sawNativeReasoning: false,
            sawText: false,
            telemetry: [],
            interrupted: state === "cancelled",
            errorCode: state === "timeout" ? "timeout" : undefined,
            detail,
          } satisfies ChallengeRunResult;
        }
      },
    );

    if (signal.aborted) return { status: "cancelled" };
    const settled = results.filter((item) => item !== undefined);
    if (!settled.some((item) => item.completed)) {
      const timedOut = settled.find((item) => item.errorCode === "timeout");
      if (timedOut || deadline.aborted)
        return { status: "timeout", detail: timedOut?.detail ?? stage };
      if (settled.some((item) => item.interrupted)) return { status: "cancelled" };
      return { status: "failed", detail: settled[0]?.detail ?? stage };
    }
    if (deadline.aborted) progress.expireQueued();
    stage = "Analyzing fingerprint samples";
    progress.emit("analyzing");

    const telemetry = settled.flatMap((item) => item.telemetry);
    const sawInlineThink = settled.some((item) => item.sawInlineThink);
    const sawNativeReasoning = settled.some((item) => item.sawNativeReasoning);
    const sawText = settled.some((item) => item.sawText);

    const outputs: DubiasOutput[] = challenges.map((challenge, index) => ({
      text: results[index]?.completed ? results[index].preparedText : "",
      expected_count: challenge.expected_count,
    }));
    const rawTexts = challenges.map((_, index) =>
      results[index]?.completed ? results[index].rawText : "",
    );
    const analysis = detector.analyze(outputs, { strict });
    const claimModel = optionsSessionModel(options.sessionModel, model);
    const dubias = await evaluateDubiasClaim(
      claimModel,
      analysis,
      detector.builtAt,
      bankModelCount,
      challenges.length,
      strict,
      rawTexts,
    );

    if (signal.aborted) return { status: "cancelled" };
    const extraAnomalies: FingerprintAnomaly[] = [];
    if (sawInlineThink && !sawNativeReasoning) extraAnomalies.push("inline-think-markup");
    const evidence = mergePassive(
      telemetry,
      driverId,
      model,
      initialRoute,
      extraAnomalies,
      options.sessionModel,
    );
    const route = evidence.route ?? initialRoute;
    const hardAnomalies = new Set(evidence.anomalies ?? []);
    const hardContradiction =
      hardAnomalies.has("model-id-mismatch") ||
      hardAnomalies.has("inline-think-markup") ||
      hardAnomalies.has("missing-thinking-signature");

    if (
      hardContradiction ||
      dubias.claimVerdict === "mismatched" ||
      dubias.claimVerdict === "not-model"
    ) {
      evidence.status = "mismatch";
    } else if (
      dubias.claimVerdict === "matched" ||
      dubias.claimVerdict === "matched-low-confidence"
    ) {
      evidence.status = "consistent";
    } else {
      evidence.status = "inconclusive";
    }

    const dimensions: ProbeDimensionResult[] = [
      dim(
        "model-id",
        evidence.observedModels.length === 0 ? null : !hardAnomalies.has("model-id-mismatch"),
      ),
      dim(
        "usage-shape",
        evidence.usageFields.length === 0
          ? null
          : evidence.usageFields.includes("inputTokens") &&
              evidence.usageFields.includes("outputTokens"),
      ),
      dim("stop", evidence.stopReason === null ? null : true),
      dim(
        "reasoning",
        evidence.reasoning === null ? null : !hardAnomalies.has("missing-thinking-signature"),
      ),
      dim("route-origin", route.kind === "default" ? true : null),
      dim("think-markup", sawText ? !hardAnomalies.has("inline-think-markup") : null),
      dim(
        "sequence-yield",
        dubias.usedOutputs === dubias.totalChallenges
          ? true
          : dubias.usedOutputs === 0
            ? false
            : null,
      ),
      dim("dubias-sequence", dubias.modelLike),
      dim("dubias-replay", dubias.usedOutputs === 0 ? null : !dubias.replayDetected),
      dim(
        "dubias-ranking",
        dubias.claimVerdict === "matched" || dubias.claimVerdict === "matched-low-confidence"
          ? true
          : dubias.claimVerdict === "mismatched"
            ? false
            : null,
      ),
    ];

    const confidence: FingerprintProbeReport["confidence"] =
      hardContradiction ||
      dubias.claimVerdict === "matched" ||
      dubias.claimVerdict === "mismatched" ||
      dubias.claimVerdict === "not-model"
        ? "high"
        : dubias.claimVerdict === "matched-low-confidence" ||
            dubias.claimVerdict === "mismatched-low-confidence"
          ? "moderate"
          : "low";

    return {
      status: "completed",
      report: {
        mode: "harness",
        endpoint: route.endpointOrigin ?? `harness:${driverId}`,
        model,
        route,
        evidence,
        dimensions,
        dubias,
        confidence,
      },
    };
  } catch {
    return {
      status: signal.aborted ? "cancelled" : deadline.aborted ? "timeout" : "failed",
      ...(!signal.aborted && { detail: stage }),
    };
  } finally {
    progress.dispose();
  }
}
