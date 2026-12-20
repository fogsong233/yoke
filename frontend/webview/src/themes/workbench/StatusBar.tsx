import { useSyncExternalStore } from "react";
import type { ThemeProps } from "../../appearance";
import { deviceLabel } from "../../core/device-label";
import { formatTokens } from "../../format";
import { workCount } from "../../panels/SessionTasks";
import { latestTransfer, subscribeTransfers } from "../../state/peerStatus";
import { TelemetryPopover } from "./TelemetryPopover";
import { WbIcon } from "./icons";

export function StatusBar({
  tasksOpen,
  telemetryOpen,
  onToggleTasks,
  onShowChanges,
  onShowHosts,
  onToggleTelemetry,
  ...props
}: ThemeProps & {
  tasksOpen: boolean;
  telemetryOpen: boolean;
  onToggleTasks: () => void;
  onShowChanges: () => void;
  onShowHosts: () => void;
  onToggleTelemetry: () => void;
}) {
  const {
    controllers: { tree, session, composer, inspector },
    nav,
    server,
  } = props;
  const { activeWs, device, missingDevice } = session;
  const online = server.connected && !missingDevice && (device?.connected ?? true);
  const local = server.systemStatus;
  const localMetrics = local && "cpuUsage" in local ? local : undefined;
  const deviceName =
    session.deviceName ??
    (device ? deviceLabel(device, server.hosts) : (localMetrics?.hostname ?? "Center"));
  const metrics = online
    ? device?.type === "remote"
      ? device.metrics
      : (localMetrics ?? device?.metrics)
    : undefined;
  const peak = tree.limits[0];
  const usage = [
    metrics && `CPU ${Math.round(metrics.cpuUsage)}%`,
    metrics &&
      metrics.memTotal > 0 &&
      `Mem ${Math.round((100 * metrics.memUsed) / metrics.memTotal)}%`,
    peak && `${peak.account} ${Math.round(peak.utilization * 100)}%`,
  ]
    .filter(Boolean)
    .join(" · ");
  const tasks = workCount(inspector.tasks.sessions);
  const agent = composer.targetAgent;
  const context = agent?.context;
  const workspace = activeWs && !activeWs.task ? activeWs.id : undefined;
  const transfer = useSyncExternalStore(subscribeTransfers, () =>
    workspace ? latestTransfer(workspace) : undefined,
  );
  const peer =
    transfer &&
    ("failure" in transfer
      ? "P2P failed"
      : { direct: "P2P direct", relay: "TURN relay", server: "Via server" }[transfer.route]);
  return (
    <>
      <footer className="wb-statusbar" aria-label="Status bar">
        <div className="wb-status-group">
          <button
            type="button"
            className="wb-status-item wb-status-host"
            title={`${deviceName} · ${online ? "online" : "offline"}`}
            onClick={onShowHosts}
          >
            <span className="wb-dot" data-tone={online ? "online" : "offline"} />
            <span className="wb-clip">{deviceName}</span>
          </button>
          {activeWs?.git?.branch && !activeWs.task && (
            <button
              type="button"
              className="wb-status-item wb-status-branch"
              title="Open Changes"
              onClick={onShowChanges}
            >
              <WbIcon name="branch" size={12} />
              <span className="wb-clip">
                {activeWs.git.branch}
                {activeWs.git.dirty ? "*" : ""}
              </span>
            </button>
          )}
          {workspace && (
            <button
              type="button"
              className="wb-status-item wb-status-peer"
              title="Peer-to-peer connection status"
              onClick={() => nav.patch({ settings: "P2P" })}
            >
              {online ? (peer ?? "P2P") : "P2P offline"}
            </button>
          )}
        </div>
        <div className="wb-status-group">
          {activeWs && (tasks > 0 || tasksOpen) && (
            <button
              type="button"
              className="wb-status-item"
              aria-pressed={tasksOpen}
              title="Background tasks"
              onClick={onToggleTasks}
            >
              {tasks} {tasks === 1 ? "task" : "tasks"}
            </button>
          )}
          {context && (
            <button
              type="button"
              className="wb-status-item wb-status-context"
              title={`${agent.name} context usage`}
              onClick={() => {
                if (nav.route.board) nav.patch({ board: undefined, agents: agent.id });
                else session.openAgents(agent.id);
              }}
            >
              {formatTokens(context.tokens)} / {formatTokens(context.window)}
            </button>
          )}
          <button
            type="button"
            className="wb-status-item wb-status-usage"
            aria-label="Telemetry and quotas"
            aria-haspopup="dialog"
            aria-expanded={telemetryOpen}
            title={usage || "Telemetry and quotas"}
            onClick={onToggleTelemetry}
          >
            <span className="wb-clip">{usage || "Telemetry"}</span>
          </button>
        </div>
      </footer>
      {telemetryOpen && (
        <TelemetryPopover
          {...props}
          metrics={metrics}
          online={online}
          deviceName={deviceName}
          onClose={onToggleTelemetry}
        />
      )}
    </>
  );
}
