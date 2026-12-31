import { expect, it, vi } from "vitest";
import { usageClientRequest } from "yoke-wire/protocol/usage";
import { UsageClient } from "../src/state/usage-client";
import type { UsageRequest } from "../src/state/usage-client";

it("correlates requests from an ordinary HTTP origin without crypto.randomUUID", async () => {
  const current = globalThis.crypto;
  vi.stubGlobal("crypto", { getRandomValues: current.getRandomValues.bind(current) });
  const client = new UsageClient();
  try {
    const frames: UsageRequest[] = [];
    client.connect((frame) => {
      frames.push(usageClientRequest.parse(frame));
    });
    const reply = client.query({ kind: "all" }, "today", new AbortController().signal);
    expect(frames).toHaveLength(1);
    client.receive({
      type: "usage_result",
      requestId: frames[0].requestId,
      result: "unknown-scope",
    });
    await expect(reply).resolves.toBe("unknown-scope");
  } finally {
    client.disconnect();
    vi.unstubAllGlobals();
  }
});

it("cancels only the selected manual probe and ignores a late response", async () => {
  const client = new UsageClient();
  const frames: UsageRequest[] = [];
  client.connect((frame) => {
    frames.push(frame);
  });
  const target = { workspaceId: "workspace", agentId: "agent", expectedModel: "model" };
  const signal = new AbortController();
  const run = client.probe(target, signal.signal);
  expect(frames).toHaveLength(1);
  expect(frames[0]).toMatchObject({ type: "fingerprint_run", ...target });
  signal.abort();
  expect(frames[1]).toEqual({ type: "fingerprint_cancel", requestId: frames[0].requestId });
  await expect(run).resolves.toEqual({ status: "cancelled" });
  client.receive({
    type: "fingerprint_report",
    ...target,
    requestId: frames[0].requestId,
    outcome: { status: "failed" },
  });
  expect(frames).toHaveLength(2);
});

it("settles outstanding lookups offline and does not replay probes on reconnect", async () => {
  const client = new UsageClient();
  const frames: UsageRequest[] = [];
  client.connect((frame) => {
    frames.push(frame);
  });
  const run = client.probe(
    { workspaceId: "workspace", agentId: "agent", expectedModel: "model" },
    new AbortController().signal,
  );
  client.disconnect();
  client.connect((frame) => {
    frames.push(frame);
  });
  await expect(run).resolves.toEqual({ status: "offline" });
  expect(frames.map((frame) => frame.type)).toEqual(["fingerprint_run"]);
});
