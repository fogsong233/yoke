import { z } from "zod";
import {
  count,
  fingerprint,
  label,
  matchingModel,
  reportedTokens,
  type FingerprintAnomaly,
} from "./telemetry";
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
} from "./fingerprint/dubias";
import type {
  FingerprintProbeOutcome,
  FingerprintProbeReport,
  ProbeCheckStatus,
  ProbeDimension,
  ProbeDimensionResult,
} from "./fingerprint/harness-probe";
import {
  createProbeProgress,
  PROBE_BUDGET_MS,
  runProbeSamples,
  type ProbeProgress,
} from "./fingerprint/progress";
import { hasInlineThinkMarkup, inspectRoute } from "./fingerprint/route";

export interface ModelProbeEndpoint {
  protocol: "messages" | "chat-completions" | "responses";
  url: string;
}
const outputLimit = 64;
const dubiasOutputLimit = 8192;
const replyText = "KV8";
const prompt = "Reply with only the three characters KV8.";
const messages = [{ role: "user", content: prompt }];

const content = z.array(
  z.object({
    type: z.string(),
    text: z.string().optional(),
    thinking: z.string().optional(),
    signature: z.string().optional(),
  }),
);
const messagesFrame = z.object({
  type: z.literal("message"),
  model: z.unknown().optional(),
  stop_reason: z.unknown().optional(),
  content,
  usage: z
    .object({
      input_tokens: z.unknown().optional(),
      output_tokens: z.unknown().optional(),
      cache_read_input_tokens: z.unknown().optional(),
      cache_creation_input_tokens: z.unknown().optional(),
    })
    .nullish(),
});
const chatFrame = z.object({
  object: z.literal("chat.completion"),
  model: z.unknown().optional(),
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullish() }),
        finish_reason: z.unknown().optional(),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.unknown().optional(),
      completion_tokens: z.unknown().optional(),
      completion_tokens_details: z.object({ reasoning_tokens: z.unknown().optional() }).nullish(),
    })
    .nullish(),
});
const responsesFrame = z.object({
  object: z.literal("response"),
  model: z.unknown().optional(),
  status: z.unknown().optional(),
  output: z.array(z.object({ type: z.string(), content: content.optional() })),
  usage: z
    .object({
      input_tokens: z.unknown().optional(),
      output_tokens: z.unknown().optional(),
      output_tokens_details: z.object({ reasoning_tokens: z.unknown().optional() }).nullish(),
    })
    .nullish(),
});
const adapters = {
  messages: {
    stops: [
      "end_turn",
      "max_tokens",
      "stop_sequence",
      "tool_use",
      "pause_turn",
      "refusal",
      "model_context_window_exceeded",
    ],
    body: { messages, max_tokens: outputLimit },
    headers: (key?: string): Record<string, string> => ({
      "anthropic-version": "2023-06-01",
      ...(key && { "x-api-key": key }),
    }),
    read(raw: unknown) {
      const frame = messagesFrame.parse(raw);
      const reasoning = frame.content.some((block) => block.type === "thinking" && block.signature)
        ? "signature-present"
        : frame.content.some((block) => block.type === "thinking")
          ? "reasoning-present"
          : null;
      return {
        model: frame.model,
        stop: frame.stop_reason,
        reasoning,
        input: frame.usage?.input_tokens,
        output: frame.usage?.output_tokens,
        cacheRead: frame.usage?.cache_read_input_tokens,
        cacheWrite: frame.usage?.cache_creation_input_tokens,
        text: frame.content
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join(""),
      } as const;
    },
  },
  "chat-completions": {
    stops: ["stop", "length", "tool_calls", "content_filter", "function_call"],
    body: { messages, max_completion_tokens: outputLimit, stream: false },
    headers: bearer,
    read(raw: unknown) {
      const frame = chatFrame.parse(raw);
      return {
        model: frame.model,
        stop: frame.choices[0].finish_reason,
        reasoning: count(frame.usage?.completion_tokens_details?.reasoning_tokens)
          ? "reasoning-present"
          : null,
        input: frame.usage?.prompt_tokens,
        output: frame.usage?.completion_tokens,
        cacheRead: null,
        cacheWrite: null,
        text: frame.choices[0].message.content,
      } as const;
    },
  },
  responses: {
    stops: ["completed", "incomplete", "failed", "cancelled"],
    body: { input: prompt, max_output_tokens: outputLimit, store: false, stream: false },
    headers: bearer,
    read(raw: unknown) {
      const frame = responsesFrame.parse(raw);
      return {
        model: frame.model,
        stop: frame.status,
        reasoning: frame.output.some((item) => item.type === "reasoning")
          ? "reasoning-present"
          : null,
        input: frame.usage?.input_tokens,
        output: frame.usage?.output_tokens,
        cacheRead: null,
        cacheWrite: null,
        text: frame.output
          .flatMap((item) => item.content ?? [])
          .filter((block) => block.type === "output_text")
          .map((block) => block.text)
          .join(""),
      } as const;
    },
  },
};

