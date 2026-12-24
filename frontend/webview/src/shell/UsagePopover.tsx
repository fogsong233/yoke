import { formatBytes, formatResetTime } from "../format";
import { WbIcon } from "../themes/workbench/icons";
import { Popover } from "../ui/overlays";
import type { ShellProps } from "./types";

export function UsagePopover({
  anchor,
  onClose,
  server,
  controllers: { tree, session },
}: ShellProps & { anchor: HTMLElement; onClose: () => void }) {
  const online = server.connected && !session.missingDevice && session.device?.connected !== false;
  const local = server.systemStatus;
  const metrics = online
    ? session.device?.type === "remote"
      ? session.device.metrics
      : local && "cpuUsage" in local
        ? local
        : session.device?.metrics
    : undefined;
  return (
    <Popover anchor={anchor} onClose={onClose} label="Usage" className="usage-popover">
      <header className="usage-header">
        <strong>Usage</strong>
        <span className="explorer-label" title={session.deviceName}>
          {session.deviceName}
        </span>
        <button type="button" className="shell-icon" aria-label="Close usage" onClick={onClose}>
          <WbIcon name="close" size={14} />
        </button>
      </header>
      {metrics && (
        <div className="usage-details">
          <span>CPU {Math.round(metrics.cpuUsage)}%</span>
          {metrics.memTotal > 0 && (
            <span>
              {formatBytes(metrics.memUsed)} / {formatBytes(metrics.memTotal)}
            </span>
          )}
        </div>
      )}
      {tree.limits.map((limit) => {
        const pct = Math.max(0, Math.min(100, Math.round(limit.utilization * 100)));
        const amount = limit.credits
          ? `${limit.credits.remaining} / ${limit.credits.total} left`
          : `${pct}%`;
        const label = `${limit.account} · ${limit.period}`;
        return (
          <div key={limit.key} className="usage-quota">
            <div>
              <span>{label}</span>
              <span>{amount}</span>
            </div>
            <div
              className="usage-track"
              role="meter"
              aria-label={label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              aria-valuetext={amount}
            >
              <span style={{ width: pct + "%" }} />
            </div>
            {limit.resetAt !== undefined && <small>Resets {formatResetTime(limit.resetAt)}</small>}
          </div>
        );
      })}
      {!tree.limits.length && <p className="explorer-note">No quota data available</p>}
      {tree.accounts.length > 0 && (
        <label className="usage-account">
          <span>Default account</span>
          <select
            disabled={!online}
            value={tree.defaultAccount ?? ""}
            onChange={(e) => tree.selectAccount(e.target.value || null)}
          >
            <option value="">Local</option>
            {tree.accounts.map((account) => (
              <option key={account} value={account}>
                {account}
              </option>
            ))}
          </select>
        </label>
      )}
    </Popover>
  );
}
