import { useMemo, useState } from "react";
import type { Collection } from "../core/catalog";
import { workspaceConversation } from "../core/conversation";
import { deviceLabel } from "../core/device-label";
import { t as uiText, useLocale } from "../i18n";
import type { StartDrag } from "../layout/useCanvas";
import type { AgentInfo, Workspace, HostInfo } from "../state/useServer";
import { Icon } from "../ui/icons";
import { Tool } from "../ui/Tool";
import { agentState, isAgentActive, liveMessage } from "../workspace/agents";
import { sessionState } from "./scope";
import "./trees.css";

function activeFile(ws: Workspace, agent: AgentInfo) {
  const events = liveMessage(ws, agent)?.events ?? [];
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.kind !== "tool_use") continue;
    const path = event.toolInput?.file_path ?? event.toolInput?.file_paths?.[0];
    return path?.split(/[\\/]/).at(-1);
  }
}

export function Sessions({
  group,
  hosts,
  selected,
  query,
  open,
  startDrag,
  archive,
  restore,
}: {
  group?: Collection;
  hosts: HostInfo[];
  selected?: string;
  query?: string;
  open: (id: string) => void;
  startDrag: StartDrag;
  archive?: (id: string) => void;
  restore?: (id: string) => void;
}) {
  const locale = useLocale();
  const formats = useMemo(
    () => ({
      time: new Intl.DateTimeFormat(locale, {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }),
      date: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }),
    }),
    [locale],
  );
  const [expanded, set] = useState(new Map<string, boolean>());
  if (!group) return <p className="panel-note">{uiText("selectAProjectOrStartAChat")}</p>;
  const filter = query?.trim().toLocaleLowerCase();
  const matches = (ws: Workspace) =>
    !filter ||
    [ws.name, ...ws.agents.map((a) => a.name)].some((value) =>
      value.toLocaleLowerCase().includes(filter),
    );
  const live = group.sessions.filter(matches);
  const archived = group.archived.filter(matches);
  const showArchived =
    archived.length > 0 &&
    (!!filter || (expanded.get(group.key) ?? archived.some((w) => w.id === selected)));
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const w of [...live, ...archived]) {
    if (names.has(w.name)) duplicates.add(w.name);
    names.add(w.name);
  }

  const today = new Date().setHours(0, 0, 0, 0);
  const yesterday = new Date(today).setHours(-24);
  const timestamp = (ws: Workspace) => ws.lastMessageAt ?? ws.createdAt;
  function dateGroup(ws: Workspace) {
    const time = timestamp(ws);
    return time >= today
      ? "sessionToday"
      : time >= yesterday
        ? "sessionYesterday"
        : "sessionEarlier";
  }

  function row(ws: Workspace) {
    const state = sessionState(ws);
    const active = state === "working" || state === "waiting";
    const agent =
      (active && ws.agents.find((a) => agentState(a) === state)) ||
      ws.agents.find((a) => a.isDefault) ||
      ws.agents[0];
    const host = hosts.find((h) => h.id === ws.hostId);
    const device = host ? deviceLabel(host, hosts) : ws.hostId;
    const attention = ws.unread
      ? uiText("parameterUnread", { arg1: ws.unread })
      : ws.awaitsUser
        ? uiText("needsAttention")
        : undefined;
    const status = active ? uiText(state === "working" ? "working" : "sessionWaiting") : undefined;
    const detail = active && agent ? activeFile(ws, agent) || agent.activity || status : undefined;
    const title = [ws.name, agent?.name, device, ws.cwd, ws.git?.branch, detail, attention]
      .filter(Boolean)
      .join(" · ");
    const action =
      state === "archived"
        ? restore
        : archive && !ws.agents.some(isAgentActive) && workspaceConversation(ws).role !== "leader"
          ? archive
          : undefined;
    const time = timestamp(ws);
    return (
      <div key={ws.id} className="session-item">
        <button
          type="button"
          className="session-row"
          aria-current={ws.id === selected || undefined}
          title={title}
          onPointerDown={(e) => {
            if (ws.view?.mode !== "standalone") startDrag(e, { kind: "chat", owner: ws.id });
          }}
          onClick={() => open(ws.id)}
        >
          <span className="session-head">
            <span className="session-name">
              <span className="clip">{ws.name}</span>
              {duplicates.has(ws.name) && (
                <small>{[device, ws.git?.branch].filter(Boolean).join(" · ")}</small>
              )}
            </span>
            {detail && (
              <span className="session-activity">
                <span className="live-dot" aria-label={status} />
                <span className="clip">{[agent.name, detail].filter(Boolean).join(" · ")}</span>
              </span>
            )}
          </span>
          {attention && <span className="live-dot" data-attention="true" aria-label={attention} />}
          <time dateTime={new Date(time).toISOString()}>
            {(time < yesterday ? formats.date : formats.time).format(time)}
          </time>
        </button>
        {action && (
          <Tool
            icon={state === "archived" ? "unarchive" : "archive"}
            label={uiText(state === "archived" ? "restoreWorkspace" : "archiveWorkspace")}
            aria-description={ws.name}
            onClick={() => action(ws.id)}
          />
        )}
      </div>
    );
  }
  return (
    <>
      <div className="session-list" data-panel-scroll="">
        {live.flatMap((ws, index) => {
          const day = dateGroup(ws);
          if (index && day === dateGroup(live[index - 1])) return [row(ws)];
          return [<h3 key={day}>{uiText(day)}</h3>, row(ws)];
        })}
        {!live.length && !archived.length && (
          <p className="panel-note">{uiText("noMatchingSessions")}</p>
        )}
      </div>
      <div className="session-archive">
        <button
          type="button"
          className="archive-toggle"
          aria-expanded={showArchived}
          disabled={!archived.length || !!filter}
          onClick={() => set(new Map(expanded).set(group.key, !showArchived))}
        >
          <Icon name="archive" size={14} />
          <span className="clip">{uiText("archived3")}</span>
          {archived.length > 0 && <small>{archived.length}</small>}
          <Icon name={showArchived ? "chevronDown" : "chevron"} size={12} />
        </button>
        {showArchived && <div className="archive-list">{archived.map(row)}</div>}
      </div>
    </>
  );
}
