import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  DEFAULT_DUBIAS_DATA_URLS,
  DubiasDetectorStore,
  canonicalModelKey,
  evaluateDubiasClaim,
  findAnomalousSamples,
  generateDubiasChallenges,
  parseDubiasNumbers,
  prepareDubiasReply,
  type DubiasAnalysis,
} from "../src/fingerprint";
import { loadLmfpd } from "../src/fingerprint/lmfpd-bridge.mjs";
import {
  createDubiasFixtureBundle,
  generateFixtureReply,
  writeDubiasFixtureDir,
} from "./helpers/dubias-fixture";

it("generates three distinct Dubias challenges, matches upstream URLs, and handles oversized numeric replies safely", async () => {
  const sdk = await loadLmfpd();
  expect(DEFAULT_DUBIAS_DATA_URLS).toEqual(sdk.DEFAULT_DATA_URLS);

  const challenges = await generateDubiasChallenges(3);
  expect(challenges).toHaveLength(3);
  const counts = challenges.map((c) => c.expected_count);
  expect(new Set(counts).size).toBe(3);
  for (const c of challenges) {
    expect(c.expected_count).toBeGreaterThanOrEqual(292);
    expect(c.expected_count).toBeLessThanOrEqual(332);
    expect(c.prompt.length).toBeGreaterThan(20);
  }
  expect(await parseDubiasNumbers("note 1, 2 ok 10 20 30 999 40")).toEqual([10, 20, 30, 40]);
  expect(await findAnomalousSamples(["210, 220, 300", "50, 250, 300", "200, 355"])).toEqual([1, 3]);
  // Must not overflow the call stack on huge numeric replies.
  const huge = Array<string>(150_000).fill("250").join(",");
  expect(await findAnomalousSamples([huge])).toEqual([1]);
  expect(await prepareDubiasReply("1, 2, 3", 300, false)).toBe("");
  const long = Array.from({ length: 320 }, (_, i) => (i % 350) + 1).join(", ");
  expect(await parseDubiasNumbers(await prepareDubiasReply(long, 300, false))).toHaveLength(300);
  expect(await parseDubiasNumbers(await prepareDubiasReply(long, 300, true))).toHaveLength(320);
});

