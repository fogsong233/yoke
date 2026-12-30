import { t as uiText, useLocale } from "../i18n";
import { useState, useSyncExternalStore } from "react";
import type { HostInfo, Workspace } from "../state/useServer";
import { latestTransfer, subscribeTransfers } from "../state/peerStatus";
import { formatRunTime, formatSize } from "../format";
import { Surface } from "../ui/Surface";

export type PeerWorkspace = Pick<Workspace, "id" | "name" | "hostId">;

const routes = {
  get direct() {
    return uiText("p2pDirect");
  },
  get relay() {
    return uiText("turnRelay");
  },
  get server() {
    return uiText("viaServer");
  },
};

const failures = {
  get turn() {
    return uiText("directConnectionFailedTurnIsNotConfigured");
  },
  get peer() {
    return uiText("noWebrtcConnectionCheckTheDeviceAnd");
  },
  get incomplete() {
    return uiText("theWebrtcConnectionOpenedButTheTransfer");
  },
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
  useLocale();
  const [choice, setChoice] = useState(activeId);
  const workspace =
    workspaces.find((w) => w.id === choice) ?? (!choice ? workspaces[0] : undefined);
  const device = hosts.find((h) => h.id === workspace?.hostId);
  const online = !!(connected && device?.connected);
  const supported = typeof RTCPeerConnection !== "undefined";
  const last = useSyncExternalStore(subscribeTransfers, () => latestTransfer(workspace?.id ?? ""));
  if (!workspaces.length)
    return <p className="dialog-body">{uiText("openAWorkspaceToCheckItsConnection")}</p>;
  return (
    <div className="peer-panel">
      <label className="dialog-field">
        <span>{uiText("workspace")}</span>
        <select value={workspace?.id ?? ""} onChange={(e) => setChoice(e.target.value)}>
          {!workspace && (
            <option value="" disabled>
              {uiText("selectWorkspace")}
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
              {online ? uiText("nodeOnline") : uiText("nodeOffline")}
            </span>
          </div>
          {!supported && (
            <p className="dialog-body">{uiText("webrtcIsUnavailableInThisBrowser")}</p>
          )}
          <Surface className="peer-summary">
            <div className="peer-device">
              <strong>{uiText("lastTransfer")}</strong>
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
                  <dt>{uiText("route")}</dt>
                  <dd>{routes[last.route]}</dd>
                </div>
                <div>
                  <dt>{uiText(last.direction === "Download" ? "download" : "upload")}</dt>
                  <dd>{formatSize(last.size)}</dd>
                </div>
                {last.rtt !== undefined && (
                  <div>
                    <dt>{uiText("roundTrip")}</dt>
                    <dd>
                      {last.rtt < 1 ? uiText("label1Ms") : Math.round(last.rtt) + uiText("ms")}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>{uiText("totalTime")}</dt>
                  <dd>{formatRunTime(last.duration)}</dd>
                </div>
                <div>
                  <dt>{uiText("averageSpeed")}</dt>
                  <dd>
                    {last.size
                      ? formatSize(Math.round((last.size * 1000) / last.duration)) + "/s"
                      : "—"}
                  </dd>
                </div>
              </dl>
            ) : (
              <p>{uiText("noTransfersInThisTabYetOpen")}</p>
            )}
          </Surface>
        </>
      )}
    </div>
  );
}
