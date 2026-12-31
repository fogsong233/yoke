import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { probeEndpointFingerprint, probeModel } from "../src/model-probe";
import { DubiasDetectorStore } from "../src/fingerprint";
import { generateFixtureReply, writeDubiasFixtureDir } from "./helpers/dubias-fixture";

const endpoint = { protocol: "messages", url: "https://fixture.test/v1/messages" } as const;

it("sends one bounded request and reports structural mismatches without exposing response text", async () => {
  const response = () =>
    Response.json({
      type: "message",
      model: "other-model",
      stop_reason: "end_turn",
      content: [{ type: "text", text: "KV8" }],
      usage: { input_tokens: 22, output_tokens: 73 },
    });
  const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(response()));
  const result = await probeModel(
    endpoint,
    "expected",
    undefined,
    new AbortController().signal,
    fetcher,
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
  const body = fetcher.mock.calls[0][1]?.body;
  if (typeof body !== "string") throw Error("Probe body is missing");
  expect(JSON.parse(body)).toMatchObject({
    model: "expected",
    max_tokens: 64,
  });
  expect(result).toMatchObject({
    status: "completed",
    report: {
      evidence: { status: "mismatch" },
    },
  });
  if (result.status !== "completed") throw Error("Probe did not return a report");
  expect(result.report.dimensions).toContainEqual({
    dimension: "output-bound",
    status: "mismatch",
  });
  expect(JSON.stringify(result)).not.toContain("KV8");
});

it("does not start a request that has already been cancelled", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const result = await probeModel(endpoint, "expected", undefined, AbortSignal.abort(), fetcher);
  expect(result).toEqual({ status: "cancelled" });
  expect(fetcher).not.toHaveBeenCalled();
});

it("treats an unexpected protocol stop reason as contradictory evidence", async () => {
  const response = () =>
    Response.json({
      type: "message",
      model: "expected",
      stop_reason: "invented_stop",
      content: [{ type: "text", text: "KV8" }],
      usage: { input_tokens: 10, output_tokens: 2 },
    });
  const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(response()));
  const result = await probeModel(
    endpoint,
    "expected",
    undefined,
    new AbortController().signal,
    fetcher,
  );
  expect(result).toMatchObject({
    status: "completed",
    report: {
      evidence: { status: "mismatch" },
      confidence: "low",
    },
  });
  if (result.status !== "completed") throw Error("Probe did not return a report");
  expect(result.report.dimensions).toContainEqual({ dimension: "stop", status: "mismatch" });
});

it("reports the remaining evidence when a Responses endpoint omits the model and input tokens", async () => {
  const response = () =>
    Response.json({
      object: "response",
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: "KV8" }] }],
      usage: { output_tokens: 3 },
    });
  const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(response()));
  expect(
    await probeModel(
      { ...endpoint, protocol: "responses" },
      "expected",
      undefined,
      new AbortController().signal,
      fetcher,
    ),
  ).toMatchObject({
    status: "completed",
    report: {
      evidence: { status: "inconclusive", usageFields: ["outputTokens"] },
      confidence: "low",
    },
  });
});

it("aborts a request when its probe deadline expires", async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const fetcher = vi.fn<typeof fetch>(async (_url, options) => {
    await new Promise<void>((_resolve, reject) => {
      options?.signal?.addEventListener("abort", reject, { once: true });
    });
    return new Response();
  });
  try {
    const pending = probeModel(
      endpoint,
      "expected",
      undefined,
      new AbortController().signal,
      fetcher,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(timeout).toHaveBeenCalledWith(10_000);
    deadline.abort();
    await expect(pending).resolves.toEqual({ status: "timeout" });
  } finally {
    timeout.mockRestore();
  }
});

it("runs Dubias fingerprinting over HTTP without system prompt or temperature override and catches accepted tampered thinking signatures", async () => {
  const dir = await mkdtemp(join(tmpdir(), "avionics-ep-dubias-"));
  const dataDir = join(dir, "dubias-data");
  writeDubiasFixtureDir(dataDir);
  const store = new DubiasDetectorStore({ cachePath: join(dir, "unused.bin"), sources: dataDir });
  const calls: Array<{ body: Record<string, unknown> }> = [];
  let seqIdx = 0;
  const fetcher = vi.fn<typeof fetch>((_url, init) => {
    if (typeof init?.body !== "string") throw Error("Expected JSON string body");
    const body = JSON.parse(init.body) as Record<string, unknown>;
    calls.push({ body });
    if (calls.length <= 3) {
      seqIdx++;
      return Promise.resolve(
        Response.json({
          type: "message",
          model: "claude-opus-5-5",
          stop_reason: "end_turn",
          content: [
            { type: "thinking", thinking: "choosing numbers", signature: "sig_real_abc" },
            { type: "text", text: generateFixtureReply("claude-opus-5.5", seqIdx) },
          ],
          usage: { input_tokens: 40, output_tokens: 320 },
        }),
      );
    }
    return Promise.resolve(
      Response.json({
        type: "message",
        model: "claude-opus-5-5",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "ok" }],
        usage: { input_tokens: 10, output_tokens: 1 },
      }),
    );
  });
  try {
    const outcome = await probeEndpointFingerprint(
      endpoint,
      "claude-opus-5-5",
      "sk-test",
      { store },
      new AbortController().signal,
      fetcher,
    );
    expect(outcome.status).toBe("completed");
    if (outcome.status !== "completed") throw Error("Expected report");
    expect(calls).toHaveLength(4);
    expect(calls[0].body.max_tokens).toBe(8192);
    expect(calls[0].body.system).toBeUndefined();
    expect(calls[0].body.temperature).toBeUndefined();
    expect(calls[3].body).toMatchObject({
      messages: [
        { role: "user" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "choosing numbers", signature: "Aig_real_abc" },
            { type: "text", text: "ok" },
          ],
        },
        { role: "user" },
      ],
    });
    expect(outcome.report.dimensions).toContainEqual({
      dimension: "signature-validation",
      status: "mismatch",
    });
    expect(outcome.report.dimensions).toContainEqual({
      dimension: "dubias-ranking",
      status: "match",
    });
    expect(outcome.report.dubias?.claimVerdict).toBe("matched");
    expect(outcome.report.evidence.status).toBe("mismatch");
    expect(outcome.report.confidence).toBe("high");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

