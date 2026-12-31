import { useEffect, useState } from "react";
import { formatResetTime } from "../format";
import { t, useLocale } from "../i18n";
import { Icon } from "../ui/icons";
import { accountName, quotaSelection, type Limit, type UsageProps } from "./quota";
import { ModelFingerprint } from "./ModelFingerprint";
import { TokenTrend } from "./TokenTrend";
import "./usage.css";

const percentage = (limit: Limit) => Math.round(limit.utilization * 100);
const windowName = (limit: Limit) => (limit.period === "Credits" ? t("credits") : limit.period);

export function UsageIcon(props: UsageProps) {
  useLocale();
  const { online, current, limits } = quotaSelection(props);
  const matching = limits.filter((l) => l.entry === current);
  const limit = matching.find((l) => l.period === "5h") ?? matching[0];
  const angle = limit ? (limit.utilization - 0.5) * 224 : 0;
  const label = !online
    ? t("offline4")
    : limit
      ? t("usageGauge", {
          account: accountName(limit.entry),
          window: windowName(limit),
          percent: percentage(limit) + "%",
        })
      : t("noQuotaDataAvailable");
  return (
    <svg
      className="usage-gauge"
      role="img"
      aria-label={label}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.1"
    >
      <title>{label}</title>
      <path d="M2.4 12.45a6.4 6.4 0 1 1 11.2 0Q13.3 13 12.6 13H3.4q-.7 0-1-.55Z" />
      <path d="M4.13 6.25l.68.47M8 4.22v.88M11.87 6.25l-.68.47" />
      {online && limit ? (
        <>
          <path d="M8 9.41V6.14" transform={`rotate(${angle} 8 9.41)`} />
          <circle cx="8" cy="9.41" r=".92" stroke="none" fill="currentColor" />
        </>
      ) : (
        <path d="M6.6 9.5h2.8" />
      )}
    </svg>
  );
}

function WindowMeter({ limit, now }: { limit: Limit; now: number }) {
  const { entry, period, utilization, resetAt } = limit;
  const credits = period === "Credits" && entry.credits;
  const amount = credits
    ? t("creditsRemaining", { remaining: credits.remaining, total: credits.total })
    : percentage(limit) + "%";
  return (
    <div className="usage-window">
      <div className="usage-line">
        <span>{windowName(limit)}</span>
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
          data-tone={utilization >= 0.95 ? "critical" : utilization >= 0.8 ? "warning" : undefined}
        >
          {amount}
        </span>
      </div>
      <div className="usage-track">
        <div style={{ width: percentage(limit) + "%" }} />
      </div>
    </div>
  );
}
type Quota = ReturnType<typeof quotaSelection>;
function QuotaWindows({ quota, now }: { quota: Quota; now: number }) {
  const { entries, current, online, limits } = quota;
  const [selected, setSelected] = useState<Limit["entry"]>();
  const chosen =
    (selected && entries.find((e) => e.label === selected.label && e.source === selected.source)) ??
    current;
  const visible = limits.filter((l) => l.entry === chosen);
  const order = { "5h": 0, "7d": 1, Credits: 2 };
  return (
    <>
      {!online && <small>{t("offlineLastKnownUsage")}</small>}
      {!!entries.length && (
        <div className="usage-line">
          {entries.length === 1 && current ? (
            <strong>{accountName(current)}</strong>
          ) : (
            <select
              className="usage-select"
              aria-label={t("usageAccount")}
              value={chosen ? entries.indexOf(chosen) : -1}
              onChange={(e) => setSelected(entries[e.target.selectedIndex - (current ? 0 : 1)])}
            >
              {!current && <option value={-1}>{t("usageMissing")}</option>}
              {entries.map((entry, i) => (
                <option value={i} key={i}>
                  {accountName(entry)}
                </option>
              ))}
            </select>
          )}
          <small>{t("usageUsed")}</small>
        </div>
      )}
      {visible.length ? (
        visible
          .sort((a, b) => order[a.period] - order[b.period])
          .map((l) => <WindowMeter key={l.period} limit={l} now={now} />)
      ) : (
        <small>{t("noQuotaDataAvailable")}</small>
      )}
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
      <section>
        <QuotaWindows
          key={JSON.stringify([
            session.device?.id,
            session.activeWs?.id,
            agent?.id,
            agent?.model,
            agent?.account,
          ])}
          quota={quota}
          now={now}
        />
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
