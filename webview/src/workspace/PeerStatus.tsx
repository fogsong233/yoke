import { useState, useSyncExternalStore } from "react";
import type { HostInfo, Workspace } from "../state/useServer";
import { latestTransfer, subscribeTransfers } from "../state/peerStatus";
import { formatRunTime, formatSize } from "../format";
import { Surface } from "../ui/Surface";

export type PeerWorkspace = Pick<Workspace, "id" | "name" | "hostId">;

const routes = { direct: "P2P direct", relay: "TURN relay", server: "Via server" };

const failures = {
  turn: "Direct connection failed. TURN is not configured.",
  peer: "No WebRTC connection. Check the device and try again.",
  incomplete: "The WebRTC connection opened, but the transfer did not finish.",
};
export function PeerStatus({
  workspaces,
  activeId,
  hosts,
  connected,
}: {
  workspaces: PeerWorkspace[];
  activeId?: string;
  hosts: HostInfo[];
  connected: boolean;
}) {
  const [choice, setChoice] = useState(activeId);
  const workspace =
    workspaces.find((w) => w.id === choice) ?? (!choice ? workspaces[0] : undefined);
  const device = hosts.find((h) => h.id === workspace?.hostId);
  const online = !!(connected && device?.connected);
  const supported = typeof RTCPeerConnection !== "undefined";
  const last = useSyncExternalStore(subscribeTransfers, () => latestTransfer(workspace?.id ?? ""));
  if (!workspaces.length)
    return <p className="dialog-body">Open a workspace to check its connection.</p>;
  return (
    <div className="peer-panel">
      <label className="dialog-field">
        <span>Workspace</span>
        <select value={workspace?.id ?? ""} onChange={(e) => setChoice(e.target.value)}>
          {!workspace && (
            <option value="" disabled>
              Select workspace
            </option>
          )}
          {workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name} · {hosts.find((h) => h.id === w.hostId)?.label ?? w.hostId}
            </option>
          ))}
        </select>
      </label>
      {workspace && (
        <>
          <div className="peer-device">
            <span>{device?.label ?? workspace.hostId}</span>
            <span className="peer-state" data-online={online}>
              {online ? "Node online" : "Node offline"}
            </span>
          </div>
          {!supported && <p className="dialog-body">WebRTC is unavailable in this browser.</p>}
          <Surface className="peer-summary">
            <div className="peer-device">
              <strong>Last transfer</strong>
              {last && (
                <time dateTime={new Date(last.at).toISOString()}>
                  {new Date(last.at).toLocaleTimeString()}
                </time>
              )}
            </div>
            {last && "failure" in last ? (
              <p role="status">{failures[last.failure]}</p>
            ) : last ? (
              <dl className="peer-values">
                <div>
                  <dt>Route</dt>
                  <dd>{routes[last.route]}</dd>
                </div>
                <div>
                  <dt>{last.direction}</dt>
                  <dd>{formatSize(last.size)}</dd>
                </div>
                {last.rtt !== undefined && (
                  <div>
                    <dt>Round trip</dt>
                    <dd>{last.rtt < 1 ? "<1 ms" : Math.round(last.rtt) + " ms"}</dd>
                  </div>
                )}
                <div>
                  <dt>Total time</dt>
                  <dd>{formatRunTime(last.duration)}</dd>
                </div>
                <div>
                  <dt>Average speed</dt>
                  <dd>
                    {last.size
                      ? formatSize(Math.round((last.size * 1000) / last.duration)) + "/s"
                      : "—"}
                  </dd>
                </div>
              </dl>
            ) : (
              <p>No transfers in this tab yet. Open Files, select a file and choose Download.</p>
            )}
          </Surface>
        </>
      )}
    </div>
  );
}
