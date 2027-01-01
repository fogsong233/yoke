import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { DubiasDetectorStore, HarnessRuntime } from "avionics";
import { CodexSession } from "avionics/compat";
import { afterEach, expect, it, vi } from "vitest";
import { statePath } from "../../src/platform/state-storage";
import { LocalHost } from "../../src/session/host";

const MODELS = [
  {
    id: "gpt-6.2-astra",
    display_name: "gpt-6.2-astra",
    family: "gpt",
    family_name: "GPT",
    response_count: 3,
    low: [1, 59] as const,
    high: [260, 315] as const,
  },
  {
    id: "gpt-6-luna",
    display_name: "gpt-6-luna",
    family: "gpt",
    family_name: "GPT",
    response_count: 3,
    low: [60, 119] as const,
    high: [316, 355] as const,
  },
  {
    id: "claude-opus-5.5",
    display_name: "claude-opus-5.5",
    family: "claude",
    family_name: "Claude",
    response_count: 3,
    low: [120, 179] as const,
    high: [200, 259] as const,
  },
];

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateNumbers(modelIdx: number, seed: number, count = 310): number[] {
  const { low, high } = MODELS[modelIdx];
  const rng = mulberry32(seed);
  return Array.from({ length: count }, (_, i) => {
    const [min, max] = i % 2 === 0 ? low : high;
    return min + Math.floor(rng() * (max - min + 1));
  });
}

function hellinger(nums: readonly number[]): number[] {
  const counts = Array<number>(355).fill(0);
  for (const n of nums) counts[n - 1] += 1;
  const total = nums.length + 0.5 * 355;
  return counts.map((c) => Math.sqrt((c + 0.5) / total));
}

function orderedBlocks(nums: readonly number[]): number[] {
  const out: number[] = [];
  const base = Math.floor(nums.length / 4);
  const rem = nums.length % 4;
  let start = 0;
  for (let i = 0; i < 4; i++) {
    const size = base + (i < rem ? 1 : 0);
    const bins = Array<number>(16).fill(0.5);
    for (const v of nums.slice(start, start + size)) {
      bins[Math.min(15, Math.floor(((v - 1) / 355) * 16))] += 1;
    }
    start += size;
    const sum = bins.reduce((a, b) => a + b, 0);
    out.push(...bins.map((b) => Math.sqrt(b / sum)));
  }
  const digits = Array<number>(10).fill(0.5);
  for (const v of nums) digits[v % 10] += 1;
  const sum = digits.reduce((a, b) => a + b, 0);
  return [...out, ...digits.map((b) => Math.sqrt(b / sum))];
}

function norm(v: readonly number[]): number[] {
  const len = Math.max(Math.sqrt(v.reduce((s, x) => s + x * x, 0)), 1e-12);
  return v.map((x) => x / len);
}

function colMean(rows: readonly (readonly number[])[]): number[] {
  return rows[0].map((_, col) => rows.reduce((s, r) => s + r[col], 0) / rows.length);
}

function encodeDetector(artifact: unknown): Buffer {
  const values: number[] = [];
  const header = Buffer.from(
    JSON.stringify(artifact, (_k, value: unknown) => {
      if (Array.isArray(value) && value.length > 0 && value.every((x) => typeof x === "number")) {
        const offset = values.length;
        for (const item of value) values.push(item);
        return { $f32: offset, n: value.length };
      }
      return value;
    }),
    "utf8",
  );
  const start = Math.ceil((4 + header.byteLength) / 4) * 4;
  const out = Buffer.alloc(start + values.length * 4);
  out.writeUInt32LE(header.byteLength, 0);
  header.copy(out, 4);
  const f = Buffer.alloc(4);
  values.forEach((v, i) => {
    f.writeFloatLE(v, 0);
    for (let b = 0; b < 4; b++) out[start + b * values.length + i] = f[b];
  });
  return out;
}

