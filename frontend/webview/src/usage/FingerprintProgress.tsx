import { useEffect, useState } from "react";
import type { FingerprintProgress } from "yoke-wire/protocol/usage";
import { t, type MessageKey } from "../i18n";
import type { ReceivedFingerprintProgress } from "./useModelUsage";

type Probe = Extract<FingerprintProgress, { kind: "probe" }>;
type Sync = Extract<FingerprintProgress, { kind: "sync" }>;

const probePhases = {
  "loading-bank": "fingerprintLoadingBank",
  running: "fingerprintRunning",
  analyzing: "fingerprintAnalyzing",
} satisfies Record<Probe["phase"], MessageKey>;
const syncPhases = {
  checking: "fingerprintSyncChecking",
  downloading: "fingerprintSyncDownloading",
  verifying: "fingerprintSyncVerifying",
} satisfies Record<Sync["phase"], MessageKey>;
const sampleStates = {
  queued: "fingerprintSampleQueued",
  starting: "fingerprintSampleStarting",
  thinking: "fingerprintSampleThinking",
  streaming: "fingerprintSampleStreaming",
  completed: "fingerprintSampleCompleted",
  failed: "fingerprintSampleFailed",
  timeout: "fingerprintSampleTimedOut",
  cancelled: "fingerprintSampleCancelled",
} satisfies Record<Probe["samples"][number]["state"], MessageKey>;

export function FingerprintProgressView({
  kind,
  progress,
}: {
  kind: "probe" | "sync";
  progress?: ReceivedFingerprintProgress;
}) {
  const [startedAt] = useState(() => performance.now());
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setElapsed(performance.now() - startedAt), 1_000);
    return () => clearInterval(timer);
  }, [startedAt]);
  const remoteElapsed = progress
    ? progress.elapsedMs + Math.max(0, startedAt + elapsed - progress.receivedAt)
    : 0;
  const probe = progress?.kind === "probe" ? progress : undefined;
  const sync = progress?.kind === "sync" ? progress : undefined;
  const label =
    kind === "sync"
      ? t(sync ? syncPhases[sync.phase] : "fingerprintSyncing")
      : t(probe ? probePhases[probe.phase] : "fingerprintRunning");
  let value: number | undefined;
  if (probe?.phase === "loading-bank") value = 4;
  if (probe?.phase === "running") {
    const generated = probe.samples.reduce((sum, sample) => {
      if (sample.state === "completed" || !sample.expectedCount) return sum;
      const fraction = Math.min(1, sample.parsedNumbers / sample.expectedCount);
      return sum + (sample.state === "queued" ? 0 : 0.08 + 0.82 * fraction);
    }, 0);
    value = 8 + (84 * (probe.completed + generated)) / probe.total;
  }
  if (probe?.phase === "analyzing" || sync?.phase === "verifying") value = 96;
  if (sync?.phase === "downloading" && sync.totalParts)
    value = 8 + (84 * sync.completedParts) / sync.totalParts;

  return (
    <div className="fingerprint-progress">
      <div className="usage-line">
        <span role="status">{label}</span>
        <small>
          {t("fingerprintElapsed", {
            seconds: Math.floor(Math.max(elapsed, remoteElapsed) / 1_000),
          })}
        </small>
      </div>
      <progress aria-label={label} max={100} value={value} />
      {probe && probe.samples.length > 0 && (
        <ul className="usage-fingerprint-dims">
          {probe.samples.map((sample) => (
            <li key={sample.index}>
              {t("fingerprintSampleRow", {
                index: sample.index,
                state: t(sampleStates[sample.state]),
              })}
              {sample.expectedCount > 0 && (
                <>
                  {" "}
                  ·{" "}
                  {t("fingerprintSampleCount", {
                    parsed: sample.parsedNumbers,
                    expected: sample.expectedCount,
                  })}
                </>
              )}
              {sample.elapsedMs > 0 && (
                <>
                  {" "}
                  · {t("fingerprintElapsed", { seconds: (sample.elapsedMs / 1_000).toFixed(1) })}
                </>
              )}
              {sample.detail && <small className="usage-note">{sample.detail}</small>}
            </li>
          ))}
        </ul>
      )}
      {sync?.source && (
        <small className="usage-note">{t("fingerprintSyncSource", { source: sync.source })}</small>
      )}
      {sync && sync.totalParts > 0 && (
        <small className="usage-note">
          {t("fingerprintSyncAmount", {
            completed: sync.completedParts,
            total: sync.totalParts,
            mb: (sync.downloadedBytes / 1_000_000).toFixed(1),
          })}
        </small>
      )}
    </div>
  );
}
