import { z } from "zod";
import { count, fingerprint, label, matchingModel, reportedTokens } from "./telemetry";

export interface ModelProbeEndpoint {
  protocol: "messages" | "chat-completions" | "responses";
  url: string;
}
type Dimension = "model-id" | "usage-shape" | "stop" | "reasoning" | "output-bound" | "exact-reply";
type Check = "match" | "mismatch" | "unavailable";
const outputLimit = 64;
const replyText = "KV8";
const prompt = "Reply with only the three characters KV8.";
const messages = [{ role: "user", content: prompt }];

const content = z.array(
  z.object({
    type: z.string(),
    text: z.string().optional(),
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

async function readBounded(response: Response): Promise<unknown> {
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
      if (bytes > 64 * 1024) throw Error("Probe response exceeds its limit");
      text += decoder.decode(chunk, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function dimension(
  dimension: Dimension,
  value: boolean | null,
): { dimension: Dimension; status: Check } {
  return { dimension, status: value === null ? "unavailable" : value ? "match" : "mismatch" };
}

export async function probeModel(
  endpoint: ModelProbeEndpoint,
  model: string,
  key: string | undefined,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
) {
  const deadline = AbortSignal.timeout(10_000);
  const scope = AbortSignal.any([signal, deadline]);
  try {
    scope.throwIfAborted();
    const url = new URL(endpoint.url);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    )
      return { status: "unsupported" } as const;
    const adapter = adapters[endpoint.protocol];
    const response = await fetcher(url, {
      method: "POST",
      body: JSON.stringify({ model, ...adapter.body }),
      headers: { "content-type": "application/json", ...adapter.headers(key) },
      redirect: "error",
      signal: scope,
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return { status: response.status === 429 ? "rate-limited" : "failed" } as const;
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
      const value = label(raw);
      return key && value?.includes(key) ? null : value;
    };
    const observed = safeLabel(value.model);
    const stop = safeLabel(value.stop);
    const evidence = fingerprint(
      endpoint.protocol,
      model,
      [observed],
      [usage],
      stop,
      value.reasoning,
    );
    const checks = [
      dimension("model-id", observed === null ? null : matchingModel(model, observed)),
      dimension(
        "usage-shape",
        usage.inputTokens === null || usage.outputTokens === null ? null : true,
      ),
      dimension("stop", stop === null ? null : adapter.stops.includes(stop)),
      dimension("reasoning", value.reasoning ? true : null),
      dimension(
        "output-bound",
        usage.outputTokens === null ? null : usage.outputTokens <= outputLimit,
      ),
      dimension("exact-reply", value.text?.trim() ? value.text.trim() === replyText : null),
    ];
    const contradicted = checks.some(
      (check) =>
        check.status === "mismatch" &&
        (check.dimension === "model-id" ||
          check.dimension === "stop" ||
          check.dimension === "output-bound"),
    );
    if (contradicted) evidence.status = "mismatch";
    return {
      status: "completed",
      report: {
        endpoint: url.origin,
        model,
        evidence,
        dimensions: checks,
        confidence:
          evidence.status === "consistent" &&
          checks.every((check) => check.status !== "mismatch") &&
          checks.filter((check) => check.status === "match").length >= 4
            ? "moderate"
            : "low",
      },
    } as const;
  } catch {
    return {
      status: signal.aborted ? "cancelled" : deadline.aborted ? "timeout" : "failed",
    } as const;
  }
}
