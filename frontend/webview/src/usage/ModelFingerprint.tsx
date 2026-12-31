import type {
  FingerprintTarget,
  FingerprintUpdate,
  ProbeOutcome,
  ProbeReport,
} from "yoke-wire/protocol/usage";
import type { UsageClient } from "../state/usage-client";
import { t, useLocale, type MessageKey } from "../i18n";
import { Icon } from "../ui/icons";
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
const dimensions = {
  "model-id": "fingerprintModelId",
  "usage-shape": "fingerprintUsageShape",
  stop: "fingerprintStop",
  reasoning: "fingerprintReasoning",
  "output-bound": "fingerprintOutputBound",
  "exact-reply": "fingerprintExactReply",
} satisfies Record<ProbeReport["dimensions"][number]["dimension"], MessageKey>;
const checks = {
  match: "fingerprintMatch",
  mismatch: "fingerprintMismatch",
  unavailable: "fingerprintUnavailable",
} satisfies Record<ProbeReport["dimensions"][number]["status"], MessageKey>;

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
  const { available, passive, probe, detect, cancel } = useModelFingerprint(client, target, model);
  const report = typeof probe === "object" && probe.status === "completed" ? probe.report : null;
  const passiveState = states[passive?.evidence.status ?? "unchecked"];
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
        {probe === "running" ? (
          <button type="button" onClick={cancel}>
            {t("fingerprintCancel")}
          </button>
        ) : (
          <button type="button" onClick={detect} disabled={!available}>
            {t("fingerprintDetect")}
          </button>
        )}
      </div>
      <small className="usage-note">{t("fingerprintProbeBudget")}</small>
      <div role="status" className="usage-fingerprint-status">
        {probe === "running" && t("fingerprintRunning")}
        {probe && probe !== "running" && probe.status !== "completed" && t(failures[probe.status])}
        {report && (
          <>
            <p className="usage-truncate" title={`${report.endpoint} · ${report.model}`}>
              {report.endpoint} · {report.model}
            </p>
            <p>
              {t(states[report.evidence.status])} ·{" "}
              {t(
                report.confidence === "moderate"
                  ? "fingerprintModerateConfidence"
                  : "fingerprintLowConfidence",
              )}
            </p>
            <ul className="usage-fingerprint-dims">
              {report.dimensions.map(({ dimension, status }) => (
                <li key={dimension}>
                  {t(dimensions[dimension])} · {t(checks[status])}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
