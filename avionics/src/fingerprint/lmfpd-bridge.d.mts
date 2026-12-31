/** Matches published `lmfpd-sdk@0.4.0` declarations. */
export interface Output {
  text: string;
  expected_count: number;
}

export interface Challenge {
  id: string;
  expected_count: number;
  prompt: string;
}

export type Api = "responses" | "chat_completions" | "messages" | "gemini";
export type ServiceTier = "flex" | "default" | "fast" | "ultrafast";

export interface DetectConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  api?: Api;
  effort?: string;
  serviceTier?: ServiceTier;
  stream?: boolean;
  strict?: boolean;
  count?: number;
  parallel?: number;
  timeout?: number;
}

export interface AnalysisResult {
  model: string;
  display_name: string;
  family: string;
  family_name: string;
  score: number;
  probability: number | null;
}

export interface Diagnostic {
  index: number;
  parsed_numbers: number;
  minimum_numbers: number;
  accepted: boolean;
  raw_out_of_range_count: number;
}

export interface Analysis {
  decision: "scored" | "partial" | "unscorable" | "not_model";
  prediction: string;
  prediction_name: string;
  family_prediction: string;
  family_prediction_name: string;
  results: AnalysisResult[];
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
  used_outputs: number;
  diagnostics: Diagnostic[];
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

export interface Sample {
  state: "complete" | "truncated" | "failed" | "cancelled" | "queued" | "waiting" | "streaming";
  text: string;
  raw_text: string;
  count: number;
  expected_count: number;
  first_byte_ms: number | null;
  response_model: string | null;
  response_id: string | null;
  error: string | null;
}

export interface DetectOptions {
  signal?: AbortSignal;
  onSample?: (index: number, sample: Sample) => void;
}

export interface DetectResult {
  challenges: Challenge[];
  samples: Sample[];
  analysis: Analysis | null;
  error: string | null;
}

export interface LoadOptions {
  source?: string | readonly string[];
  cache?: string;
  ttl?: number;
}

export declare class Detector {
  readonly builtAt: string;
  private constructor();
  analyze(outputs: Output[], options?: { strict?: boolean }): Analysis;
  detect(config: DetectConfig, options?: DetectOptions): Promise<DetectResult>;
}

export interface LmfpdModule {
  readonly DEFAULT_DATA_URLS: readonly string[];
  loadDetector(options?: LoadOptions): Promise<Detector>;
  generateChallenges(count?: number): Challenge[];
  parseNumbers(text: string): number[];
  buildRequest(
    config: DetectConfig,
    prompt: string,
  ):
    | { url: string; headers: Record<string, string>; body: Record<string, unknown> }
    | { error: string };
  requestSample(config: DetectConfig, challenge: Challenge): Promise<Sample>;
}

export declare function loadLmfpd(): Promise<LmfpdModule>;