it("handles signature-specific 400 rejection, unrelated 400 errors, HTTP 200 error wrappers, and 429 tamper rate-limits", async () => {
  const dir = await mkdtemp(join(tmpdir(), "avionics-ep-dubias-2-"));
  const dataDir = join(dir, "dubias-data");
  writeDubiasFixtureDir(dataDir);
  const store = new DubiasDetectorStore({ cachePath: join(dir, "unused.bin"), sources: dataDir });
  const msgWithThinking = (seed: number) =>
    Response.json({
      type: "message",
      model: "claude-opus-5-5",
      stop_reason: "end_turn",
      content: [
        { type: "thinking", thinking: "plan", signature: "c2lnT2s=" },
        { type: "text", text: generateFixtureReply("claude-opus-5.5", seed) },
      ],
      usage: { input_tokens: 40, output_tokens: 320 },
    });

  try {
    let call = 0;
    const rejected = await probeEndpointFingerprint(
      endpoint,
      "claude-opus-5-5",
      "sk-test",
      { store, count: 3 },
      new AbortController().signal,
      vi.fn<typeof fetch>(() =>
        Promise.resolve(
          ++call <= 3
            ? msgWithThinking(call)
            : Response.json(
                { error: { type: "invalid_request_error", message: "Invalid signature" } },
                { status: 400 },
              ),
        ),
      ),
    );
    expect(rejected.status).toBe("completed");
    if (rejected.status === "completed") {
      expect(rejected.report.dimensions).toContainEqual({
        dimension: "signature-validation",
        status: "match",
      });
      expect(rejected.report.dubias?.claimVerdict).toBe("matched");
      expect(rejected.report.evidence.status).toBe("consistent");
      expect(rejected.report.confidence).toBe("high");
    }

    // Unrelated 400 must report signature-validation: unavailable (not match).
    let callUnrelated = 0;
    const unrelated = await probeEndpointFingerprint(
      endpoint,
      "claude-opus-5-5",
      "sk-test",
      { store, count: 1 },
      new AbortController().signal,
      vi.fn<typeof fetch>(() =>
        Promise.resolve(
          ++callUnrelated === 1
            ? msgWithThinking(2)
            : Response.json(
                { error: { type: "invalid_request_error", message: "max_tokens too small" } },
                { status: 400 },
              ),
        ),
      ),
    );
    expect(unrelated.status).toBe("completed");
    if (unrelated.status === "completed") {
      expect(unrelated.report.dimensions).toContainEqual({
        dimension: "signature-validation",
        status: "unavailable",
      });
    }

    // HTTP 200 error wrapper must not report signature-validation: mismatch.
    let call200Err = 0;
    const wrappedErr = await probeEndpointFingerprint(
      endpoint,
      "claude-opus-5-5",
      "sk-test",
      { store, count: 1 },
      new AbortController().signal,
      vi.fn<typeof fetch>(() =>
        Promise.resolve(
          ++call200Err === 1
            ? msgWithThinking(3)
            : Response.json({ error: { message: "bad signature" } }, { status: 200 }),
        ),
      ),
    );
    expect(wrappedErr.status).toBe("completed");
    if (wrappedErr.status === "completed") {
      expect(wrappedErr.report.dimensions).toContainEqual({
        dimension: "signature-validation",
        status: "unavailable",
      });
    }

    let call429 = 0;
    const limited = await probeEndpointFingerprint(
      endpoint,
      "claude-opus-5-5",
      "sk-test",
      { store, count: 1, checkSignatureTamper: true },
      new AbortController().signal,
      vi.fn<typeof fetch>(() =>
        Promise.resolve(
          ++call429 === 1 ? msgWithThinking(10) : new Response("slow", { status: 429 }),
        ),
      ),
    );
    expect(limited).toEqual({ status: "rate-limited" });
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