function bearer(key?: string): Record<string, string> {
  return key ? { authorization: "Bearer " + key } : {};
}

async function readBounded(response: Response, limit = 64 * 1024): Promise<unknown> {
  if (!response.body) throw Error("Missing response body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return JSON.parse(text + decoder.decode()) as unknown;
      const chunk: unknown = next.value;
      if (!(chunk instanceof Uint8Array)) throw Error("Invalid probe response chunk");
      bytes += chunk.byteLength;
      if (bytes > limit) throw Error("Probe response exceeds its limit");
      text += decoder.decode(chunk, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function dimension(dimension: ProbeDimension, value: boolean | null): ProbeDimensionResult {
  const status: ProbeCheckStatus = value === null ? "unavailable" : value ? "match" : "mismatch";
  return { dimension, status };
}

function validateEndpointUrl(raw: string): URL | null {
  const url = new URL(raw);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  )
    return null;
  return url;
}

function extractThinkingBlocks(
  raw: unknown,
): Array<{ type: string; thinking?: string; signature?: string }> {
  const parsed = messagesFrame.safeParse(raw);
  if (!parsed.success) return [];
  return parsed.data.content
    .filter(
      (block) =>
        block.type === "thinking" &&
        typeof block.signature === "string" &&
        block.signature.length > 0,
    )
    .map((block) => ({
      type: "thinking",
      thinking: block.thinking ?? block.text ?? "",
      signature: block.signature,
    }));
}

function requestBodyFor(
  protocol: ModelProbeEndpoint["protocol"],
  model: string,
  text: string,
  maxTokens: number,
): Record<string, unknown> {
  if (protocol === "messages") {
    return {
      model,
      messages: [{ role: "user", content: text }],
      max_tokens: maxTokens,
    };
  }
  if (protocol === "chat-completions") {
    return {
      model,
      messages: [{ role: "user", content: text }],
      max_completion_tokens: maxTokens,
      stream: false,
    };
  }
  return {
    model,
    input: text,
    max_output_tokens: maxTokens,
    store: false,
    stream: false,
  };
}

export async function probeModel(
  endpoint: ModelProbeEndpoint,
  model: string,
  key: string | undefined,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  onProgress?: (progress: ProbeProgress) => void,
): Promise<FingerprintProbeOutcome> {
  const deadline = AbortSignal.timeout(10_000);
  const scope = AbortSignal.any([signal, deadline]);
  const progress = createProbeProgress(1, signal, onProgress);
  try {
    scope.throwIfAborted();
    const url = validateEndpointUrl(endpoint.url);
    if (!url) return { status: "unsupported" } as const;
    const adapter = adapters[endpoint.protocol];
    progress.queue([{ expected_count: 0 }]);
    const update = progress.sample(0);
    update("starting");
    const response = await fetcher(url, {
      method: "POST",
      body: JSON.stringify({ model, ...adapter.body }),
      headers: { "content-type": "application/json", ...adapter.headers(key) },
      redirect: "error",
      signal: scope,
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      const detail = `Endpoint returned HTTP ${response.status}`;
      update("failed", undefined, detail);
      return { status: response.status === 429 ? "rate-limited" : "failed", detail } as const;
    }
    const value = adapter.read(await readBounded(response));
    scope.throwIfAborted();
    const usage = reportedTokens({
      inputTokens: value.input,
      outputTokens: value.output,
      cacheReadTokens: value.cacheRead,
      cacheCreationTokens: value.cacheWrite,
    });
    const safeLabel = (raw: unknown) => {
      const parsed = label(raw);
      return key && parsed?.includes(key) ? null : parsed;
    };
    const observed = safeLabel(value.model);
    const stop = safeLabel(value.stop);
    const inlineThink = !value.reasoning && hasInlineThinkMarkup(value.text ?? "");
    const anomalies: FingerprintAnomaly[] = [];
    if (inlineThink) anomalies.push("inline-think-markup");
    if (value.reasoning === "reasoning-present" && endpoint.protocol === "messages") {
      anomalies.push("missing-thinking-signature");
    }
    const route = inspectRoute({
      env: { PROBE_BASE_URL: endpoint.url },
      baseUrlVars: ["PROBE_BASE_URL"],
    });
    const evidence = fingerprint(
      endpoint.protocol,
      model,
      [observed],
      [usage],
      stop,
      value.reasoning,
      { route, anomalies },
    );
    const checks = [
      dimension("model-id", observed === null ? null : matchingModel(model, observed)),
      dimension(
        "usage-shape",
        usage.inputTokens === null || usage.outputTokens === null ? null : true,
      ),
      dimension("stop", stop === null ? null : adapter.stops.includes(stop)),
      dimension(
        "reasoning",
        value.reasoning ? !anomalies.includes("missing-thinking-signature") : null,
      ),
      dimension(
        "output-bound",
        usage.outputTokens === null ? null : usage.outputTokens <= outputLimit,
      ),
      dimension("exact-reply", value.text?.trim() ? value.text.trim() === replyText : null),
      dimension("think-markup", value.text?.trim() ? !inlineThink : null),
    ];
    const contradicted = checks.some(
      (check) =>
        check.status === "mismatch" &&
        (check.dimension === "model-id" ||
          check.dimension === "stop" ||
          check.dimension === "output-bound" ||
          check.dimension === "think-markup" ||
          check.dimension === "reasoning"),
    );
    if (contradicted) evidence.status = "mismatch";
    update("completed");
    progress.emit("analyzing");
    return {
      status: "completed",
      report: {
        mode: "endpoint",
        endpoint: url.origin,
        model,
        route,
        evidence,
        dimensions: checks,
        confidence:
          evidence.status === "consistent" &&
          checks.every((check) => check.status !== "mismatch") &&
          checks.filter((check) => check.status === "match").length >= 4
            ? "moderate"
            : "low",
      } satisfies FingerprintProbeReport,
    } as const;
  } catch {
    return {
      status: signal.aborted ? "cancelled" : deadline.aborted ? "timeout" : "failed",
      ...(!signal.aborted && { detail: "Endpoint structure check" }),
    } as const;
  } finally {
    progress.dispose();
  }
}

export interface EndpointFingerprintOptions {
  readonly store?: DubiasDetectorStore;
  readonly detector?: DubiasDetector;
  readonly count?: number;
  readonly strict?: boolean;
  readonly timeoutMs?: number;
  readonly parallel?: number;
  readonly onProgress?: (progress: ProbeProgress) => void;
  readonly checkSignatureTamper?: boolean;
  readonly challenges?: readonly DubiasChallenge[];
}

/**
 * Active Dubias random-integer fingerprinting over a direct HTTP API endpoint, matching Dubias's
 * challenge generation, `max_tokens: 8192`, no custom system prompt or temperature override, and
 * `detector.analyze`. On Anthropic `messages` responses containing signed thinking blocks,
 * optionally verifies that the endpoint rejects a tampered signature with 400/422.
 */
export async function probeEndpointFingerprint(
  endpoint: ModelProbeEndpoint,
  model: string,
  key: string | undefined,
  options: EndpointFingerprintOptions,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<FingerprintProbeOutcome> {
  const rawTimeout = Number.isFinite(options.timeoutMs) ? options.timeoutMs! : PROBE_BUDGET_MS;
  const timeoutMs = Math.max(5_000, rawTimeout);
  const deadline = AbortSignal.timeout(timeoutMs);
  const scope = AbortSignal.any([signal, deadline]);
  const rawCount = Number.isFinite(options.count) ? Math.trunc(options.count!) : 3;
  const count = Math.max(1, Math.min(3, rawCount));
  const strict = Boolean(options.strict);
  const progress = createProbeProgress(count, signal, options.onProgress);
  let stage = "Loading fingerprint bank";

  try {
    progress.emit("loading-bank");
    scope.throwIfAborted();
    const url = validateEndpointUrl(endpoint.url);
    if (!url) return { status: "unsupported" };
    const adapter = adapters[endpoint.protocol];

    let detector: DubiasDetector;
    let bankModelCount: number;
    if (options.detector) {
      detector = options.detector;
      bankModelCount = options.detector.modelCount ?? 0;
    } else {
      const store =
        options.store ?? new DubiasDetectorStore({ cachePath: defaultDubiasCachePath() });
      const loaded = await store.getDetector(scope);
      detector = loaded.detector;
      bankModelCount = loaded.modelCount;
    }

    const challenges = options.challenges
      ? options.challenges.slice(0, count)
      : await generateDubiasChallenges(count);
    if (!challenges.length) return { status: "failed", detail: "No challenges available" };

    const route = inspectRoute({
      env: { PROBE_BASE_URL: endpoint.url },
      baseUrlVars: ["PROBE_BASE_URL"],
    });
    const safeLabel = (raw: unknown) => {
      const parsed = label(raw);
      return key && parsed?.includes(key) ? null : parsed;
    };

    const outputs: DubiasOutput[] = [];
    const rawTexts: string[] = [];
    const observedModels = new Set<string>();
    const usageSamples: ReturnType<typeof reportedTokens>[] = [];
    let stop: string | null = null;
    let stopInvalid = false;
    let reasoning: "signature-present" | "reasoning-present" | null = null;
    let sawUnsignedThinking = false;
    let sawInlineThink = false;
    let sawText = false;
    let signedThinking: Array<{ type: string; thinking?: string; signature?: string }> | null =
      null;

    stage = "Running endpoint challenges";
    progress.queue(challenges);
    const rounds = await runProbeSamples(
      challenges.length,
      options.parallel,
      scope,
      async (index, sample) => {
        const challenge = challenges[index];
        const update = progress.sample(index);
        update("starting");
        try {
          const body = requestBodyFor(
            endpoint.protocol,
            model,
            challenge.prompt,
            dubiasOutputLimit,
          );
          const response = await fetcher(url, {
            method: "POST",
            body: JSON.stringify(body),
            headers: { "content-type": "application/json", ...adapter.headers(key) },
            redirect: "error",
            signal: sample,
          });
          if (!response.ok) {
            void response.body?.cancel().catch(() => {});
            const detail = `Endpoint returned HTTP ${response.status}`;
            update("failed", undefined, detail);
            return { status: response.status === 429 ? "rate-limited" : "failed", detail } as const;
          }
          const raw = await readBounded(response, 256 * 1024);
          const value = adapter.read(raw);
          const reply = value.text ?? "";
          const prepared = await prepareDubiasReply(reply, challenge.expected_count, strict);
          const parsed = options.onProgress ? (await parseDubiasNumbers(reply)).length : undefined;
          sample.throwIfAborted();
          update("completed", parsed);
          return { status: "completed", raw, value, reply, prepared } as const;
        } catch {
          const status = signal.aborted ? "cancelled" : sample.aborted ? "timeout" : "failed";
          const detail = sample.aborted
            ? "Endpoint challenge deadline reached"
            : "Endpoint request or response failed";
          update(status, undefined, detail);
          return { status, detail } as const;
        }
      },
    );

    if (signal.aborted) return { status: "cancelled" };
    if (!rounds.some((round) => round?.status === "completed")) {
      const failure =
        rounds.find((round) => round?.status === "timeout") ??
        rounds.find((round) => round !== undefined);
      return failure && failure.status !== "completed"
        ? { status: failure.status, detail: failure.detail }
        : { status: deadline.aborted ? "timeout" : "failed", detail: stage };
    }
    if (deadline.aborted) progress.expireQueued();
    stage = "Analyzing fingerprint samples";
    progress.emit("analyzing");
    for (const [index, challenge] of challenges.entries()) {
      const round = rounds[index];
      if (!round || round.status !== "completed") {
        rawTexts.push("");
        outputs.push({ text: "", expected_count: challenge.expected_count });
        continue;
      }
      const { raw, value, reply, prepared } = round;
      if (endpoint.protocol === "messages" && !signedThinking) {
        const blocks = extractThinkingBlocks(raw);
        if (blocks.length) signedThinking = blocks;
      }
      const observed = safeLabel(value.model);
      if (observed) observedModels.add(observed);
      const stopVal = safeLabel(value.stop);
      if (stopVal) {
        stop = stopVal;
        if (!adapter.stops.includes(stopVal)) stopInvalid = true;
      }
      if (value.reasoning === "signature-present") reasoning = "signature-present";
      else if (value.reasoning === "reasoning-present") {
        sawUnsignedThinking = true;
        if (reasoning === null) reasoning = "reasoning-present";
      }
      usageSamples.push(
        reportedTokens({
          inputTokens: value.input,
          outputTokens: value.output,
          cacheReadTokens: value.cacheRead,
          cacheCreationTokens: value.cacheWrite,
        }),
      );
      if (reply.trim()) sawText = true;
      if (!value.reasoning && hasInlineThinkMarkup(reply)) sawInlineThink = true;
      rawTexts.push(reply);
      outputs.push({
        text: prepared,
        expected_count: challenge.expected_count,
      });
    }

    // Optional thinking-signature tamper test for Anthropic Messages endpoints.
    let signatureValidated: boolean | null = null;
    if (
      !scope.aborted &&
      rounds.every((round) => round?.status === "completed") &&
      options.checkSignatureTamper !== false &&
      endpoint.protocol === "messages" &&
      signedThinking?.length
    ) {
      scope.throwIfAborted();
      const tamperSignature = (sig: string) => {
        if (!sig.length) return "AAAA";
        const first = sig[0];
        const flipped = first === "A" ? "B" : "A";
        return `${flipped}${sig.slice(1)}`;
      };
      const tampered = signedThinking.map((block) => ({
        ...block,
        signature: tamperSignature(block.signature ?? ""),
      }));
      const tamperResp = await fetcher(url, {
        method: "POST",
        body: JSON.stringify({
          model,
          messages: [
            { role: "user", content: "hi" },
            { role: "assistant", content: [...tampered, { type: "text", text: "ok" }] },
            { role: "user", content: "Reply ok." },
          ],
          max_tokens: 16,
        }),
        headers: { "content-type": "application/json", ...adapter.headers(key) },
        redirect: "error",
        signal: scope,
      }).catch(() => null);
      if (tamperResp?.status === 429) {
        void tamperResp?.body?.cancel().catch(() => {});
        return { status: "rate-limited" };
      }
      if (tamperResp?.status === 400 || tamperResp?.status === 422) {
        const body = await readBounded(tamperResp, 16 * 1024).catch(() => null);
        const errorText = JSON.stringify(body ?? "");
        // Only treat 400/422 as validated when the server reports a signature/thinking rejection.
        signatureValidated = /signature/i.test(errorText) ? true : null;
      } else if (tamperResp && tamperResp.status >= 200 && tamperResp.status < 300) {
        const body = await readBounded(tamperResp, 16 * 1024).catch(() => null);
        // Ignore HTTP 200 error wrappers that did not produce a valid Anthropic message frame.
        signatureValidated = messagesFrame.safeParse(body).success ? false : null;
      } else {
        void tamperResp?.body?.cancel().catch(() => {});
      }
    }

    const analysis = detector.analyze(outputs, { strict });
    const dubias = await evaluateDubiasClaim(
      model,
      analysis,
      detector.builtAt,
      bankModelCount,
      challenges.length,
      strict,
      rawTexts,
    );

    if (signal.aborted) return { status: "cancelled" };
    const anomalies: FingerprintAnomaly[] = [];
    if (sawInlineThink) anomalies.push("inline-think-markup");
    if (sawUnsignedThinking && endpoint.protocol === "messages") {
      anomalies.push("missing-thinking-signature");
    }
    const evidence = fingerprint(
      endpoint.protocol,
      model,
      observedModels,
      usageSamples,
      stop,
      reasoning,
      { route, anomalies },
    );
    const stopOk = stop === null ? null : !stopInvalid;
    const hardContradiction =
      Boolean(evidence.anomalies?.length) || signatureValidated === false || stopOk === false;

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
      dimension(
        "model-id",
        evidence.observedModels.length === 0
          ? null
          : !evidence.anomalies?.includes("model-id-mismatch"),
      ),
      dimension(
        "usage-shape",
        evidence.usageFields.includes("inputTokens") &&
          evidence.usageFields.includes("outputTokens")
          ? true
          : null,
      ),
      dimension("stop", stopOk),
      dimension(
        "reasoning",
        reasoning === null ? null : !evidence.anomalies?.includes("missing-thinking-signature"),
      ),
      dimension(
        "think-markup",
        sawText ? !evidence.anomalies?.includes("inline-think-markup") : null,
      ),
      dimension("signature-validation", signatureValidated),
      dimension(
        "sequence-yield",
        dubias.usedOutputs === dubias.totalChallenges
          ? true
          : dubias.usedOutputs === 0
            ? false
            : null,
      ),
      dimension("dubias-sequence", dubias.modelLike),
      dimension("dubias-replay", dubias.usedOutputs === 0 ? null : !dubias.replayDetected),
      dimension(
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
        mode: "endpoint",
        endpoint: url.origin,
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