function buildBundle(builtAt: string) {
  const protos = MODELS.map((_, idx) => generateNumbers(idx, 100 + idx, 300));
  const fullH = protos.map(hellinger);
  const fullO = protos.map(orderedBlocks);
  const headH = protos.map((n) => hellinger(n.slice(0, 128)));
  const headO = protos.map((n) => orderedBlocks(n.slice(0, 128)));
  const meanH = colMean(fullH);
  const meanO = colMean(fullO);
  const hMeanH = colMean(headH);
  const hMeanO = colMean(headO);
  const scaleH = Array<number>(355).fill(1);
  const scaleO = Array<number>(74).fill(1);
  const vec = (h: number[], o: number[], mh: number[], mo: number[]) => [
    ...norm(h.map((x, i) => x - mh[i])).map((x) => x * Math.sqrt(0.75)),
    ...norm(o.map((x, i) => x - mo[i])).map((x) => x * Math.sqrt(0.25)),
  ];
  const fullV = MODELS.map((_, i) => vec(fullH[i], fullO[i], meanH, meanO));
  const headV = MODELS.map((_, i) => vec(headH[i], headO[i], hMeanH, hMeanO));
  const hC = fullH.map((r) => norm(r.map((x, i) => x - meanH[i])));
  const oC = fullO.map((r) => norm(r.map((x, i) => x - meanO[i])));
  const modelIds = MODELS.map((m) => m.id);
  const baseSha = createHash("sha256").update(`node-base:${builtAt}`).digest("hex");
  const refSha = createHash("sha256").update(`node-ref:${builtAt}`).digest("hex");
  const detectorBytes = encodeDetector({
    schema: "shared-detector-v2",
    source_run: "node-fixture",
    base_sha256: baseSha,
    source_reference_sha256: refSha,
    bank_built_at: builtAt,
    model_ids: modelIds,
    response_counts: MODELS.map((m) => m.response_count),
    calibration_sha256: null,
    calibration: {
      schema: "shared-confidence-v2",
      method: "ranking-temperature",
      tau: 4,
      binding: { base_sha256: baseSha, reference_sha256: refSha, model_ids: modelIds },
      calibration_run: "node-cal",
    },
    ranker: {
      head_params: [
        { mean: hMeanH, scale: scaleH },
        { mean: hMeanO, scale: scaleO },
      ],
      full_params: [
        { mean: meanH, scale: scaleH },
        { mean: meanO, scale: scaleO },
      ],
      lda_weights: headV.map((v) => v.map((x) => x * 4)),
      lda_bias: [0, 0, 0],
      references: fullV.map((v) => [v]),
      bank: {
        hellinger: {
          feature_mean: meanH,
          feature_scale: scaleH,
          nuisance_basis: [],
          centroids: hC,
        },
        ordered_blocks: {
          feature_mean: meanO,
          feature_scale: scaleO,
          nuisance_basis: [],
          centroids: oC,
          environment_centroids: [oC],
        },
      },
      blend: { frequency: 1, positional: 0 },
      positional: {
        params: [
          { mean: Array<number>(355).fill(0), scale: Array<number>(355).fill(1) },
          { mean: Array<number>(74).fill(0), scale: Array<number>(74).fill(1) },
          { mean: Array<number>(102).fill(0), scale: Array<number>(102).fill(1) },
          { mean: Array<number>(220).fill(0), scale: Array<number>(220).fill(1) },
        ],
        weights: MODELS.map(() => Array<number>(751).fill(0)),
        bias: [0, 0, 0],
      },
    },
  });
  const sha256 = createHash("sha256").update(detectorBytes).digest("hex");
  const chunkBytes = zstdCompressSync(detectorBytes);
  const chunkName = `shared_detector.bin.${createHash("sha256").update(chunkBytes).digest("hex").slice(0, 16)}.0.zst`;
  const bundleBytes = Buffer.from(
    JSON.stringify({
      schema: "lmfpd-data-v1",
      detector_schema: "shared-detector-v2",
      built_at: builtAt,
      models: MODELS.map(({ id, display_name, family, family_name, response_count }) => ({
        id,
        display_name,
        family,
        family_name,
        response_count,
      })),
      files: {
        "shared_detector.bin": { parts: [chunkName], bytes: chunkBytes.byteLength, sha256 },
      },
    }),
    "utf8",
  );
  return { bundleBytes, chunkBytes, chunkName };
}

