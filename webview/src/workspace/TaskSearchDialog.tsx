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
        aria-label="Allow task search"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="dialog-title">Allow task search</div>
        <p className="dialog-body">
          One search next turn, valid for up to 5 minutes. Devices return relative paths, sizes and
          dates only.
        </p>
        <p className="task-search-note">
          Leaving this conversation or disconnecting revokes access.
        </p>
        <label className="dialog-field">
          <span>Agent</span>
          <select ref={agentRef} value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="" disabled>
              Select an agent
            </option>
            {agentId && !agent && (
              <option value={agentId} disabled>
                {agentId} · unavailable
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
                  {host?.connected ? "" : " · unavailable"}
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
                      ? "Clear selection"
                      : shares.length
                        ? "Select a folder"
                        : "No shared folders"}
                  </option>
                  {pick && stale && (
                    <option value={pick.share} disabled>
                      {pick.share} · unavailable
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
        {rows.length === 0 && <p role="status">No online devices.</p>}
        {rows.length > 0 && !hosts.some((h) => h.connected && h.shares?.length) && (
          <p className="task-search-note" role="status">
            No shared folders on online devices. To enable search, add a read-only folder under{" "}
            <code>node.shares</code> in that device’s <code>config.toml</code>.
          </p>
        )}
        {pickedCount > 4 && <p role="status">Pick at most four devices.</p>}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={!valid}>
            Allow once
          </button>
        </div>
      </form>
    </div>
  );
}
