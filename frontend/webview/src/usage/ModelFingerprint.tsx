import type {
  DubiasAnalysisSummary,
  DubiasClaimVerdict,
  FingerprintAnomaly,
  FingerprintRoute,
  FingerprintSyncOutcome,
  FingerprintTarget,
  FingerprintUpdate,
  ProbeOutcome,
  ProbeReport,
} from "yoke-wire/protocol/usage";
import type { UsageClient } from "../state/usage-client";
import { t, useLocale, type MessageKey } from "../i18n";
import { Icon } from "../ui/icons";
import { FingerprintProgressView } from "./FingerprintProgress";
import { useModelFingerprint } from "./useModelUsage";

const states = {
  consistent: "fingerprintConsistent",
  mismatch: "fingerprintMismatch",
  inconclusive: "fingerprintInconclusive",
  unchecked: "fingerprintUnchecked",
} satisfies Record<FingerprintUpdate["evidence"]["status"], MessageKey>;
const failures = {
  unsupported: "fingerprintUnsupported",
  cancelled: "fingerprintCancelled",
  timeout: "fingerprintTimeout",
  busy: "fingerprintBusy",
  "rate-limited": "fingerprintRateLimited",
  offline: "fingerprintOffline",
  failed: "fingerprintFailed",
  forbidden: "fingerprintForbidden",
  "model-changed": "fingerprintModelChanged",
} satisfies Record<Exclude<ProbeOutcome["status"], "completed">, MessageKey>;
const syncFailures = {
  unsupported: "fingerprintSyncUnsupported",
  cancelled: "fingerprintSyncCancelled",
  timeout: "fingerprintSyncTimeout",
  busy: "fingerprintSyncBusy",
  offline: "fingerprintOffline",
  failed: "fingerprintSyncFailed",
  forbidden: "fingerprintSyncForbidden",
} satisfies Record<Exclude<FingerprintSyncOutcome["status"], "synced">, MessageKey>;
const dimensions = {
  "model-id": "fingerprintModelId",
  "usage-shape": "fingerprintUsageShape",
  stop: "fingerprintStop",
  reasoning: "fingerprintReasoning",
  "output-bound": "fingerprintOutputBound",
  "exact-reply": "fingerprintExactReply",
  "route-origin": "fingerprintRouteOrigin",
  "think-markup": "fingerprintThinkMarkup",
  "signature-validation": "fingerprintSignatureValidation",
  "sequence-yield": "fingerprintSequenceYield",
  "dubias-ranking": "fingerprintDubiasRanking",
  "dubias-sequence": "fingerprintDubiasSequence",
  "dubias-replay": "fingerprintDubiasReplay",
} satisfies Record<ProbeReport["dimensions"][number]["dimension"], MessageKey>;
const checks = {
  match: "fingerprintMatch",
  mismatch: "fingerprintDimensionMismatch",
  unavailable: "fingerprintUnavailable",
} satisfies Record<ProbeReport["dimensions"][number]["status"], MessageKey>;
const confidences = {
  low: "fingerprintLowConfidence",
  moderate: "fingerprintModerateConfidence",
  high: "fingerprintHighConfidence",
} satisfies Record<ProbeReport["confidence"], MessageKey>;
const routeKinds = {
  default: "fingerprintRouteDefault",
  "custom-endpoint": "fingerprintRouteCustom",
  proxied: "fingerprintRouteProxied",
  "custom-and-proxied": "fingerprintRouteCustomAndProxied",
} satisfies Record<FingerprintRoute["kind"], MessageKey>;
const anomalyKeys = {
  "inline-think-markup": "fingerprintAnomalyInlineThink",
  "missing-thinking-signature": "fingerprintAnomalyMissingSignature",
  "model-id-mismatch": "fingerprintAnomalyModelMismatch",
} satisfies Record<FingerprintAnomaly, MessageKey>;
const verdictKeys = {
  matched: "fingerprintDubiasVerdictMatched",
  "matched-low-confidence": "fingerprintDubiasVerdictMatchedLow",
  mismatched: "fingerprintDubiasVerdictMismatched",
  "mismatched-low-confidence": "fingerprintDubiasVerdictMismatchedLow",
  "partial-match": "fingerprintDubiasVerdictPartialMatch",
  "partial-mismatch": "fingerprintDubiasVerdictPartialMismatch",
  "out-of-bank": "fingerprintDubiasVerdictOutOfBank",
  replay: "fingerprintDubiasVerdictReplay",
  "not-model": "fingerprintDubiasVerdictNotModel",
  unscorable: "fingerprintDubiasVerdictUnscorable",
} satisfies Record<DubiasClaimVerdict, MessageKey>;

