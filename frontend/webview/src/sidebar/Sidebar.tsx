import { Surface } from "../ui/Surface";
import { memo, useState } from "react";
import type { HostInfo, Workspace, Project, SearchHit } from "../state/useServer";
import {
  groupWorkspaces,
  isGroupExpanded,
  archivedWorkspaces,
  type WorkspaceGroup,
} from "./groups";
import { isAgentActive } from "../workspace/agents";
import { Icon } from "../panels/Icon";
import { DEFAULT_BRANCH } from "../panels/scope";
import { formatRelative } from "../format";
import { ReportSwitch } from "../workspace/ReportSwitch";
import { RoleTag } from "../workspace/RoleTag";
import { NameInput } from "../project/NameInput";
import { WorkspaceActivity, ThemeIcon } from "../ui/widgets";
import { SystemStatusPanel, type SidebarStatus } from "./SystemStatusPanel";
import { DrawerGroup, WorkspaceRow } from "./DrawerGroup";
import { getAppearance } from "../appearance";
import { deviceLabel } from "../core/device-label";
import { BRAND_NAME } from "../core/brand";
import { YokeLogo } from "../ui/YokeLogo";
import "./conversations.css";

function DrawerNotice({ unread, awaits }: { unread: number; awaits: boolean }) {
  const label = [unread && `${unread} unread`, awaits && "Waiting for your reply"]
    .filter(Boolean)
    .join(", ");
  return (
    <span className="drawer-notice" role="img" aria-label={label} title={label}>
      {unread > 0 && <span className="unread-badge">{unread > 99 ? "99+" : unread}</span>}
      {awaits && (
        <span className="drawer-reply">
          <span>your turn</span>
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
            <path d="M10 4 2 11l8 7v-4q7-1 12 6 0-12-12-12Z" />
          </svg>
        </span>
      )}
    </span>
  );
}

function gitTitle(git: { dirty: number; ahead: number; behind: number }): string {
  const parts: string[] = [];
  if (git.dirty) parts.push(`${git.dirty} changed file${git.dirty === 1 ? "" : "s"}`);
  if (git.ahead) parts.push(`${git.ahead} ahead`);
  if (git.behind) parts.push(`${git.behind} behind`);
  return parts.length ? parts.join(", ") : "clean";
}

export interface SidebarProps {
  fixedUsage?: boolean;
  workspaces: Workspace[];
  projects?: Project[];
  activeWsId: string | null;
  connected: boolean;
  groupOverrides: Record<string, boolean>;
  finishedStatus: Record<string, "done" | "failed">;
  searchQuery: string;
  searchHits: SearchHit[] | null;
  systemStatus: SidebarStatus | null;
  accounts: string[];
  defaultAccount: string | null;
  now?: number;
  onSelect: (wsId: string) => void;
  onDelete: (wsId: string) => void;
  // The × on a project's lead deletes the project (after confirming).
  onDeleteProject?: (projectId: string) => void;
  onToggleGroup: (key: string, expanded: boolean) => void;
  onSearchChange: (q: string) => void;
  onJump: (wsId: string, msgId: string) => void;
  onCreate: () => void;
  // Create a workspace in a group's folder (the "+" on the group header).
  hosts?: HostInfo[];
  onCreateIn: (cwd: string, hostId?: string, taskProjectId?: string) => void;
  onReplayDemo: () => void;
  onSettings?: () => void;
  onDevices?: () => void;
  onAppearance?: () => void;
  onCloseDrawer?: () => void;
  // Save a layout snapshot on the server (see debugSnapshot.ts).
  onDebugSnapshot: () => void;
  // One project's archived sessions, or (null) those in no project.
  onPurgeArchived: (projectId: string | null) => void;
  onArchiveProject?: (projectId: string) => void;
  onSetReporting?: (id: string, reports: boolean) => void;
  onArchiveWorkspace?: (id: string) => void;
  onRestoreWorkspace?: (id: string) => void;
  onRenameProject?: (projectId: string, name: string) => void;
  onRestoreProject?: (projectId: string) => void;
  onSetDefaultAccount: (account: string | null) => void;
}

