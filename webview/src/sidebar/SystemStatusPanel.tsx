import { useLayoutEffect, useRef, type ReactNode } from "react";
import { ThemeIcon } from "../ui/widgets";
import { formatBytes, formatResetTime } from "../format";
import type { DeviceMetrics, SystemStatus } from "../state/useServer";

function quotaBarColor(pct: number): string {
  if (pct >= 80) return "var(--error)";
  if (pct >= 50) return "var(--warning)";
  return "var(--accent)";
}

// Unroll both halves of the ring outwards. Width comes from the live CSS
// transition, so a second tap or a resize needs no animation restart.
function usagePath(width: number, full: number) {
  const progress = Math.max(0, Math.min(1, (width - 26) / Math.max(1, full - 26)));
  if (Math.round(width) >= full && full > 26) return `M3 14H${width - 3}`;
  const angle = Math.PI * (1 - progress);
  const reach = 10 * Math.sin(angle);
  const inset = 3 + (angle > Math.PI / 2 ? 10 : reach);
  const rise = 5 * (1 - Math.cos(angle));
  return `M${inset - reach} ${14 + rise} A10 10 0 0 1 ${inset} ${14 - rise} H${width - inset} A10 10 0 0 1 ${width - inset + reach} ${14 + rise}`;
}

function UsageRing({ value }: { value: number }) {
  const pct = Math.max(0, Math.min(value, 100));
  const svg = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const el = svg.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      const full = el.parentElement?.clientWidth;
      if (!full || !width) return;
      const d = usagePath(width, full);
      el.setAttribute("viewBox", `0 0 ${width} 28`);
      for (const path of el.querySelectorAll("path")) path.setAttribute("d", d);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const ring = usagePath(26, 26);
  return (
    <span className="usage-track">
      <svg
        ref={svg}
        aria-hidden="true"
        className="usage-ring"
        width={26}
        height={28}
        viewBox="0 0 26 28"
        fill="none"
        strokeWidth={4}
        strokeLinecap="round"
      >
        <path d={ring} stroke="var(--rule)" />
        <path
          d={ring}
          stroke={quotaBarColor(pct)}
          pathLength={100}
          strokeDasharray={`${pct} 100`}
          opacity={pct ? 1 : 0}
        />
      </svg>
    </span>
  );
}

function orderedLimits(quota: SystemStatus["quota"]) {
  return quota
    .map((q) => {
      const account =
        q.label || (q.source === "codex" ? "Codex" : q.source === "agy" ? "agy" : "Claude");
      return (
        [
          ["5h", q.fiveHour],
          ["7d", q.sevenDay],
        ] as const
      ).flatMap(([period, limit]) =>
        limit
          ? [
              {
                key: `${q.source}-${account}-${period}`,
                account,
                period,
                utilization: limit.utilization,
                resetAt: limit.resetsAt,
              },
            ]
          : [],
      );
    })
    .filter((group) => group.length > 0)
    .sort(([a], [b]) =>
      a.period === b.period ? b.utilization - a.utilization : a.period === "5h" ? -1 : 1,
    )
    .flat();
}

type Limit = ReturnType<typeof orderedLimits>[number];

function LimitLabel({ limit }: { limit: Limit }) {
  return (
    <>
      <span className="usage-label status-label" title={`${limit.account} ${limit.period}`}>
        <span>{limit.account}</span> {limit.period}
      </span>
      <span className="status-reset">Resets {formatResetTime(limit.resetAt)}</span>
    </>
  );
}

export type SidebarStatus =
  SystemStatus | { metrics?: DeviceMetrics; quota: SystemStatus["quota"] };

function UsageSummary({
  fixed,
  status,
  memPct,
  peak,
}: {
  status: DeviceMetrics | null;
  memPct: number;
  peak?: Limit;
  fixed: boolean;
}) {
  const used = status ? formatBytes(status.memUsed) : "";
  const total = status ? formatBytes(status.memTotal) : "";
  const shared = used.slice(-3) === total.slice(-3);
  const Heading = fixed ? "div" : "summary";
  return (
    <Heading className="usage-heading" title={fixed ? undefined : "Usage and accounts"}>
      {!status && !peak ? (
        <span>Accounts</span>
      ) : (
        <span
          className="usage-plot"
          data-pair={!peak || undefined}
          data-device={!status || undefined}
        >
          {status && (
            <>
              <span className="usage-stat">
                <UsageRing value={status.cpuUsage} />
                <span className="usage-label status-label">CPU</span>
                <strong className="status-pct">{status.cpuUsage}%</strong>
              </span>
              <span className="usage-stat usage-mem">
                <UsageRing value={memPct} />
                <span className="usage-label status-label">Mem</span>
                <span className="usage-memory" title={`${used} / ${total}`}>
                  {shared ? used.slice(0, -3) : used} / {total}
                </span>
                <strong className="status-pct">{memPct}%</strong>
              </span>
            </>
          )}
          {peak && (
            <span
              className="usage-stat usage-peak"
              title={`Highest ${peak.period} usage for ${peak.account}`}
            >
              <UsageRing value={Math.round(100 * peak.utilization)} />
              <LimitLabel limit={peak} />
              <strong className="status-pct">{Math.round(100 * peak.utilization)}%</strong>
            </span>
          )}
        </span>
      )}
      {!fixed && (
        <span className="usage-toggle">
          <ThemeIcon name="expand_more" />
        </span>
      )}
    </Heading>
  );
}