function formatRoute(route: FingerprintRoute): string {
  const parts = [t(routeKinds[route.kind])];
  if (route.endpointOrigin) parts.push(route.endpointOrigin);
  if (route.reportedProvider) parts.push(route.reportedProvider);
  return parts.join(" · ");
}

function formatBuildDate(builtAt: string): string {
  const parsed = Date.parse(builtAt);
  if (!Number.isFinite(parsed)) return builtAt;
  return new Date(parsed).toISOString().slice(0, 10);
}

function formatProb(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function candidateRow(candidate: DubiasAnalysisSummary["candidates"][number]): string {
  if (candidate.probability !== null) {
    return t("fingerprintCandidateRowProb", {
      model: candidate.displayName,
      score: candidate.score.toFixed(3),
      prob: formatProb(candidate.probability),
    });
  }
  return t("fingerprintCandidateRow", {
    model: candidate.displayName,
    score: candidate.score.toFixed(3),
  });
}

export function ModelFingerprint({
  client,
  target,
  model,
  modelLabel,
}: {
  client: UsageClient;
  target: FingerprintTarget;
  model: string;
  modelLabel?: string;
}) {
  useLocale();
  const {
    available,
    passive,
    probe,
    syncState,
    probeProgress,
    syncProgress,
    detect,
    syncBank,
    cancel,
    cancelSync,
  } = useModelFingerprint(client, target, model);
  const report = typeof probe === "object" && probe.status === "completed" ? probe.report : null;
  const passiveState = states[passive?.evidence.status ?? "unchecked"];
  const passiveRoute = passive?.evidence.route;
  const showPassiveRoute =
    passiveRoute && (passiveRoute.kind !== "default" || Boolean(passiveRoute.reportedProvider));
  const passiveAnomalies = passive?.evidence.anomalies ?? [];
  const dubias = report?.dubias;
  const activeRoute = report?.route ?? report?.evidence.route;
  const showActiveRoute =
    activeRoute && (activeRoute.kind !== "default" || Boolean(activeRoute.reportedProvider));
  const activeAnomalies = report?.evidence.anomalies ?? [];
  const effectiveMode =
    report && (report.mode ?? (/^https?:\/\//i.test(report.endpoint) ? "endpoint" : undefined));
  const isSyncing = syncState === "syncing";
  return (
    <section aria-label={t("fingerprintLabel")}>
      <div className="usage-line">
        <strong>{t("fingerprintLabel")}</strong>
        <small className="usage-truncate" title={model}>
          {modelLabel ?? model}
        </small>
      </div>
      <div className="usage-line usage-probe">
        <Icon name="shield" size={15} />
        <span className="usage-truncate">{t(passiveState)}</span>
      </div>
      <div className="usage-probe" style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
        {probe === "running" ? (
          <button type="button" onClick={cancel}>
            {t("fingerprintCancel")}
          </button>
        ) : isSyncing ? (
          <button type="button" onClick={cancelSync}>
            {t("fingerprintSyncCancel")}
          </button>
        ) : (
          <>
            <button type="button" onClick={syncBank} disabled={!available}>
              {t("fingerprintSync")}
            </button>
            <button type="button" onClick={detect} disabled={!available}>
              {t("fingerprintDetect")}
            </button>
          </>
        )}
      </div>
      {isSyncing && <FingerprintProgressView kind="sync" progress={syncProgress} />}
      {syncState && syncState !== "syncing" && (
        <small className="usage-note" role="status">
          {syncState.status === "synced"
            ? t(syncState.updated ? "fingerprintSyncUpdated" : "fingerprintSyncUpToDate", {
                count: syncState.modelCount,
                builtAt: formatBuildDate(syncState.builtAt),
              })
            : t(syncFailures[syncState.status])}
          {syncState.status !== "synced" && syncState.detail && (
            <span className="fingerprint-detail">{syncState.detail}</span>
          )}
        </small>
      )}
      {showPassiveRoute && (
        <small className="usage-note usage-truncate" title={formatRoute(passiveRoute)}>
          {t("fingerprintRouteLabel", { value: formatRoute(passiveRoute) })}
        </small>
      )}
      {passiveAnomalies.length > 0 && (
        <div className="usage-fingerprint-status">
          <ul className="usage-fingerprint-dims">
            {passiveAnomalies.map((code) => (
              <li key={code}>{t("fingerprintAnomalyLabel", { value: t(anomalyKeys[code]) })}</li>
            ))}
          </ul>
        </div>
      )}
      <small className="usage-note">{t("fingerprintProbeBudget")}</small>
      <div className="usage-fingerprint-status">
        {probe === "running" && <FingerprintProgressView kind="probe" progress={probeProgress} />}
        {probe && probe !== "running" && (
          <p role="status">
            {probe.status !== "completed" && t(failures[probe.status])}
            {report && (
              <>
                {t(states[report.evidence.status])}
                {" · "}
                {t(confidences[report.confidence])}
              </>
            )}
          </p>
        )}
        {probe && probe !== "running" && probe.status !== "completed" && probe.detail && (
          <small className="usage-note fingerprint-detail">{probe.detail}</small>
        )}
        {report && (
          <>
            <p
              className="usage-truncate"
              title={`${
                effectiveMode
                  ? `${t(
                      effectiveMode === "endpoint"
                        ? "fingerprintModeEndpoint"
                        : "fingerprintModeHarness",
                    )} · `
                  : ""
              }${report.endpoint} · ${report.model}`}
            >
              {effectiveMode && (
                <>
                  {t(
                    effectiveMode === "endpoint"
                      ? "fingerprintModeEndpoint"
                      : "fingerprintModeHarness",
                  )}
                  {" · "}
                </>
              )}
              {report.endpoint}
              {" · "}
              {report.model}
            </p>
            {showActiveRoute && (
              <p className="usage-truncate" title={formatRoute(activeRoute)}>
                {t("fingerprintRouteLabel", { value: formatRoute(activeRoute) })}
              </p>
            )}
            {activeAnomalies.length > 0 && (
              <ul className="usage-fingerprint-dims">
                {activeAnomalies.map((code) => (
                  <li key={code}>
                    {t("fingerprintAnomalyLabel", { value: t(anomalyKeys[code]) })}
                  </li>
                ))}
              </ul>
            )}
            {dubias && (
              <>
                <p role="status" style={{ overflowWrap: "anywhere" }}>
                  {t(verdictKeys[dubias.claimVerdict])}
                  {(dubias.predictionName || dubias.prediction) && (
                    <>
                      {" · "}
                      {(() => {
                        const predModel = dubias.predictionName || dubias.prediction;
                        const predFamily = dubias.familyPredictionName || dubias.familyPrediction;
                        if (dubias.probability !== null) {
                          return predFamily
                            ? t("fingerprintDubiasPredictionProb", {
                                model: predModel,
                                family: predFamily,
                                prob: formatProb(dubias.probability),
                              })
                            : t("fingerprintDubiasPredictionProbNoFamily", {
                                model: predModel,
                                prob: formatProb(dubias.probability),
                              });
                        }
                        return predFamily
                          ? t("fingerprintDubiasPrediction", {
                              model: predModel,
                              family: predFamily,
                            })
                          : t("fingerprintDubiasPredictionNoFamily", {
                              model: predModel,
                            });
                      })()}
                    </>
                  )}
                </p>
                <p style={{ overflowWrap: "anywhere" }}>
                  {t("fingerprintDubiasSamples", {
                    used: dubias.usedOutputs,
                    total: dubias.totalChallenges,
                    models: dubias.bankModelCount,
                    builtAt: formatBuildDate(dubias.builtAt),
                  })}
                </p>
                {dubias.replayDetected && (
                  <p role="status" style={{ overflowWrap: "anywhere" }}>
                    {t("fingerprintDubiasReplayWarning")}
                  </p>
                )}
                {dubias.anomalousSamples && dubias.anomalousSamples.length > 0 && (
                  <p role="status" style={{ overflowWrap: "anywhere" }}>
                    {t("fingerprintDubiasAnomalousWarning", {
                      samples: dubias.anomalousSamples.join(", "),
                    })}
                  </p>
                )}
                {dubias.claimVerdict === "out-of-bank" && (
                  <p role="status" style={{ overflowWrap: "anywhere" }}>
                    {t("fingerprintDubiasOutOfBankNote")}
                  </p>
                )}
                {dubias.candidates.length > 0 && (
                  <>
                    <p>{t("fingerprintTopCandidates")}</p>
                    <ul className="usage-fingerprint-dims">
                      {dubias.candidates.map((candidate) => {
                        const row = candidateRow(candidate);
                        return (
                          <li key={candidate.model} className="usage-truncate" title={row}>
                            {row}
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </>
            )}
            <ul className="usage-fingerprint-dims">
              {report.dimensions.map(({ dimension, status }) => (
                <li key={dimension}>
                  {t(dimensions[dimension])}
                  {" · "}
                  {t(checks[status])}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