it("syncs Dubias data, self-heals corrupt cache bodies, serializes forced syncs, validates bundles, and honors abort and TTL", async () => {
  const dir = await mkdtemp(join(tmpdir(), "avionics-dubias-sync-"));
  const cachePath = join(dir, "lmfpd-data.bin");
  let active = createDubiasFixtureBundle({ builtAt: "2026-12-30T00:00:00.000Z" });
  let primaryChunkHits = 0;
  let corruptPrimaryChunk = false;
  let emptyPrimaryChunk = false;
  let overrideBundle: Buffer | undefined;
  let secondaryChunkHits = 0;
  let holdBundle = false;
  let bundleStarted: (() => void) | undefined;
  let bundleClosed: (() => void) | undefined;
  let releaseBundle: (() => void) | undefined;
  const heldResponses: Array<() => void> = [];

  const primary = createServer((req, res) => {
    const path = req.url ?? "";
    if (path === "/bundle.json") {
      if (holdBundle) {
        const snapshot = overrideBundle ?? active.bundleBytes;
        bundleStarted?.();
        const release = () => {
          if (res.destroyed || res.writableEnded) return;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(snapshot);
        };
        releaseBundle = release;
        heldResponses.push(release);
        req.once("close", () => {
          if (releaseBundle === release) releaseBundle = undefined;
          bundleClosed?.();
        });
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(overrideBundle ?? active.bundleBytes);
      return;
    }
    if (path === `/chunks/${active.chunkName}`) {
      primaryChunkHits++;
      res.writeHead(200, { "content-type": "application/octet-stream" });
      if (emptyPrimaryChunk) {
        res.end();
        return;
      }
      if (corruptPrimaryChunk) {
        const corrupted = Buffer.from(active.chunkBytes);
        corrupted[corrupted.length - 1] ^= 0xff;
        res.end(corrupted);
        return;
      }
      res.end(active.chunkBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const secondary = createServer((req, res) => {
    const path = req.url ?? "";
    if (path === "/bundle.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(active.bundleBytes);
      return;
    }
    if (path === `/chunks/${active.chunkName}`) {
      secondaryChunkHits++;
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(active.chunkBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    await new Promise<void>((resolve) => primary.listen(0, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => secondary.listen(0, "127.0.0.1", resolve));
    const pUrl = `http://127.0.0.1:${(primary.address() as AddressInfo).port}/`;
    const sUrl = `http://127.0.0.1:${(secondary.address() as AddressInfo).port}/`;
    const store = new DubiasDetectorStore({
      cachePath,
      sources: [pUrl, sUrl],
      ttlSeconds: 86_400,
    });

    // 1. First sync downloads, verifies SHA-256, validates via lmfpd-sdk, and caches atomically.
    const first = await store.sync();
    expect(first).toEqual({
      builtAt: "2026-12-30T00:00:00.000Z",
      modelCount: 3,
      updated: true,
      source: pUrl,
    });
    expect(primaryChunkHits).toBe(1);
    const loaded = await store.getDetector();
    expect(loaded.modelCount).toBe(3);
    const score = loaded.detector.analyze([
      { text: generateFixtureReply("gpt-6.2-astra", 1), expected_count: 300 },
      { text: generateFixtureReply("gpt-6.2-astra", 2), expected_count: 305 },
      { text: generateFixtureReply("gpt-6.2-astra", 3), expected_count: 310 },
    ]);
    expect(score.decision).toBe("scored");
    expect(score.prediction).toBe("gpt-6.2-astra");
    expect(score.probability ?? 0).toBeGreaterThan(0.9);

    // 2. Unchanged upstream skips chunk download.
    const second = await store.sync();
    expect(second.updated).toBe(false);
    expect(primaryChunkHits).toBe(1);

    // 3. New upstream build with corrupted primary chunk falls back to secondary mirror cleanly.
    active = createDubiasFixtureBundle({ builtAt: "2026-12-31T00:00:00.000Z" });
    corruptPrimaryChunk = true;
    const third = await store.sync();
    expect(third).toEqual({
      builtAt: "2026-12-31T00:00:00.000Z",
      modelCount: 3,
      updated: true,
      source: sUrl,
    });
    expect(secondaryChunkHits).toBe(1);

    // 4. Local abort cancels non-forced sole waiter and closes the HTTP request.
    corruptPrimaryChunk = false;
    holdBundle = true;
    let startedResolve!: () => void;
    let closedResolve!: () => void;
    const reqStarted = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    const reqClosed = new Promise<void>((resolve) => {
      closedResolve = resolve;
    });
    bundleStarted = startedResolve;
    bundleClosed = closedResolve;
    const soleController = new AbortController();
    const solePending = store.sync({ signal: soleController.signal });
    await reqStarted;
    soleController.abort();
    await expect(solePending).rejects.toThrow();
    await reqClosed;
    releaseBundle?.();

    // Two concurrent non-forced waiters: cancelling one lets the second complete.
    let sharedStartedResolve!: () => void;
    const sharedStarted = new Promise<void>((resolve) => {
      sharedStartedResolve = resolve;
    });
    bundleStarted = sharedStartedResolve;
    bundleClosed = undefined;
    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = store.sync({ signal: c1.signal });
    const p2 = store.sync({ signal: c2.signal });
    await sharedStarted;
    c1.abort();
    await expect(p1).rejects.toThrow();
    releaseBundle?.();
    await expect(p2).resolves.toMatchObject({
      builtAt: "2026-12-31T00:00:00.000Z",
      updated: false,
    });

    // Forced sync serializes behind an active non-forced sync so newer build wins.
    let raceStartedResolve!: () => void;
    const raceStarted = new Promise<void>((resolve) => {
      raceStartedResolve = resolve;
    });
    bundleStarted = raceStartedResolve;
    const oldSync = store.sync();
    await raceStarted;
    active = createDubiasFixtureBundle({ builtAt: "2027-01-02T00:00:00.000Z" });
    const forcedSync = store.sync({ force: true });
    holdBundle = false;
    heldResponses.splice(0).forEach((fn) => fn());
    await oldSync;
    await expect(forcedSync).resolves.toMatchObject({
      builtAt: "2027-01-02T00:00:00.000Z",
      updated: true,
    });
    expect((await store.inspectCache())?.builtAt).toBe("2027-01-02T00:00:00.000Z");

    // 5. Corrupt cache body with valid matching bundle header self-heals on getDetector().
    const lenHeader = Buffer.alloc(4);
    lenHeader.writeUInt32LE(active.bundleBytes.byteLength, 0);
    await writeFile(cachePath, Buffer.concat([lenHeader, active.bundleBytes, Buffer.from("bad")]));
    const healingStore = new DubiasDetectorStore({
      cachePath,
      sources: [pUrl],
      ttlSeconds: 86_400,
    });
    const healed = await healingStore.getDetector();
    expect(healed.detector.builtAt).toBe("2027-01-02T00:00:00.000Z");

    // 6. Invalid bundle schemas (traversal chunk name, oversized built_at, empty chunk) are rejected.
    const badStore = new DubiasDetectorStore({
      cachePath: join(dir, "bad.bin"),
      sources: [pUrl],
    });
    overrideBundle = Buffer.from(
      JSON.stringify({
        schema: "lmfpd-data-v1",
        detector_schema: "shared-detector-v2",
        built_at: "2027-01-02T00:00:00.000Z",
        models: [
          {
            id: "gpt-6.2-astra",
            display_name: "gpt-6.2-astra",
            family: "gpt",
            family_name: "GPT",
            response_count: 3,
          },
        ],
        files: {
          "shared_detector.bin": {
            parts: [".."],
            sha256: active.sha256,
          },
        },
      }),
    );
    await expect(badStore.sync()).rejects.toThrow();

    overrideBundle = Buffer.from(
      JSON.stringify({
        ...JSON.parse(active.bundleJson),
        built_at: "a".repeat(201),
      }),
    );
    await expect(badStore.sync()).rejects.toThrow();

    overrideBundle = undefined;
    emptyPrimaryChunk = true;
    await expect(badStore.sync()).rejects.toThrow();
    emptyPrimaryChunk = false;

    // 7. Stale TTL returns cached detector immediately and triggers background refresh.
    const staleDate = new Date(Date.now() - 10_000);
    await utimes(cachePath, staleDate, staleDate);
    active = createDubiasFixtureBundle({ builtAt: "2027-01-03T00:00:00.000Z" });
    const freshStore = new DubiasDetectorStore({
      cachePath,
      sources: [pUrl],
      ttlSeconds: 1,
    });
    const immediate = await freshStore.getDetector();
    expect(immediate.detector.builtAt).toBe("2027-01-02T00:00:00.000Z");
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 3_000;
      const poll = async () => {
        const next = await freshStore.inspectCache();
        if (next?.builtAt === "2027-01-03T00:00:00.000Z") return resolve();
        if (Date.now() > deadline) {
          return reject(new Error("Background TTL refresh did not finish"));
        }
        setTimeout(() => void poll(), 20);
      };
      void poll();
    });

    // 8. Local directory source works completely offline without leaking its path.
    const localDir = join(dir, "local-data");
    writeDubiasFixtureDir(localDir, { builtAt: "2026-12-29T00:00:00.000Z" });
    const offlineStore = new DubiasDetectorStore({ cachePath, sources: localDir });
    const offlineSync = await offlineStore.sync();
    expect(offlineSync).toEqual({
      builtAt: "2026-12-29T00:00:00.000Z",
      modelCount: 3,
      updated: false,
      source: "local-directory",
    });
    const offline = await offlineStore.getDetector();
    expect(offline.detector.builtAt).toBe("2026-12-29T00:00:00.000Z");
    expect(offline.modelCount).toBe(3);
  } finally {
    heldResponses.splice(0).forEach((fn) => fn());
    primary.closeAllConnections();
    secondary.closeAllConnections();
    await Promise.all([
      new Promise<void>((resolve) => primary.close(() => resolve())),
      new Promise<void>((resolve) => secondary.close(() => resolve())),
    ]);
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

it("matches Yoke model IDs to Dubias bank entries structurally without version or suffix bleed", async () => {
  expect(canonicalModelKey("openrouter/google/gemini-4-helium")).toBe("gemini-4-helium");
  expect(canonicalModelKey("gpt-6.3-astra [1m]")).toBe("gpt-6.3-astra");
  expect(canonicalModelKey("model-v10")).toBe("model-v10");

  const mkAnalysis = (
    models: Array<{ id: string; display?: string; prob: number | null; score: number }>,
    decision: DubiasAnalysis["decision"] = "scored",
  ): DubiasAnalysis => ({
    decision,
    prediction: models[0]?.id ?? "",
    prediction_name: models[0]?.display ?? models[0]?.id ?? "",
    family_prediction: "fam",
    family_prediction_name: "Fam",
    results: models.map((m) => ({
      model: m.id,
      display_name: m.display ?? m.id,
      family: "fam",
      family_name: "Fam",
      score: m.score,
      probability: m.prob,
    })),
    ranking_score: models[0]?.score ?? null,
    probability: models[0]?.prob ?? null,
    probability_status: models[0]?.prob === null ? "unavailable" : "reference_calibrated",
    probability_scope: models[0]?.prob === null ? null : "reference-closed-set",
    calibration: null,
    replay: null,
    used_outputs: decision === "partial" ? 1 : decision === "unscorable" ? 0 : 3,
    diagnostics: [],
    sequence: { autocorrelation: -0.5, small_step_share: 0.01, model_like: true },
    method: "shared-detector-v2",
    model_version: { base_sha256: "abc" },
    evidence: { insufficient: false, label: "", reason: "", threshold: null, method: "" },
  });

  const check = (
    claimed: string,
    models: Array<{ id: string; display?: string; prob: number | null; score: number }>,
  ) =>
    evaluateDubiasClaim(
      claimed,
      mkAnalysis(models),
      "2026-12-30T00:00:00.000Z",
      models.length,
      3,
      false,
      [],
    );

  expect(
    (await check("claude-opus-5-5", [{ id: "claude-opus-5.5", prob: 0.9, score: 2 }])).claimVerdict,
  ).toBe("matched");
  expect(
    (await check("gpt-6.3-astra[1m]", [{ id: "gpt-6.3-astra", prob: 0.9, score: 2 }])).claimVerdict,
  ).toBe("matched");
  expect(
    (await check("agy/gemini-4-helium", [{ id: "gemini-helium", prob: 0.9, score: 2 }]))
      .claimVerdict,
  ).toBe("matched");
  expect(
    (await check("cursor/glm-5p3", [{ id: "glm-5.3", prob: 0.9, score: 2 }])).claimVerdict,
  ).toBe("matched");
  expect(
    (
      await check("cursor/deepseek-v41-flash-1017", [
        { id: "deepseek-v4.1-flash", prob: 0.85, score: 2 },
        { id: "deepseek-v4.1-flash-1017", prob: 0.1, score: 1 },
      ])
    ).claimVerdict,
  ).toBe("mismatched");
  expect(
    (await check("qoder/qmodel_latest", [{ id: "qwen4-max", prob: 0.92, score: 2 }])).claimVerdict,
  ).toBe("matched");
  expect(
    (
      await check("gpt-6.1-sol", [
        { id: "gpt-6-astra", display: "gpt-6-astra/6.1-sol", prob: 0.9, score: 2 },
      ])
    ).claimVerdict,
  ).toBe("matched");
  expect(
    (await check("claude-haiku-4-5-20251001", [{ id: "claude-haiku-4.5", prob: 0.9, score: 2 }]))
      .claimVerdict,
  ).toBe("matched");
  expect((await check("qoder/auto", [{ id: "qwen4-max", prob: 0.9, score: 2 }])).claimVerdict).toBe(
    "out-of-bank",
  );

  // Strict no-version-bleed and no-arbitrary-suffix-stripping checks.
  expect(
    (await check("gpt-6.2-astra", [{ id: "gpt-6.3-astra", prob: 0.95, score: 2 }])).claimVerdict,
  ).toBe("out-of-bank");
  expect(
    (await check("gpt-5.6-luna", [{ id: "gpt-6-luna", prob: 0.95, score: 2 }])).claimVerdict,
  ).toBe("out-of-bank");
  expect(
    (await check("claude-opus-5-5", [{ id: "claude-opus-5.6", prob: 0.95, score: 2 }]))
      .claimVerdict,
  ).toBe("out-of-bank");
  expect(
    (await check("qwen-3-2048", [{ id: "qwen-3-4096", prob: 0.95, score: 2 }])).claimVerdict,
  ).toBe("out-of-bank");
});

it("loads the bank through an HTTP proxy and reports bytes and completed parts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "avionics-dubias-proxy-"));
  const fixture = createDubiasFixtureBundle();
  const destinations: string[] = [];
  const origin = createServer((req, res) => {
    if (req.url === "/data/bundle.json") res.end(fixture.bundleBytes);
    else if (req.url === `/data/chunks/${fixture.chunkName}`) res.end(fixture.chunkBytes);
    else res.writeHead(404).end();
  });
  const proxy = createServer();
  await new Promise<void>((ready) => origin.listen(0, "127.0.0.1", ready));
  const originPort = (origin.address() as AddressInfo).port;
  proxy.on("connect", (req, socket, head) => {
    destinations.push(req.url ?? "");
    const tunnel = connect(originPort, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      tunnel.write(head);
      tunnel.pipe(socket).pipe(tunnel);
    });
    tunnel.on("error", () => socket.destroy());
    socket.on("error", () => tunnel.destroy());
    socket.on("close", () => tunnel.destroy());
  });
  try {
    await new Promise<void>((ready) => proxy.listen(0, "127.0.0.1", ready));
    const { port } = proxy.address() as AddressInfo;
    const store = new DubiasDetectorStore({
      cachePath: join(dir, "lmfpd-data.bin"),
      sources: "http://fingerprint-bank.invalid/data/",
      proxy: () => ({ url: `http://127.0.0.1:${port}` }),
    });
    const frames: import("../src").SyncProgress[] = [];
    expect(await store.sync({ onProgress: (frame) => frames.push(frame) })).toMatchObject({
      source: "http://fingerprint-bank.invalid/data/",
      updated: true,
    });
    expect(destinations).toContain("fingerprint-bank.invalid:80");
    expect(frames).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ phase: "checking", source: "http://fingerprint-bank.invalid" }),
        expect.objectContaining({
          phase: "downloading",
          completedParts: 1,
          totalParts: 1,
          downloadedBytes: fixture.chunkBytes.length,
        }),
        expect.objectContaining({ phase: "verifying" }),
      ]),
    );
  } finally {
    proxy.closeAllConnections();
    await new Promise<void>((done) => proxy.close(() => done()));
    origin.closeAllConnections();
    await new Promise<void>((done) => origin.close(() => done()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
