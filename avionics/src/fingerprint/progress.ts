import type { DubiasChallenge } from "./dubias";

export type ProbeSampleState =
  | "queued"
  | "starting"
  | "thinking"
  | "streaming"
  | "completed"
  | "failed"
  | "timeout"
  | "cancelled";

interface ProbeSample {
  readonly index: number;
  readonly state: ProbeSampleState;
  readonly parsedNumbers: number;
  readonly expectedCount: number;
  readonly elapsedMs: number;
  readonly detail?: string;
}

export interface ProbeProgress {
  readonly kind: "probe";
  readonly phase: "loading-bank" | "running" | "analyzing";
  readonly completed: number;
  readonly total: number;
  readonly elapsedMs: number;
  readonly samples: ProbeSample[];
}

export interface SyncProgress {
  readonly kind: "sync";
  readonly phase: "checking" | "downloading" | "verifying";
  readonly source?: string;
  readonly completedParts: number;
  readonly totalParts: number;
  readonly downloadedBytes: number;
  readonly elapsedMs: number;
}

export const PROBE_BUDGET_MS = 180_000;
export const SAMPLE_BUDGET_MS = 110_000;
export const PROGRESS_INTERVAL_MS = 250;

export function throttledProgress<T>(signal: AbortSignal, notify?: (value: T) => void) {
  let lastSent = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let next: T | undefined;
  const dispose = () => {
    clearTimeout(timer);
    timer = undefined;
    next = undefined;
  };
  const flush = () => {
    const value = next;
    dispose();
    if (value === undefined || signal.aborted) return;
    lastSent = performance.now();
    try {
      notify?.(value);
    } catch {
      // Progress observers cannot fail a probe or its cleanup.
    }
  };
  const publish = (value: T, immediate: boolean) => {
    if (!notify || signal.aborted) return;
    next = value;
    const remaining = PROGRESS_INTERVAL_MS - (performance.now() - lastSent);
    if (immediate || remaining <= 0) flush();
    else timer ??= setTimeout(flush, Math.ceil(remaining));
  };
  return { publish, dispose };
}

export function createProbeProgress(
  total: number,
  signal: AbortSignal,
  onProgress?: (progress: ProbeProgress) => void,
) {
  const startedAt = performance.now();
  let samples: ProbeSample[] = [];
  const sender = throttledProgress(signal, onProgress);
  const emit = (phase: ProbeProgress["phase"], immediate = true) => {
    sender.publish(
      {
        kind: "probe",
        phase,
        elapsedMs: Math.floor(performance.now() - startedAt),
        completed: samples.filter(({ state }) => state === "completed").length,
        total: phase === "loading-bank" ? total : samples.length,
        samples: [...samples],
      },
      immediate,
    );
  };
  return {
    emit,
    dispose: sender.dispose,
    expireQueued() {
      samples = samples.map((sample) =>
        sample.state === "queued" ? { ...sample, state: "timeout" } : sample,
      );
    },
    queue(challenges: readonly Pick<DubiasChallenge, "expected_count">[]) {
      samples = challenges.map(({ expected_count }, index) => ({
        index: index + 1,
        state: "queued",
        expectedCount: expected_count,
        parsedNumbers: 0,
        elapsedMs: 0,
      }));
      emit("running");
    },
    sample(index: number) {
      const start = performance.now();
      return (state: ProbeSampleState, parsedNumbers?: number, detail?: string) => {
        const previous = samples[index];
        samples[index] = {
          ...previous,
          state,
          elapsedMs: Math.floor(performance.now() - start),
          parsedNumbers: parsedNumbers ?? previous.parsedNumbers,
          ...(detail && { detail }),
        };
        emit("running", state !== previous.state);
      };
    },
  };
}

export async function runProbeSamples<T>(
  count: number,
  parallel: number | undefined,
  scope: AbortSignal,
  run: (index: number, signal: AbortSignal) => Promise<T>,
): Promise<(T | undefined)[]> {
  const concurrency = Number.isFinite(parallel) ? Math.trunc(parallel!) : 3;
  const results: (T | undefined)[] = Array.from({ length: count });
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(count, concurrency)) }, async () => {
      while (!scope.aborted && next < count) {
        const index = next++;
        const sample = AbortSignal.any([scope, AbortSignal.timeout(SAMPLE_BUDGET_MS)]);
        results[index] = await run(index, sample);
      }
    }),
  );
  return results;
}
