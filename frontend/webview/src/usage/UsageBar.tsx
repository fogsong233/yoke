import { t as uiText, useLocale } from "../i18n";
import { useEffect, useState } from "react";
import { formatBytes, formatResetTime } from "../format";
import { Icon } from "../ui/icons";
import { Popover } from "../ui/overlays";
import { deviceUsage, type Limit, type UsageProps } from "./quota";
import "./usage.css";

const providers = { claude: "Claude", codex: "Codex", agy: "agy", qoder: "Qoder CN" };

function accountName({ entry }: Limit) {
  const provider = providers[entry.source ?? "claude"];
  if (!entry.label) return provider;
  return !entry.source || entry.source === "claude" || entry.source === "agy"
    ? `${provider} · ${entry.label}`
    : entry.label;
}

function tone(fraction: number) {
  return fraction >= 0.95 ? "critical" : fraction >= 0.8 ? "warning" : undefined;
}

function percent(fraction: number) {
  return `${Math.round(fraction * 100)}%`;
}

function Track({ fraction }: { fraction: number }) {
  return (
    <span className="usage-track">
      <span style={{ width: percent(fraction) }} />
    </span>
  );
}

function Reading({
  label,
  fraction,
  amount,
}: {
  label: string;
  fraction: number;
  amount?: string;
}) {
  return (
    <span
      className="usage-reading"
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(fraction * 100)}
      aria-valuetext={amount}
      data-tone={tone(fraction)}
    >
      {amount ?? percent(fraction)}
      <Track fraction={fraction} />
    </span>
  );
}

function Limits({ limits }: { limits: readonly Limit[] }) {
  useLocale();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="usage-limits">
      {limits.map((limit) => {
        const { entry, period, utilization, resetAt } = limit;
        const credits = period === "Credits" && entry.credits;
        const account = accountName(limit);
        return (
          <div key={JSON.stringify([entry.source, entry.label, period])} className="usage-window">
            <span className="usage-ellipsis" title={account}>
              {account}
            </span>
            <span className="usage-period">
              {period === "Credits" ? uiText("credits") : period}
            </span>
            <Reading
              label={`${account} · ${period}`}
              fraction={utilization}
              amount={
                credits
                  ? uiText("creditsRemaining", {
                      remaining: credits.remaining,
                      total: credits.total,
                    })
                  : undefined
              }
            />
            {resetAt != null && Number.isFinite(resetAt) && (
              <small>
                {uiText("resets") + " "}
                {formatResetTime(resetAt, now)}
              </small>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function UsageBar(props: UsageProps) {
  useLocale();
  const { session, server } = props;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { online, metrics, summary, limits, accounts, defaultAccount } = deviceUsage(props);
  const cpu = metrics && Number.isFinite(metrics.cpuUsage) ? metrics.cpuUsage / 100 : undefined;
  const ram = metrics && metrics.memTotal > 0 ? metrics.memUsed / metrics.memTotal : undefined;
  const close = () => setAnchor(null);
  return (
    <>
      <div className="usage-strip">
        <button
          type="button"
          className="usage-toggle"
          aria-label={uiText("usage")}
          aria-expanded={!!anchor}
          aria-haspopup="dialog"
          title={session.deviceName}
          onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
        >
          {summary.length ? (
            <span className="usage-summary">
              {summary.map((limit) => (
                <span
                  key={limit.period === "Credits" ? uiText("credits") : limit.period}
                  data-tone={tone(limit.utilization)}
                  title={`${accountName(limit)} · ${limit.period} · ${percent(limit.utilization)}`}
                >
                  {limit.period === "Credits" ? uiText("credits") : limit.period}
                  <Track fraction={limit.utilization} />
                </span>
              ))}
            </span>
          ) : (
            <span className="usage-ellipsis">{online ? uiText("usage") : uiText("offline4")}</span>
          )}
          {cpu !== undefined && (
            <span className="usage-stat" title="CPU">
              <svg aria-hidden="true" viewBox="0 0 16 16">
                <rect x="3" y="3" width="10" height="10" rx="2" />
                <path d="M6 6h4v4H6zM6 1v2m4-2v2M6 13v2m4-2v2M1 6h2m-2 4h2m10-4h2m-2 4h2" />
              </svg>
              {percent(cpu)}
            </span>
          )}
          {ram !== undefined && (
            <span className="usage-stat" title="RAM">
              <svg aria-hidden="true" viewBox="0 0 16 16">
                <path d="M1 4h14v8H1zM1 10h14M4 6v2m4-2v2m4-2v2" />
              </svg>
              {percent(ram)}
            </span>
          )}
          <Icon name="chevronDown" size={13} />
        </button>
      </div>
      {anchor && (
        <Popover
          anchor={anchor}
          above
          label={uiText("usage")}
          className="usage-details"
          onClose={close}
        >
          <div className="usage-heading">
            <strong>{uiText("usage")}</strong>
            <span className="usage-ellipsis" title={session.deviceName}>
              {session.deviceName}
            </span>
            <button type="button" aria-label={uiText("closeUsage")} onClick={close}>
              <Icon name="close" size={15} />
            </button>
          </div>
          {!online && <div className="usage-info">{uiText("offlineLastKnownUsage")}</div>}
          {metrics && (
            <div className="usage-metrics">
              {cpu !== undefined && (
                <div>
                  CPU
                  <Reading label="CPU" fraction={cpu} />
                </div>
              )}
              {ram !== undefined && (
                <div>
                  RAM
                  <Reading
                    label="RAM"
                    fraction={ram}
                    amount={`${formatBytes(metrics.memUsed)} / ${formatBytes(metrics.memTotal)}`}
                  />
                </div>
              )}
            </div>
          )}
          {limits.length ? (
            <Limits limits={limits} />
          ) : (
            <div className="usage-info">{uiText("noQuotaDataAvailable")}</div>
          )}
          {accounts.length > 0 && (
            <label className="usage-account">
              {uiText("defaultAccount")}
              <select
                disabled={!online}
                value={defaultAccount ?? ""}
                onChange={(event) =>
                  server.setDefaultAccount(event.target.value || null, session.device?.id)
                }
              >
                <option value="">{uiText("local")}</option>
                {accounts.map((account) => (
                  <option key={account} value={account}>
                    {account}
                  </option>
                ))}
              </select>
            </label>
          )}
        </Popover>
      )}
    </>
  );
}
