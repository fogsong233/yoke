import { t as uiText, useLocale } from "../i18n";
import { useState } from "react";
import type { Collection } from "../core/catalog";
import { deviceLabel } from "../core/device-label";
import type { Workspace, HostInfo } from "../state/useServer";
import type { StartDrag } from "../layout/useCanvas";
import { AgentGlyph } from "../workspace/avatar";
import { sessionState } from "./scope";
import { Icon } from "../ui/icons";

export function Sessions({
  group,
  hosts,
  selected,
  query,
  open,
  startDrag,
}: {
  group?: Collection;
  hosts: HostInfo[];
  selected?: string;
  query?: string;
  open: (id: string) => void;
  startDrag: StartDrag;
}) {
  useLocale();
  const [expanded, set] = useState(new Map<string, boolean>());
  if (!group) return <p className="panel-note">{uiText("selectAProjectOrStartAChat")}</p>;
  const filter = query?.trim().toLocaleLowerCase();
  const showArchived = expanded.get(group.key) ?? group.archived.some((w) => w.id === selected);
  const matches = (ws: Workspace) =>
    !filter ||
    [ws.name, ...ws.agents.map((a) => a.name)].some((value) =>
      value.toLocaleLowerCase().includes(filter),
    );
  const live = group.sessions.filter(matches);
  const archived = group.archived.filter(matches);
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const w of [...live, ...archived]) {
    if (names.has(w.name)) duplicates.add(w.name);
    names.add(w.name);
  }
  function row(ws: Workspace) {
    const agent = ws.agents.find((a) => a.isDefault) ?? ws.agents[0];
    const host = hosts.find((h) => h.id === ws.hostId);
    const device = host ? deviceLabel(host, hosts) : ws.hostId;
    const state = sessionState(ws);
    const waiting = ws.awaitsUser || !!ws.unread;
    const title = [ws.name, agent?.name, device, ws.cwd, ws.git?.branch, state]
      .filter(Boolean)
      .join(" · ");
    return (
      <button
        type="button"
        key={ws.id}
        className="session-row"
        aria-current={ws.id === selected || undefined}
        title={title}
        onPointerDown={(e) => {
          if (ws.view?.mode !== "standalone") startDrag(e, { kind: "chat", owner: ws.id });
        }}
        onClick={() => open(ws.id)}
      >
        {agent ? <AgentGlyph agent={agent} size={16} /> : <Icon name="view" />}
        <span className="clip">{ws.name}</span>
        <small>
          {duplicates.has(ws.name)
            ? [device, ws.git?.branch].filter(Boolean).join(" · ")
            : agent?.name}
        </small>
        {(waiting || state === "working" || state === "waiting") && (
          <span
            className="live-dot"
            data-attention={waiting}
            aria-label={
              ws.unread
                ? uiText("parameterUnread", { arg1: ws.unread })
                : waiting
                  ? uiText("needsAttention")
                  : state
            }
          />
        )}
      </button>
    );
  }
  return (
    <>
      {live.map(row)}
      {archived.length > 0 && (
        <>
          <button
            type="button"
            className="archive-toggle"
            aria-expanded={showArchived}
            onClick={() => set(new Map(expanded).set(group.key, !showArchived))}
          >
            <Icon name={showArchived ? "chevronDown" : "chevron"} />
            {" " + uiText("archived3")} <small>{archived.length}</small>
          </button>
          {(showArchived || filter) && archived.map(row)}
        </>
      )}
      {!live.length && !archived.length && (
        <p className="panel-note">{uiText("noMatchingSessions")}</p>
      )}
    </>
  );
}
