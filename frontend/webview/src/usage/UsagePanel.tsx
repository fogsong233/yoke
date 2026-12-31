import { useEffect, useState } from "react";
import { formatResetTime } from "../format";
import { t, useLocale } from "../i18n";
import { Icon } from "../ui/icons";
import { accountName, quotaSelection, type Limit, type UsageProps } from "./quota";
import { ModelFingerprint } from "./ModelFingerprint";
import { TokenTrend } from "./TokenTrend";
import "./usage.css";

const percentage = (limit: Limit) => Math.round(limit.utilization * 100);
const used = (limit: Limit) => t("quotaUtilization", { percent: percentage(limit) + "%" });
const windowName = (limit: Limit) =>
  limit.kind === "credits" ? t("credits") : (limit.period ?? t("quotaWindow"));
const tone = (limit: Limit) =>
  limit.utilization >= 0.95 ? "critical" : limit.utilization >= 0.8 ? "warning" : undefined;

export function UsageIcon(props: UsageProps) {
  useLocale();
  const { online, currentLimit: limit, inferred } = quotaSelection(props);
  const label = limit
    ? [
        t("usageGauge", {
          account: accountName(limit.entry),
          window: windowName(limit),
          usage: used(limit),
        }),
        inferred && t("quotaEstimatedPool"),
        !online && t("offlineLastKnownUsage"),
      ]
        .filter(Boolean)
        .join(" · ")
    : t(online ? "noQuotaDataAvailable" : "offline4");
  return (
    <svg
      className="usage-gauge"
      role="img"
      aria-label={label}
      data-tone={limit && tone(limit)}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
    >
      <title>{label}</title>
      <circle
        cx="8"
        cy="8"
        r="6"
        stroke="currentColor"
        strokeWidth="2.5"
        opacity={limit ? 0.3 : 0.55}
        strokeDasharray={limit ? undefined : "2 2"}
      />
      {limit && (
        <circle
          cx="8"
          cy="8"
          r="6"
          pathLength="100"
          stroke="currentColor"
          strokeWidth="2.5"
          transform="rotate(-90 8 8)"
          strokeDasharray={`${limit.utilization * 100} 100`}
        />
      )}
      {limit && tone(limit) && <circle cx="8" cy="8" r="1.4" fill="currentColor" />}
    </svg>
  );
}

function WindowMeter({ limit, now }: { limit: Limit; now: number }) {
  const { entry, kind, utilization, resetAt } = limit;
  const credits = kind === "credits" && entry.credits;
  const amount = credits
    ? t("creditsRemaining", { remaining: credits.remaining, total: credits.total })
    : used(limit);
  return (
    <div className="usage-window" data-tone={tone(limit)}>
      <div className="usage-line">
        <span className="usage-window-name">{windowName(limit)}</span>
        {resetAt != null && Number.isFinite(resetAt) && (
          <small>
            {t("resets")} {formatResetTime(resetAt, now)}
          </small>
        )}
        <span
          role="meter"
          aria-label={accountName(entry) + " · " + windowName(limit)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percentage(limit)}
          aria-valuetext={amount}
          data-tone={tone(limit)}
        >
          {amount}
        </span>
      </div>
      <div className="usage-track">
        <div style={{ width: utilization * 100 + "%" }} />
      </div>
    </div>
  );
}

type Quota = ReturnType<typeof quotaSelection>;
function QuotaWindows({ quota, now }: { quota: Quota; now: number }) {
  const { entries, current, online, limits, inferred } = quota;
  const visible = current ? [current, ...entries.filter((entry) => entry !== current)] : entries;
  return (
    <>
      {!online && <small>{t("offlineLastKnownUsage")}</small>}
      {visible.length === 0 && <small>{t("noQuotaDataAvailable")}</small>}
      {visible.map((entry) => {
        const name = accountName(entry);
        const windows = limits.filter((limit) => limit.entry === entry);
        return (
          <div
            className="usage-pool"
            key={JSON.stringify([entry.source, entry.id ?? entry.label])}
            data-current={(entry === current && !!quota.agent) || undefined}
            role="group"
            aria-label={name}
          >
            <div className="usage-line usage-pool-title">
              <strong>{name}</strong>
              {entry === current && quota.agent && (
                <small>{t(inferred ? "quotaEstimatedPool" : "quotaCurrentPool")}</small>
              )}
            </div>
            {windows.length ? (
              windows.map((limit, index) => (
                <WindowMeter key={limit.id ?? index} limit={limit} now={now} />
              ))
            ) : (
              <small>{t("noQuotaDataAvailable")}</small>
            )}
          </div>
        );
      })}
    </>
  );
}

export function UsagePanel(props: UsageProps) {
  useLocale();
  const { session, server } = props;
  const quota = quotaSelection(props);
  const { agent, accounts, online, defaultAccount } = quota;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="usage-panel" role="region" aria-label={t("usage")}>
      <section aria-label={t("usageUsed")}>
        <QuotaWindows quota={quota} now={now} />
        {!!accounts.length && (
          <label className="usage-line usage-account">
            <small>{t("defaultAccount")}</small>
            <select
              className="usage-select"
              value={defaultAccount ?? ""}
              disabled={!online}
              onChange={(e) => server.setDefaultAccount(e.target.value || null, session.device?.id)}
            >
              <option value="">{t("local")}</option>
              {accounts.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </label>
        )}
      </section>
      <TokenTrend client={server.usageClient} active={session.activeWs} />
      {session.activeWs && agent?.model ? (
        <ModelFingerprint
          client={server.usageClient}
          target={{ workspaceId: session.activeWs.id, agentId: agent.id }}
          model={agent.model}
          modelLabel={quota.model?.label ?? agent.model}
        />
      ) : (
        <section aria-label={t("fingerprintLabel")}>
          <div className="usage-line">
            <strong>{t("fingerprintLabel")}</strong>
            <small className="usage-truncate">{quota.model?.label ?? agent?.model}</small>
          </div>
          <div className="usage-line usage-probe">
            <Icon name="shield" size={15} />
            <span>{t("usageMissing")}</span>
            <button type="button" disabled>
              {t("fingerprintDetect")}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
