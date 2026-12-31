import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";

export type FixtureModelId = "gpt-6.2-astra" | "gpt-6-luna" | "claude-opus-5.5";

interface FixtureModelMeta {
  readonly id: FixtureModelId;
  readonly display_name: string;
  readonly family: string;
  readonly family_name: string;
  readonly response_count: number;
  readonly low: readonly [number, number];
  readonly high: readonly [number, number];
}

export const FIXTURE_MODELS: readonly FixtureModelMeta[] = [
  {
    id: "gpt-6.2-astra",
    display_name: "gpt-6.2-astra",
    family: "gpt",
    family_name: "GPT",
    response_count: 3,
    low: [1, 59],
    high: [260, 315],
  },
  {
    id: "gpt-6-luna",
    display_name: "gpt-6-luna",
    family: "gpt",
    family_name: "GPT",
    response_count: 3,
    low: [60, 119],
    high: [316, 355],
  },
  {
    id: "claude-opus-5.5",
    display_name: "claude-opus-5.5",
    family: "claude",
    family_name: "Claude",
    response_count: 3,
    low: [120, 179],
    high: [200, 259],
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

/** Deterministic model-like sequence in disjoint value bands so Dubias scores with high confidence. */
export function generateFixtureNumbers(model: FixtureModelId, seed: number, count = 310): number[] {
  const meta = FIXTURE_MODELS.find((m) => m.id === model);
  if (!meta) throw new Error(`Unknown fixture model: ${model}`);
  const rng = mulberry32(seed);
  const values: number[] = [];
  const [lowMin, lowMax] = meta.low;
  const [highMin, highMax] = meta.high;
  for (let i = 0; i < count; i++) {
    const useLow = i % 2 === 0;
    const min = useLow ? lowMin : highMin;
    const max = useLow ? lowMax : highMax;
    values.push(min + Math.floor(rng() * (max - min + 1)));
  }
  return values;
}

export function generateFixtureReply(model: FixtureModelId, seed: number, count = 310): string {
  return generateFixtureNumbers(model, seed, count).join(", ");
}

function dot(a: readonly number[], b: readonly number[]): number {
  return a.reduce((sum, x, i) => sum + x * b[i], 0);
}

function normalize(v: readonly number[]): number[] {
  const n = Math.max(Math.sqrt(dot(v, v)), 1e-12);
  return v.map((x) => x / n);
}

function hellinger(numbers: readonly number[]): number[] {
  const counts = Array<number>(355).fill(0);
  for (const n of numbers) counts[n - 1] += 1;
  const total = numbers.length + 0.5 * 355;
  return counts.map((c) => Math.sqrt((c + 0.5) / total));
}

function orderedBlocks(numbers: readonly number[]): number[] {
  const pieces: number[] = [];
  const base = Math.floor(numbers.length / 4);
  const remainder = numbers.length % 4;
  let start = 0;
  for (let i = 0; i < 4; i++) {
    const size = base + (i < remainder ? 1 : 0);
    const chunk = numbers.slice(start, start + size);
    start += size;
    const bins = Array<number>(16).fill(0.5);
    for (const value of chunk) {
      bins[Math.min(15, Math.floor(((value - 1) / 355) * 16))] += 1;
    }
    const total = bins.reduce((s, v) => s + v, 0);
    pieces.push(...bins.map((v) => Math.sqrt(v / total)));
  }
  const digits = Array<number>(10).fill(0.5);
  for (const value of numbers) digits[value % 10] += 1;
  const total = digits.reduce((s, v) => s + v, 0);
  pieces.push(...digits.map((v) => Math.sqrt(v / total)));
  return pieces;
}

function transformBlock(
  h: readonly number[],
  o: readonly number[],
  meanH: readonly number[],
  meanO: readonly number[],
): number[] {
  const hu = normalize(h.map((x, i) => x - meanH[i])).map((x) => x * Math.sqrt(0.75));
  const ou = normalize(o.map((x, i) => x - meanO[i])).map((x) => x * Math.sqrt(0.25));
  return [...hu, ...ou];
}

function columnMean(rows: readonly (readonly number[])[]): number[] {
  return rows[0].map((_, col) => rows.reduce((sum, row) => sum + row[col], 0) / rows.length);
}

/** Matches `shared/detector-codec.ts` binary layout exactly. */
export function encodeDubiasDetector(artifact: unknown): Buffer {
  const values: number[] = [];
  const header = Buffer.from(
    JSON.stringify(artifact, (_key, value: unknown) => {
      if (typeof value === "number" && !Number.isFinite(value)) {
        throw new Error("Non-finite detector value");
      }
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
  const output = Buffer.alloc(start + values.length * 4);
  output.writeUInt32LE(header.byteLength, 0);
  header.copy(output, 4);
  const floatBuf = Buffer.alloc(4);
  values.forEach((value, i) => {
    floatBuf.writeFloatLE(value, 0);
    for (let byte = 0; byte < 4; byte++) {
      output[start + byte * values.length + i] = floatBuf[byte];
    }
  });
  return output;
}

export interface DubiasFixtureBundle {
  readonly builtAt: string;
  readonly modelCount: number;
  readonly sha256: string;
  readonly chunkName: string;
  readonly chunkBytes: Buffer;
  readonly detectorBytes: Buffer;
  readonly bankJson: string;
  readonly bundleJson: string;
  readonly bundleBytes: Buffer;
}

export function createDubiasFixtureBundle(
  options: {
    readonly builtAt?: string;
    readonly tau?: number;
    readonly baseHashSalt?: string;
  } = {},
): DubiasFixtureBundle {
  const builtAt = options.builtAt ?? "2026-12-30T05:56:00.421Z";
  const tau = options.tau ?? 4.0;
  const modelIds = FIXTURE_MODELS.map((m) => m.id);
  const protoNumbers = FIXTURE_MODELS.map((m, idx) => generateFixtureNumbers(m.id, 100 + idx, 300));
  const fullH = protoNumbers.map(hellinger);
  const fullO = protoNumbers.map(orderedBlocks);
  const headH = protoNumbers.map((nums) => hellinger(nums.slice(0, 128)));
  const headO = protoNumbers.map((nums) => orderedBlocks(nums.slice(0, 128)));

  const meanH = columnMean(fullH);
  const meanO = columnMean(fullO);
  const headMeanH = columnMean(headH);
  const headMeanO = columnMean(headO);

  const scaleH = Array<number>(355).fill(1);
  const scaleO = Array<number>(74).fill(1);
  const headVectors = FIXTURE_MODELS.map((_, i) =>
    transformBlock(headH[i], headO[i], headMeanH, headMeanO),
  );
  const fullVectors = FIXTURE_MODELS.map((_, i) =>
    transformBlock(fullH[i], fullO[i], meanH, meanO),
  );
  const hCentroids = fullH.map((row) => normalize(row.map((x, i) => x - meanH[i])));
  const oCentroids = fullO.map((row) => normalize(row.map((x, i) => x - meanO[i])));

  const baseSha = createHash("sha256")
    .update(`dubias-fixture-base:${options.baseHashSalt ?? builtAt}`)
    .digest("hex");
  const refSha = createHash("sha256").update(`dubias-fixture-ref:${builtAt}`).digest("hex");

  const artifact = {
    schema: "shared-detector-v2",
    source_run: "fixture-run",
    base_sha256: baseSha,
    source_reference_sha256: refSha,
    bank_built_at: builtAt,
    model_ids: modelIds,
    response_counts: FIXTURE_MODELS.map((m) => m.response_count),
    calibration_sha256: null,
    calibration: {
      schema: "shared-confidence-v2",
      method: "ranking-temperature",
      tau,
      binding: {
        base_sha256: baseSha,
        reference_sha256: refSha,
        model_ids: modelIds,
      },
      calibration_run: "fixture-calibration",
    },
    ranker: {
      head_params: [
        { mean: headMeanH, scale: scaleH },
        { mean: headMeanO, scale: scaleO },
      ],
      full_params: [
        { mean: meanH, scale: scaleH },
        { mean: meanO, scale: scaleO },
      ],
      lda_weights: headVectors.map((vec) => vec.map((x) => x * 4)),
      lda_bias: [0, 0, 0],
      references: fullVectors.map((vec) => [vec]),
      bank: {
        hellinger: {
          feature_mean: meanH,
          feature_scale: scaleH,
          nuisance_basis: [],
          centroids: hCentroids,
        },
        ordered_blocks: {
          feature_mean: meanO,
          feature_scale: scaleO,
          nuisance_basis: [],
          centroids: oCentroids,
          environment_centroids: [oCentroids],
        },
      },
      blend: { frequency: 1.0, positional: 0.0 },
      positional: {
        params: [
          { mean: Array<number>(355).fill(0), scale: Array<number>(355).fill(1) },
          { mean: Array<number>(74).fill(0), scale: Array<number>(74).fill(1) },
          { mean: Array<number>(102).fill(0), scale: Array<number>(102).fill(1) },
          { mean: Array<number>(220).fill(0), scale: Array<number>(220).fill(1) },
        ],
        weights: FIXTURE_MODELS.map(() => Array<number>(751).fill(0)),
        bias: [0, 0, 0],
      },
    },
  };

  const detectorBytes = encodeDubiasDetector(artifact);
  const sha256 = createHash("sha256").update(detectorBytes).digest("hex");
  const chunkBytes = zstdCompressSync(detectorBytes);
  const digest = createHash("sha256").update(chunkBytes).digest("hex").slice(0, 16);
  const chunkName = `shared_detector.bin.${digest}.0.zst`;

  const models = FIXTURE_MODELS.map(
    ({ id, display_name, family, family_name, response_count }) => ({
      id,
      display_name,
      family,
      family_name,
      response_count,
    }),
  );
  const bankJson = JSON.stringify({
    schema: "robust-number-fingerprint-bank",
    built_at: builtAt,
    models,
  });
  const bundleJson = JSON.stringify({
    schema: "lmfpd-data-v1",
    detector_schema: "shared-detector-v2",
    built_at: builtAt,
    models,
    files: {
      "shared_detector.bin": {
        parts: [chunkName],
        bytes: chunkBytes.byteLength,
        sha256,
      },
    },
  });
  return {
    builtAt,
    modelCount: models.length,
    sha256,
    chunkName,
    chunkBytes,
    detectorBytes,
    bankJson,
    bundleJson,
    bundleBytes: Buffer.from(bundleJson, "utf8"),
  };
}

export function writeDubiasFixtureDir(
  dir: string,
  options: {
    readonly builtAt?: string;
    readonly tau?: number;
    readonly baseHashSalt?: string;
  } = {},
): DubiasFixtureBundle {
  const bundle = createDubiasFixtureBundle(options);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "unified_bank.json"), bundle.bankJson, "utf8");
  writeFileSync(join(dir, "shared_detector.bin"), bundle.detectorBytes);
  return bundle;
}