function LimitRow({ limit }: { limit: Limit }) {
  const pct = Math.round(100 * limit.utilization);
  return (
    <div className="status-item" data-long={limit.account.length > 9 || undefined}>
      <LimitLabel limit={limit} />
      <span className="status-bar">
        <span
          className="status-bar-fill"
          style={{ width: `${pct}%`, background: quotaBarColor(pct) }}
        />
      </span>
      <span className="status-pct">{pct}%</span>
    </div>
  );
}

function StatusBar({
  label,
  pct,
  extra,
  resetAt,
}: {
  label: string;
  pct: number;
  extra?: string;
  resetAt?: number;
}) {
  return (
    <div className="status-item" data-long={label.length > 12 || undefined}>
      <span className="status-label">{label}</span>
      <span className="status-value">
        <span className="status-bar">
          <span
            className="status-bar-fill"
            style={{ width: `${pct}%`, background: quotaBarColor(pct) }}
          />
        </span>
        <span className="status-pct">
          {extra ?? `${pct}%`}
          {resetAt !== undefined && (
            <>
              {" "}
              · <span className="status-reset">{formatResetTime(resetAt)}</span>
            </>
          )}
        </span>
      </span>
    </div>
  );
}

export function SystemStatusPanel({
  status: reported,
  accounts,
  defaultAccount,
  onSetDefault,
  tools,
  fixedUsage = false,
}: {
  fixedUsage?: boolean;
  tools?: ReactNode;
  status: SidebarStatus;
  accounts: string[];
  defaultAccount: string | null;
  onSetDefault: (account: string | null) => void;
}) {
  const status = "cpuUsage" in reported ? reported : (reported.metrics ?? null);
  const memPct =
    status && status.memTotal > 0 ? Math.round((status.memUsed / status.memTotal) * 100) : 0;

  const quota = reported.quota ?? [];
  const accountRow = accounts.length > 0 && (
    <div className="default-account-row">
      <span>Account</span>
      <select
        title="Account used by agents without an explicit one"
        aria-label="Account"
        value={defaultAccount ?? ""}
        onChange={(e) => onSetDefault(e.target.value || null)}
      >
        <option value="">local</option>
        {accounts.map((a) => (
          <option key={a} value={a}>
            {a}
          </option>
        ))}
      </select>
    </div>
  );
  if (tools) {
    const [peak, ...remaining] = orderedLimits(quota);
    const Panel = fixedUsage ? "section" : "details";
    return (
      <Panel className="drawer-usage" aria-label={fixedUsage ? "Usage and accounts" : undefined}>
        <UsageSummary fixed={fixedUsage} status={status} memPct={memPct} peak={peak} />
        <div className="usage-details">
          <div className="usage-scroll">
            {remaining.length > 0 && (
              <div className="system-status-grid">
                {remaining.map((limit) => (
                  <LimitRow key={limit.key} limit={limit} />
                ))}
              </div>
            )}
            {accountRow}
          </div>
          {tools}
        </div>
      </Panel>
    );
  }
  return (
    <div className="system-status-panel">
      {accountRow}
      <div className="system-status-grid">
        {status && (
          <>
            <StatusBar label="CPU" pct={status.cpuUsage} />
            <StatusBar
              label="Mem"
              pct={memPct}
              extra={`${formatBytes(status.memUsed)} / ${formatBytes(status.memTotal)}`}
            />
          </>
        )}
        {quota.flatMap((q) => {
          // One Claude login is "Opus"; several go by their account names.
          // Codex and agy's pools by theirs.
          const isClaude = (e: typeof q) =>
            (e.source ?? "claude") === "claude" && e.label !== "Codex";
          const claude = quota.filter(isClaude).length;
          const tag = !isClaude(q) || claude > 1 ? q.label : "Opus";
          const items = [];
          if (q.fiveHour) {
            const pct = Math.round(q.fiveHour.utilization * 100);
            items.push(
              <StatusBar
                key={`${q.label}-5h`}
                label={`${tag} 5h`}
                pct={pct}
                resetAt={q.fiveHour.resetsAt}
              />,
            );
          }
          if (q.sevenDay) {
            const pct = Math.round(q.sevenDay.utilization * 100);
            items.push(
              <StatusBar
                key={`${q.label}-7d`}
                label={`${tag} 7d`}
                pct={pct}
                resetAt={q.sevenDay.resetsAt}
              />,
            );
          }
          return items;
        })}
      </div>
    </div>
  );
}
