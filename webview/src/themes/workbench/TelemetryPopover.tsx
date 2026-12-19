import { useRef } from "react";
import type { ThemeProps } from "../../appearance";
import { useTransient } from "../../core/navigation";
import { formatBytes, formatResetTime } from "../../format";
import type { DeviceMetrics } from "../../state/useServer";
import { useDialogKeys, useOverlayDismiss } from "../../workspace/dialogs";
import { WbIcon } from "./icons";

export function TelemetryPopover({
  controllers: { tree, takeSnapshot },
  server,
  metrics,
  deviceName,
  online,
  onClose,
}: ThemeProps & {
  metrics?: DeviceMetrics;
  deviceName: string;
  online: boolean;
  onClose: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const overlay = useOverlayDismiss(onClose);
  useTransient(onClose);
  useDialogKeys(close, onClose);
  return (
    <div className="wb-telemetry-backdrop" {...overlay}>
      <section
        className="wb-telemetry"
        role="dialog"
        aria-label="Telemetry and quotas"
        aria-modal="true"
      >
        <header className="wb-telemetry-head">
          <span className="wb-dot" data-tone={online ? "online" : "offline"} />
          <strong className="wb-clip" title={deviceName}>
            {deviceName}
          </strong>
          <span className="wb-telemetry-cpu">
            {metrics ? `CPU ${Math.round(metrics.cpuUsage)}%` : online ? "Online" : "Offline"}
          </span>
          <button
            ref={close}
            type="button"
            className="wb-mini-button"
            aria-label="Close telemetry"
            onClick={onClose}
          >
            <WbIcon name="close" size={13} />
          </button>
        </header>
        {metrics && metrics.memTotal > 0 && (
          <div className="wb-telemetry-memory">
            <span>Memory</span>
            <span>
              {formatBytes(metrics.memUsed)} / {formatBytes(metrics.memTotal)}
            </span>
          </div>
        )}
        {tree.limits.length > 0 && (
          <div className="wb-quota-list">
            {tree.limits.map((limit, index) => {
              const pct = Math.round(limit.utilization * 100);
              const amount = limit.credits
                ? `${limit.credits.remaining} / ${limit.credits.total} left`
                : `${pct}%`;
              const reset =
                limit.resetAt === undefined
                  ? undefined
                  : `Resets ${formatResetTime(limit.resetAt)}`;
              const label = `${limit.account} · ${limit.period}`;
              return (
                <div className="wb-quota" key={`${limit.key}:${index}`}>
                  <div className="wb-quota-label">
                    <span>{label}</span>
                    <span>
                      {amount}
                      {reset && ` · ${reset}`}
                    </span>
                  </div>
                  <div
                    className="wb-quota-track"
                    role="meter"
                    aria-label={label}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.max(0, Math.min(100, pct))}
                    aria-valuetext={amount}
                  >
                    <span style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {tree.accounts.length > 0 && (
          <label className="wb-telemetry-account">
            <span>Account</span>
            <select
              className="ui-select"
              title="Default account for agents on this device"
              value={tree.defaultAccount ?? ""}
              disabled={!online}
              onChange={(e) => tree.selectAccount(e.target.value || null)}
            >
              <option value="">local</option>
              {tree.accounts.map((account) => (
                <option key={account} value={account}>
                  {account}
                </option>
              ))}
            </select>
          </label>
        )}
        <footer className="wb-telemetry-actions">
          <button
            type="button"
            className="btn-flat"
            disabled={!server.initialized}
            onClick={() => {
              onClose();
              tree.onReplayDemo();
            }}
          >
            <WbIcon name="play" size={13} />
            Replay
          </button>
          <button
            type="button"
            className="btn-flat"
            onClick={() => {
              onClose();
              takeSnapshot();
            }}
          >
            <WbIcon name="copy" size={13} />
            Snapshot
          </button>
        </footer>
      </section>
    </div>
  );
}
