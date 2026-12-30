import { t as uiText, useLocale } from "../i18n";
import { deviceLabel } from "../core/device-label";
import { useEffect, useRef, useState } from "react";
import { useDialogKeys, useOverlayDismiss } from "./dialogs";
import type { HostInfo } from "../state/useServer";
import "./task-search.css";

export function TaskSearchDialog({
  hosts,
  agents,
  onGrant,
  initial,
  onClose,
}: {
  hosts: readonly HostInfo[];
  agents: readonly { id: string; name: string }[];
  initial?: {
    agentId: string;
    targets: readonly { device: string; share: string; version: string }[];
  };
  onGrant: (agentId: string, targets: { device: string; share: string; version: string }[]) => void;
  onClose: () => void;
}) {
  useLocale();
  const agentRef = useRef<HTMLSelectElement>(null);
  useDialogKeys(agentRef, onClose);
  const overlay = useOverlayDismiss(onClose);
  const [agentId, setAgentId] = useState(initial?.agentId ?? "");
  const [picks, setPicks] = useState<Record<string, { share: string; version: string }>>(() =>
    Object.fromEntries(initial?.targets.map((t) => [t.device, t]) ?? []),
  );

  useEffect(() => {
    if (!agentId && agents.length === 1) setAgentId(agents[0].id);
  }, [agentId, agents]);

  const agent = agents.find((a) => a.id === agentId);
  const agentName = (a: { id: string; name: string }) =>
    agents.some((o) => o.id !== a.id && o.name === a.name) ? `${a.name} (${a.id})` : a.name;
  const rows: { deviceId: string; host: HostInfo | undefined }[] = [
    ...hosts.filter((h) => h.connected).map((h) => ({ deviceId: h.id, host: h })),
    ...Object.keys(picks)
      .filter((id) => !hosts.some((h) => h.id === id && h.connected))
      .map((id) => ({ deviceId: id, host: hosts.find((h) => h.id === id) })),
  ];
  const targets = rows.flatMap(({ deviceId, host }) => {
    const pick = picks[deviceId];
    if (!pick) return [];
    const share = host?.shares?.find((s) => s.id === pick.share);
    return share && host?.connected && share.version === pick.version
      ? [{ device: deviceId, share: share.id, version: share.version }]
      : [];
  });
  const pickedCount = Object.keys(picks).length;
  const valid = !!agent && pickedCount > 0 && pickedCount <= 4 && targets.length === pickedCount;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || !agent) return;
    onGrant(agent.id, targets);
  };

  return (
    <div className="dialog-overlay" {...overlay}>
      <form
        className="dialog dialog-task-search"
        role="dialog"
        aria-modal="true"
        aria-label={uiText("allowTaskSearch")}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="dialog-title">{uiText("allowTaskSearch")}</div>
        <p className="dialog-body">{uiText("oneSearchNextTurnValidForUp")}</p>
        <p className="task-search-note">
          {uiText("leavingThisConversationOrDisconnectingRevokesAccess")}
        </p>
        <label className="dialog-field">
          <span>{uiText("agent")}</span>
          <select ref={agentRef} value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="" disabled>
              {uiText("selectAnAgent")}
            </option>
            {agentId && !agent && (
              <option value={agentId} disabled>
                {agentId}
                {" " + uiText("unavailable2")}
              </option>
            )}
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {agentName(a)}
              </option>
            ))}
          </select>
        </label>
        <div className="task-search-hosts">
          {rows.map(({ deviceId, host }) => {
            const shares = host?.shares ?? [];
            const pick = picks[deviceId];
            const current = pick && shares.find((s) => s.id === pick.share);
            const stale = !!pick && (!current || current.version !== pick.version);
            const options = pick && stale ? shares.filter((s) => s.id !== pick.share) : shares;
            return (
              <label key={deviceId} className="dialog-field task-search-host">
                <span>
                  {host ? deviceLabel(host, hosts) : deviceId}
                  {host?.connected ? "" : uiText("unavailable")}
                </span>
                <select
                  value={pick ? pick.share : ""}
                  onChange={(e) =>
                    setPicks((c) => {
                      const next = { ...c };
                      const share = shares.find((s) => s.id === e.target.value);
                      if (!share) delete next[deviceId];
                      else next[deviceId] = { share: share.id, version: share.version };
                      return next;
                    })
                  }
                >
                  <option value="" disabled={!pick}>
                    {pick
                      ? uiText("clearSelection")
                      : shares.length
                        ? uiText("selectAFolder")
                        : uiText("noSharedFolders")}
                  </option>
                  {pick && stale && (
                    <option value={pick.share} disabled>
                      {pick.share}
                      {" " + uiText("unavailable2")}
                    </option>
                  )}
                  {options.map((s) => (
                    <option key={s.id} value={s.id} disabled={!host?.connected}>
                      {deviceLabel(s, shares)}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
        </div>
        {rows.length === 0 && <p role="status">{uiText("noOnlineDevices")}</p>}
        {rows.length > 0 && !hosts.some((h) => h.connected && h.shares?.length) && (
          <p className="task-search-note" role="status">
            {uiText("noSharedFoldersOnOnlineDevicesTo")} <code>node.shares</code>
            {" " + uiText("inThatDeviceS") + " "}
            <code>config.toml</code>.
          </p>
        )}
        {pickedCount > 4 && <p role="status">{uiText("pickAtMostFourDevices")}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            {uiText("cancel")}
          </button>
          <button type="submit" className="btn-primary" disabled={!valid}>
            {uiText("allowOnce")}
          </button>
        </div>
      </form>
    </div>
  );
}
