import { expect, it, vi } from "vitest";
import { probeModel } from "../src/model-probe";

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