export const Sidebar = memo(function Sidebar(p: SidebarProps) {
  const expressive = !!p.onCloseDrawer;
  const arrow = (expanded: boolean) =>
    expressive ? (
      <svg className="drawer-arrow" aria-hidden="true" viewBox="0 0 24 24" data-open={expanded}>
        <path
          d="M9 6l6 6-6 6"
          stroke="currentColor"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      </svg>
    ) : expanded ? (
      "▾"
    ) : (
      "▸"
    );
  const now = p.now ?? Date.now();
  const known = new Map((p.projects ?? []).map((pr) => [pr.id, pr.name]));
  // A lead takes its project with it; one whose project is unknown (its
  // project.json unreadable) is just a workspace.
  const deleteButton = (ws: Workspace) => {
    const link = ws.projectLink;
    const project = link?.role === "lead" && known.has(link.projectId) ? link.projectId : null;
    return (
      <button
        className="task-delete"
        title={project ? "Delete project" : "Delete"}
        aria-label={
          expressive
            ? project
              ? `Delete project ${known.get(project)}`
              : `Delete ${ws.name}`
            : undefined
        }
        onClick={(e) => {
          e.stopPropagation();
          if (project && p.onDeleteProject) p.onDeleteProject(project);
          else p.onDelete(ws.id);
        }}
      >
        {expressive ? <ThemeIcon name="close" /> : <Icon name="close" />}
      </button>
    );
  };
  const sessionAction = (ws: Workspace, isLead = false) => {
    if (expressive) {
      const unread = ws.unread ?? 0;
      const awaits = !!ws.awaitsUser && ws.id !== p.activeWsId && !ws.agents.some(isAgentActive);
      return unread > 0 || awaits ? <DrawerNotice unread={unread} awaits={awaits} /> : null;
    }
    return isLead ? null : deleteButton(ws);
  };
  const groups = groupWorkspaces(p.workspaces, p.projects);
  const archived = archivedWorkspaces(p.workspaces, p.projects);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const activeIsArchived = archived.some((w) => w.id === p.activeWsId);
  const showArchived = archivedOpen || activeIsArchived;
  const live = groups.filter((g) => !g.project?.archivedAt);
  const temporary = live.find((g) => g.temporary);
  const projects = live.filter((g) => g.project);
  const folders = live.filter((g) => !g.project && !g.temporary);
  const shelved = groups.filter((g) => g.project?.archivedAt);
  const [shelfOpen, setShelfOpen] = useState(false);
  const showShelf =
    shelfOpen ||
    shelved.some((g) => [...g.workspaces, ...g.archived].some((w) => w.id === p.activeWsId));
  // The project whose name is being edited.
  const [renaming, setRenaming] = useState<string | null>(null);
  // Groups whose archived sessions are unfolded.
  const [openArchives, setOpenArchives] = useState<ReadonlySet<string>>(new Set());
  const toggleArchive = (key: string) =>
    setOpenArchives((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const workspaceActions = (ws: Workspace) => {
    if (!expressive) return {};
    const link = ws.projectLink;
    const lead = link?.role === "lead";
    return {
      directory: ws.cwd,
      device: device(ws.hostId),
      report:
        link?.role === "worker" && ws.view?.mode !== "standalone" && p.onSetReporting ? (
          <ReportSwitch
            sheet
            link={link}
            disabled={!p.connected}
            onSet={(reports) => p.onSetReporting?.(ws.id, reports)}
          />
        ) : null,
      onArchive:
        !lead && ws.archivedAt == null && p.onArchiveWorkspace
          ? () => p.onArchiveWorkspace?.(ws.id)
          : undefined,
      onRestore:
        ws.archivedAt != null && p.onRestoreWorkspace
          ? () => p.onRestoreWorkspace?.(ws.id)
          : undefined,
      onDelete: lead && known.has(link.projectId) ? undefined : () => p.onDelete(ws.id),
      busy: ws.agents.some(isAgentActive),
    };
  };
  const hasRemote =
    p.workspaces.some((w) => w.hostId && w.hostId !== "local") ||
    p.projects?.some((project) => project.hostId && project.hostId !== "local");
  const singleLocal =
    !p.hosts || (p.hosts.length === 1 && p.hosts[0].id === "local" && p.hosts[0].connected);
  const device = (id: string) => {
    if (id === "local" && !hasRemote && (singleLocal || !p.hosts?.length)) return;
    const host = p.hosts?.find((h) => h.id === id);
    const duplicate = host && p.hosts?.some((h) => h.id !== id && h.label === host.label);
    const label = host?.label && !duplicate ? host.label : id;
    return label + (host?.connected ? " · online" : " · offline");
  };
  const deviceLine = (ws: Workspace) => {
    if (expressive) return null;
    const text = device(ws.hostId);
    return (
      text && (
        <div className="task-meta" title={ws.hostId}>
          {text}
        </div>
      )
    );
  };
  const deviceMark = (ws: Workspace, leadHost?: string) => {
    if (
      !expressive ||
      !leadHost ||
      !ws.hostId ||
      ws.hostId === leadHost ||
      ws.projectLink?.role !== "worker"
    )
      return null;
    return (
      <svg
        className="drawer-device"
        viewBox="0 0 16 16"
        fill="currentColor"
        role="img"
        aria-label={device(ws.hostId)}
      >
        <path d="M4.2 13a3.9 3.9 0 0 1-.7-7.7A4.8 4.8 0 0 1 12.8 7a3 3 0 0 1-.4 6Z" />
      </svg>
    );
  };
  const archivedItem = (ws: Workspace, folder: string | null, leadHost?: string) => (
    <WorkspaceRow
      expressive={!!expressive}
      name={ws.name}
      {...workspaceActions(ws)}
      key={ws.id}
      className={`task-item task-item-archived ${ws.id === p.activeWsId ? "active" : ""}`}
      onSelect={() => p.onSelect(ws.id)}
      title={ws.cwd}
    >
      <div className="task-status idle" />
      <div className="task-info">
        <div className="task-name">
          <span className="task-name-text">
            {ws.view && (
              <span className="plugin-workspace-mark" role="img" aria-label="Application workspace">
                <Icon name="view" />
              </span>
            )}
            <span className="clip">{ws.name}</span>
            {deviceMark(ws, leadHost)}
          </span>
          {!expressive && (
            <span className="task-time">
              {formatRelative(ws.lastMessageAt ?? ws.createdAt, now)}
            </span>
          )}
        </div>
        {deviceLine(ws)}
        {folder && <div className="task-meta">{folder}</div>}
      </div>
      <span className="task-hover">
        <span className="task-time">{formatRelative(ws.lastMessageAt ?? ws.createdAt, now)}</span>
        {sessionAction(ws)}
      </span>
    </WorkspaceRow>
  );

  // A group's archived sessions, folded until asked for (or one is open).
  const archiveList = (g: WorkspaceGroup, list: Workspace[], leadHost?: string) => {
    const open = openArchives.has(g.key) || list.some((w) => w.id === p.activeWsId);
    const root = g.project?.root;
    return (
      <>
        <div
          className="ws-archive-toggle"
          role="button"
          aria-expanded={open}
          onClick={() => toggleArchive(g.key)}
        >
          <span className="events-toggle">{arrow(open)}</span>
          <span>Archived</span>
          {open && <span className="ws-group-count">{list.length}</span>}
          {open && g.project && (
            <button
              className="ws-archived-purge"
              title={`Delete the archived sessions of ${g.label}`}
              onClick={(e) => {
                e.stopPropagation();
                p.onPurgeArchived(g.project!.id);
              }}
            >
              Clear
            </button>
          )}
        </div>
        {open &&
          list.map((w) =>
            archivedItem(
              w,
              w.cwd === root ? null : (w.cwd.split("/").filter(Boolean).pop() ?? w.cwd),
              leadHost,
            ),
          )}
      </>
    );
  };

  const renderGroup = (g: WorkspaceGroup, shelf = false) => {
    const expanded = g.temporary
      ? p.groupOverrides[g.key] !== false
      : isGroupExpanded(
          g,
          p.groupOverrides,
          now,
          [...g.workspaces, ...g.archived].some((w) => w.id === p.activeWsId),
        );
    const toggle = () => p.onToggleGroup(g.key, !expanded);
    const lead = g.project
      ? [...g.workspaces, ...g.archived].find((w) => w.projectLink?.role === "lead")
      : undefined;
    const leadHost = lead?.hostId ?? g.project?.hostId;
    const root = g.project?.root ?? g.workspaces[0].cwd;
    const hostId = g.project
      ? (g.project.hostId ?? lead?.hostId ?? "local")
      : g.workspaces[0].hostId;
    const source = device(hostId);
    const add = {
      title:
        (g.project
          ? `New session in ${g.label}`
          : root
            ? `New workspace in ${root}`
            : "New conversation") + (source ? " · " + source : ""),
      onClick: () => {
        if (g.project?.taskProject) p.onCreateIn(root, hostId, g.project.id);
        else if (hostId === "local" && singleLocal) p.onCreateIn(root);
        else p.onCreateIn(root, hostId);
      },
    };
    const workers = g.workspaces.filter((w) => w !== lead);
    const items = expressive && lead ? [lead, ...workers] : workers;
    const past = g.archived.filter((w) => w !== lead);
    const leadUnread = lead?.unread ?? 0;
    const leadAwaits =
      !!lead?.awaitsUser && lead.id !== p.activeWsId && !lead.agents.some(isAgentActive);
    const hasContent = items.length > 0 || past.length > 0;
    // A project of archived sessions only (its lead archived too) has no live one.
    const git = (g.workspaces[0] ?? g.archived[0])?.git;
    const branch = git?.branch && !DEFAULT_BRANCH.test(git.branch) && (
      <span className="ws-group-branch" title={gitTitle(git)}>
        {git.branch}
      </span>
    );
    const active =
      expressive && g.running ? g.workspaces.find((w) => w.agents.some(isAgentActive)) : undefined;
    const indicators = (
      <>
        {!expanded && workers.length > 0 && (
          <span className="ws-group-count">{workers.length}</span>
        )}
        {active ? (
          <WorkspaceActivity workspace={active} />
        ) : (
          g.running && <span className="streaming-dot" />
        )}
      </>
    );
    // The group of the open session: on touch only its row offers a new one.
    const current = [...g.workspaces, ...g.archived].some((w) => w.id === p.activeWsId);
    const sessions = () => (
      <div className="ws-group-items">
        {items.map((ws) => {
          const isLead = ws === lead;
          const running = ws.agents.some(isAgentActive);
          const unread = ws.unread ?? 0;
          const awaits = ws.awaitsUser && !running && ws.id !== p.activeWsId;
          const host = g.temporary ? p.hosts?.find((h) => h.id === ws.hostId) : undefined;
          return (
            <WorkspaceRow
              expressive={!!expressive}
              name={ws.name}
              {...workspaceActions(ws)}
              key={ws.id}
              className={`task-item ${ws.id === p.activeWsId ? "active" : ""}${isLead ? " drawer-lead" : ""}${running ? " task-item-active" : ""}`}
              onSelect={() => p.onSelect(ws.id)}
            >
              <div
                className={`task-status ${running ? "running" : (p.finishedStatus[ws.id] ?? "idle")}`}
              >
                {expressive && running && <WorkspaceActivity workspace={ws} />}
              </div>
              <div className="task-info">
                <div className="task-name">
                  <span className="task-name-text">
                    {ws.view?.mode !== "standalone" && (
                      <RoleTag link={ws.projectLink} name={isLead ? ws.name : undefined} />
                    )}
                    {ws.view && (
                      <span
                        className="plugin-workspace-mark"
                        role="img"
                        aria-label="Application workspace"
                      >
                        <Icon name="view" />
                      </span>
                    )}
                    <span className="clip" title={ws.name}>
                      {ws.name}
                    </span>
                    {deviceMark(ws, leadHost)}
                    {isLead && ws.archivedAt != null && (
                      <span className="task-role-tag">Archived</span>
                    )}
                    {!expressive && awaits && (
                      <span className="awaits-tag" title="Waiting for your reply">
                        your turn
                      </span>
                    )}
                    {!expressive && unread > 0 && ws.id !== p.activeWsId && (
                      <span className="unread-badge">{unread}</span>
                    )}
                  </span>
                </div>
                {g.temporary ? (
                  <div className="chat-device">
                    {host ? deviceLabel(host, p.hosts ?? []) : ws.hostId}
                    {(!p.connected || (p.hosts && !host?.connected)) && " · offline"}
                  </div>
                ) : (
                  ws.hostId !== hostId && deviceLine(ws)
                )}
              </div>
              <span className="task-hover">
                <span className="task-time">
                  {formatRelative(ws.lastMessageAt ?? ws.createdAt, now)}
                </span>
                {sessionAction(ws, isLead)}
              </span>
            </WorkspaceRow>
          );
        })}
        {past.length > 0 && archiveList(g, past, leadHost)}
      </div>
    );
    if (g.temporary) {
      return (
        <section aria-label={g.label} className="temporary-chats">
          <div className="chat-section-header">
            <button
              type="button"
              className="chat-section-toggle"
              aria-expanded={expanded}
              aria-label={`${expanded ? "Fold" : "Unfold"} ${g.label}`}
              onClick={toggle}
            >
              <span className="ws-group-label">{g.label}</span>
              {indicators}
            </button>
            <button
              type="button"
              className="ws-group-add"
              title="New conversation"
              onClick={() => p.onCreateIn("")}
            >
              {expressive ? <ThemeIcon name="add" /> : <Icon name="plus" />}
            </button>
          </div>
          {expanded && sessions()}
        </section>
      );
    }
    if (expressive) {
      return (
        <DrawerGroup
          key={g.key}
          group={g}
          root={root}
          device={source}
          add={add}
          expanded={expanded}
          current={current}
          toggle={toggle}
          actions={p}
          sessions={sessions}
        >
          <span className="drawer-name">
            <span className="ws-group-label">{g.label}</span>
            {!expanded && (leadUnread > 0 || leadAwaits) && (
              <DrawerNotice unread={leadUnread} awaits={leadAwaits} />
            )}
            {indicators}
          </span>
          {branch && <span className="drawer-details">{branch}</span>}
        </DrawerGroup>
      );
    }
    return (
      <Surface key={g.key} className="ws-group">
        <div
          className={`ws-group-header${g.project ? " ws-group-project" : ""}${lead && lead.id === p.activeWsId ? " active" : ""}${current ? " current" : ""}`}
          title={lead ? `Open the lead of ${g.label}` : root}
          onClick={() => (lead ? p.onSelect(lead.id) : toggle())}
        >
          {lead && !hasContent ? (
            // Nothing to fold: an empty slot keeps the name in line.
            <span className="events-toggle" />
          ) : lead ? (
            <button
              className="events-toggle ws-group-toggle"
              aria-label={expanded ? `Fold ${g.label}` : `Unfold ${g.label}`}
              aria-expanded={expanded}
              onClick={(e) => {
                e.stopPropagation();
                toggle();
              }}
            >
              {arrow(expanded)}
            </button>
          ) : (
            <span className="events-toggle">{arrow(expanded)}</span>
          )}
          {g.project && renaming === g.project.id ? (
            <NameInput
              name={g.label}
              label="Project name"
              className="ws-group-rename"
              onDone={(name) => {
                setRenaming(null);
                if (name) p.onRenameProject?.(g.project!.id, name);
              }}
            />
          ) : (
            <span
              className="ws-group-label"
              {...(g.project &&
                p.onRenameProject && {
                  title: "Double-click to rename",
                  onDoubleClick: (e: React.MouseEvent) => {
                    e.stopPropagation();
                    setRenaming(g.project!.id);
                  },
                })}
            >
              {g.label}
            </span>
          )}
          {source && (
            <span className="task-meta" title={hostId}>
              {source}
            </span>
          )}
          {leadUnread > 0 && lead!.id !== p.activeWsId && (
            <span className="unread-badge">{leadUnread}</span>
          )}
          {branch}
          <button
            className="ws-group-add"
            title={add.title}
            onClick={(e) => {
              e.stopPropagation();
              add.onClick();
            }}
          >
            <Icon name="plus" />
          </button>
          {indicators}
          {!shelf && g.project && p.onArchiveProject && (
            <button
              className="ws-group-pill ws-group-archive"
              title={`Archive ${g.label} with its sessions`}
              onClick={(e) => {
                e.stopPropagation();
                p.onArchiveProject!(g.project!.id);
              }}
            >
              Archive
            </button>
          )}
          {shelf && g.project && p.onRestoreProject && (
            <button
              className="ws-group-pill"
              title={`Bring ${g.label} back among the projects`}
              onClick={(e) => {
                e.stopPropagation();
                p.onRestoreProject!(g.project!.id);
              }}
            >
              Restore
            </button>
          )}
          {lead && deleteButton(lead)}
        </div>
        {expanded && hasContent && sessions()}
      </Surface>
    );
  };

  const replay = (
    <button
      title="Replay rendering demo (synthetic events for visual review)"
      onClick={p.onReplayDemo}
    >
      <Icon name="play" />
      {expressive && "Replay"}
    </button>
  );
  const debug = (
    <button
      className="sidebar-debug"
      title="Save a layout debug snapshot (viewport, geometry, DOM) on the server"
      onClick={p.onDebugSnapshot}
    >
      <Icon name="snapshot" />
      {expressive && "Layout snapshot"}
    </button>
  );
  const tools = expressive && (
    <span className="drawer-tools drawer-diagnostics">
      {replay}
      {debug}
    </span>
  );
  return (
    <>
      <div className="sidebar-header">
        {p.onAppearance && (
          <button
            className="ui-brand"
            title="Open appearance"
            aria-label={getAppearance().theme.name + " appearance"}
            onClick={p.onAppearance}
          >
            {expressive ? <YokeLogo /> : <ThemeIcon name="mark" />}
          </button>
        )}
        <span className="sidebar-title">
          {expressive ? BRAND_NAME : "Workspaces"}{" "}
          {!p.connected && <span className="disconnected">offline</span>}
        </span>
        <span className="sidebar-actions">
          {p.onDevices && (
            <button title="Devices" aria-label="Devices" onClick={p.onDevices}>
              {expressive ? (
                <ThemeIcon name="devices" />
              ) : (
                <svg
                  viewBox="0 0 24 24"
                  width="18"
                  height="18"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M11 16H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v1M8 16v4m-3 0h6" />
                  <rect x="14" y="10" width="8" height="11" rx="2" />
                  <path d="M17.5 18.5h1" />
                </svg>
              )}
            </button>
          )}
          {p.onSettings && (
            <button title="Settings" aria-label="Settings" onClick={p.onSettings}>
              {expressive ? <ThemeIcon name="settings" /> : <Icon name="settings" />}
            </button>
          )}
          {!expressive && replay}
          {!p.onCloseDrawer && (
            <button title="New workspace" onClick={p.onCreate}>
              <Icon name="plus" />
            </button>
          )}
          {!expressive && debug}
          {p.onCloseDrawer && (
            <button title="Close workspaces" onClick={p.onCloseDrawer}>
              <ThemeIcon name="close" />
            </button>
          )}
        </span>
      </div>
      <div className="search-bar">
        {p.onCloseDrawer && <ThemeIcon name="search" />}
        <input
          type="text"
          value={p.searchQuery}
          aria-label={expressive ? "Search messages" : undefined}
          onChange={(e) => p.onSearchChange(e.target.value)}
          placeholder="Search messages…"
          autoComplete="off"
        />
        {p.searchQuery && (
          <button
            className="search-clear"
            aria-label={expressive ? "Clear search" : undefined}
            onClick={() => p.onSearchChange("")}
          >
            {expressive ? <ThemeIcon name="close" /> : "×"}
          </button>
        )}
        {expressive && (
          <button className="drawer-create" title="New workspace" onClick={p.onCreate}>
            <ThemeIcon name="add" />
          </button>
        )}
      </div>
      {p.searchQuery.trim() ? (
        <div className="search-results">
          {p.searchHits === null ? (
            <div className="search-empty">Searching…</div>
          ) : p.searchHits.length === 0 ? (
            <div className="search-empty">No results</div>
          ) : (
            p.searchHits.map((r, i) => (
              <div
                key={i}
                className="search-result-item"
                onClick={() => p.onJump(r.workspaceId, r.messageId)}
              >
                <div className="search-result-ws">{r.workspaceName}</div>
                <div className="search-result-snippet">{r.snippet}</div>
                <div className="search-result-time">
                  {new Date(r.timestamp).toLocaleString([], {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="ui-stretch">
          <div className="task-list">
            {groups.length === 0 && archived.length === 0 && (
              <div className="sidebar-empty">No workspaces yet</div>
            )}
            {temporary && renderGroup(temporary)}
            {projects.length > 0 && (
              <section aria-label="Projects">
                {temporary && <div className="chat-section-header">Projects</div>}
                {projects.map((g) => renderGroup(g))}
              </section>
            )}
            {folders.length > 0 && (
              <section aria-label="Folders">
                {temporary && <div className="chat-section-header">Folders</div>}
                {folders.map((g) => renderGroup(g))}
              </section>
            )}
            {shelved.length > 0 && (
              <div className="ws-group ws-shelf">
                <div
                  className="ws-group-header ws-archived-header"
                  onClick={() => setShelfOpen((v) => !v)}
                  title="Projects filed away. Their leads and history are still there."
                >
                  <span className="events-toggle">{arrow(showShelf)}</span>
                  <span className="ws-group-label">Archived projects</span>
                  <span className="ws-group-count">{shelved.length}</span>
                </div>
                {showShelf && shelved.map((g) => renderGroup(g, true))}
              </div>
            )}
            {archived.length > 0 && (
              <div className="ws-group ws-archived">
                <div
                  className="ws-group-header ws-archived-header"
                  onClick={() => setArchivedOpen((v) => !v)}
                  title="Idle workspaces. History stays on disk; sending a message restores one."
                >
                  <span className="events-toggle">{arrow(showArchived)}</span>
                  <span className="ws-group-label">Archived</span>
                  {showArchived && <span className="ws-group-count">{archived.length}</span>}
                  {showArchived && (
                    <button
                      className="ws-archived-purge"
                      title="Delete the archived workspaces that belong to no project"
                      onClick={(e) => {
                        e.stopPropagation();
                        p.onPurgeArchived(null);
                      }}
                    >
                      Clear
                    </button>
                  )}
                </div>
                {showArchived && (
                  <div className="ws-group-items">
                    {archived.map((ws) => archivedItem(ws, ws.project))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {p.systemStatus ? (
        <SystemStatusPanel
          fixedUsage={p.fixedUsage}
          status={p.systemStatus}
          accounts={p.accounts}
          defaultAccount={p.defaultAccount}
          onSetDefault={p.onSetDefaultAccount}
          tools={tools}
        />
      ) : (
        tools
      )}
    </>
  );
});