afterEach(() => {
  CodexSession.hooks = null;
  vi.restoreAllMocks();
});

it("syncs Dubias cache under statePath, runs 3-session Dubias probes, scopes cooldown per LocalHost, resolves ACP models, and keeps legacy endpoint probing", async () => {
  const base = mkdtempSync(join(tmpdir(), "yoke-host-probe-"));
  const fixtureLog = join(base, "acp-requests.jsonl");
  const fixtureScript = resolve(__dirname, "../../../avionics/tests/fixtures/acp.mjs");
  const bundle = buildBundle("2026-12-30T05:56:00.421Z");

  let replyModelIdx = 0;
  let threadCounter = 0;
  let turnCounter = 0;
  CodexSession.hooks = {
    transport: () => {
      let threadId = "";
      let receive!: (message: {
        id?: number | string;
        method?: string;
        result?: unknown;
        params?: unknown;
      }) => void;
      return {
        onMessage(listener) {
          receive = listener;
        },
        onClose() {},
        close() {},
        write({ id, method }) {
          if (id === undefined || !method) return;
          queueMicrotask(() => {
            if (method === "initialize") {
              receive({ id, result: {} });
            } else if (method === "thread/start") {
              threadCounter++;
              threadId = `thread-probe-${threadCounter}`;
              receive({
                id,
                result: {
                  thread: {
                    id: threadId,
                    model: "gpt-6.2-astra",
                    modelProvider: "openai_https",
                  },
                },
              });
            } else if (method === "turn/start") {
              turnCounter++;
              const turnId = `turn-${turnCounter}`;
              const text = generateNumbers(replyModelIdx, 10 + turnCounter).join(", ");
              receive({ id, result: { turn: { id: turnId, status: "inProgress" } } });
              receive({
                method: "turn/started",
                params: { threadId, turn: { id: turnId, status: "inProgress" } },
              });
              receive({
                method: "item/agentMessage/delta",
                params: { threadId, itemId: `item-${turnCounter}`, delta: text },
              });
              receive({
                method: "item/completed",
                params: {
                  threadId,
                  item: { type: "agentMessage", id: `item-${turnCounter}`, text },
                },
              });
              receive({
                method: "thread/tokenUsage/updated",
                params: {
                  threadId,
                  turnId,
                  tokenUsage: {
                    total: {
                      totalTokens: 400,
                      inputTokens: 120,
                      cachedInputTokens: 0,
                      cacheWriteInputTokens: 0,
                      outputTokens: 280,
                      reasoningOutputTokens: 0,
                    },
                    last: {
                      totalTokens: 400,
                      inputTokens: 120,
                      cachedInputTokens: 0,
                      cacheWriteInputTokens: 0,
                      outputTokens: 280,
                      reasoningOutputTokens: 0,
                    },
                    modelContextWindow: 128000,
                  },
                },
              });
              receive({
                method: "turn/completed",
                params: { threadId, turn: { id: turnId, status: "completed" } },
              });
            }
          });
        },
      };
    },
  };

  const bodies: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    if (req.url === "/data/bundle.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(bundle.bundleBytes);
      return;
    }
    if (req.url === `/data/chunks/${bundle.chunkName}`) {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(bundle.chunkBytes);
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      bodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          type: "message",
          model: "claude-opus-5-5",
          stop_reason: "end_turn",
          content: [{ type: "text", text: "KV8" }],
          usage: { input_tokens: 12, output_tokens: 2 },
        }),
      );
    });
  });

  try {
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const { port } = server.address() as AddressInfo;
    const cachePath = statePath(base, "fingerprints", "lmfpd-data.bin");
    const makeStore = () =>
      new DubiasDetectorStore({
        cachePath,
        sources: [`http://127.0.0.1:${port}/data/`],
      });

    const builtinRuntime = new HarnessRuntime({ config: () => ({}) });
    const selectLaunch = vi.spyOn(builtinRuntime, "launchForTurn").mockResolvedValue({});
    const host = new LocalHost(
      () => {},
      "local",
      "Local",
      undefined,
      base,
      undefined,
      () => ({ proxy: { url: "http://127.0.0.1:7897" } }),
      undefined,
      undefined,
      builtinRuntime,
      makeStore(),
    );

    // 1. Sync persists lmfpd-data.bin under statePath(base, "fingerprints", "lmfpd-data.bin").
    const synced = await host.syncFingerprintData({}, new AbortController().signal);
    expect(synced).toEqual({
      status: "synced",
      builtAt: "2026-12-30T05:56:00.421Z",
      modelCount: 3,
      updated: true,
      source: `http://127.0.0.1:${port}/data/`,
    });
    expect(existsSync(cachePath)).toBe(true);
    expect(existsSync(join(base, "fingerprints", "lmfpd-data.bin"))).toBe(false);

    // 2. Genuine Astra matches across 3 isolated sessions.
    replyModelIdx = 0;
    const matched = await host.probeModel(
      { backend: "codex", model: "gpt-6.2-astra" },
      new AbortController().signal,
    );
    expect(matched.status).toBe("completed");
    if (matched.status !== "completed") throw new Error("expected completed report");
    expect(matched.report.mode).toBe("harness");
    const selection = selectLaunch.mock.calls.find(([, options]) => options?.signal);
    expect(selection?.[0]).toBe("codex");
    expect(selection?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(matched.report.route?.kind).toBe("proxied");
    expect(matched.report.dubias?.claimVerdict).toBe("matched");
    expect(matched.report.dubias?.usedOutputs).toBe(3);
    expect(matched.report.confidence).toBe("high");

    // 3. Immediate retry on same host is rate-limited; fresh host is independent.
    expect(
      await host.probeModel(
        { backend: "codex", model: "gpt-6.2-astra" },
        new AbortController().signal,
      ),
    ).toEqual({ status: "rate-limited" });

    replyModelIdx = 1;
    const host2 = new LocalHost(
      () => {},
      "local-2",
      "Local 2",
      undefined,
      base,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeStore(),
    );
    const mismatched = await host2.probeModel(
      { backend: "codex", model: "gpt-6.2-astra" },
      new AbortController().signal,
    );
    expect(mismatched.status).toBe("completed");
    if (mismatched.status !== "completed") throw new Error("expected mismatch report");
    expect(mismatched.report.evidence.status).toBe("mismatch");
    expect(mismatched.report.dubias?.claimVerdict).toBe("mismatched");
    expect(mismatched.report.dubias?.prediction).toBe("gpt-6-luna");
    expect(mismatched.report.confidence).toBe("high");

    // 4. Legacy [model_probes] endpoint uses max_tokens: 64.
    const host3 = new LocalHost(
      () => {},
      "local-3",
      "Local 3",
      undefined,
      base,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeStore(),
    );
    const direct = await host3.probeModel(
      {
        backend: "claude",
        model: "claude-opus-5-5[1m]",
        endpoint: {
          protocol: "messages",
          url: `http://127.0.0.1:${port}/v1/messages`,
          api_model: "claude-opus-5-5",
        },
      },
      new AbortController().signal,
    );
    expect(direct.status).toBe("completed");
    if (direct.status !== "completed") throw new Error("expected completed endpoint probe");
    expect(direct.report.mode).toBe("endpoint");
    expect(bodies.at(-1)).toMatchObject({ model: "claude-opus-5-5", max_tokens: 64 });

    // 5. Custom ACP models resolve route.model ("alt", differing from fixture default "base")
    //    and omit model for default route.
    const harnesses = new HarnessRuntime({
      config: () => ({
        fixture: {
          driver: "acp",
          executable: process.execPath,
          args: [fixtureScript],
          env: { AVIONICS_FIXTURE_LOG: fixtureLog },
          models: [{ id: "alt" }, { id: "default", default: true }],
        },
      }),
    });
    const hostAcp = new LocalHost(
      () => {},
      "local-acp",
      "Local ACP",
      undefined,
      base,
      undefined,
      () => ({ proxy: { url: "http://127.0.0.1:7897" } }),
      undefined,
      undefined,
      harnesses,
      makeStore(),
    );
    const acpRes = await hostAcp.probeModel(
      { backend: "acp", model: "fixture/alt", count: 1 },
      new AbortController().signal,
    );
    expect(acpRes.status).toBe("completed");
    if (acpRes.status === "completed") {
      expect(acpRes.report.mode).toBe("harness");
      expect(acpRes.report.route?.kind).toBe("proxied");
      expect(acpRes.report.dubias?.claimVerdict).toBe("unscorable");
    }
    const logged = readFileSync(fixtureLog, "utf8")
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { method?: string; params?: { configId?: string; value?: string } },
      );
    const modelChanges = logged.filter(
      (entry) => entry.method === "session/set_config_option" && entry.params?.configId === "model",
    );
    expect(modelChanges.length).toBeGreaterThan(0);
    expect(modelChanges.every((entry) => entry.params?.value === "alt")).toBe(true);

    rmSync(fixtureLog, { force: true });
    const hostAcpDefault = new LocalHost(
      () => {},
      "local-acp-default",
      "Local ACP Default",
      undefined,
      base,
      undefined,
      undefined,
      undefined,
      undefined,
      harnesses,
      makeStore(),
    );
    const acpDefaultRes = await hostAcpDefault.probeModel(
      { backend: "acp", model: "fixture/default", count: 1 },
      new AbortController().signal,
    );
    expect(acpDefaultRes.status).toBe("completed");
    const loggedDefault = readFileSync(fixtureLog, "utf8")
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { method?: string; params?: { configId?: string; value?: string } },
      );
    expect(
      loggedDefault.some(
        (entry) =>
          entry.method === "session/set_config_option" && entry.params?.configId === "model",
      ),
    ).toBe(false);

    // 6. LocalHost.syncFingerprintData enforces a host-level busy guard.
    let slowRelease!: () => void;
    let slowStartedResolve!: () => void;
    let heldOnce = false;
    const slowStarted = new Promise<void>((res) => {
      slowStartedResolve = res;
    });
    const slowServer = createServer((req, res) => {
      if (req.url === "/data/bundle.json" && !heldOnce) {
        heldOnce = true;
        slowStartedResolve();
        slowRelease = () => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(bundle.bundleBytes);
        };
        return;
      }
      if (req.url === `/data/chunks/${bundle.chunkName}`) {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(bundle.chunkBytes);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((res) => slowServer.listen(0, "127.0.0.1", res));
    try {
      const slowPort = (slowServer.address() as AddressInfo).port;
      const busyHost = new LocalHost(
        () => {},
        "local-busy",
        "Local Busy",
        undefined,
        base,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        new DubiasDetectorStore({
          cachePath,
          sources: [`http://127.0.0.1:${slowPort}/data/`],
        }),
      );
      const firstSync = busyHost.syncFingerprintData({ force: true }, new AbortController().signal);
      await slowStarted;
      expect(
        await busyHost.syncFingerprintData({ force: true }, new AbortController().signal),
      ).toEqual({ status: "busy" });
      slowRelease();
      await firstSync;
    } finally {
      slowServer.closeAllConnections();
      await new Promise<void>((res) => slowServer.close(() => res()));
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
