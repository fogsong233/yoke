import { useContext, useEffect, useState, type MouseEventHandler, type ReactNode } from "react";
import { deviceLabel } from "../core/device-label";
import { readSetting, writeSetting } from "../core/settings";
import { fileQuery } from "../core/file-target";
import { gitUrl, useResource } from "../panels/fileResources";
import type { ChangedFile, Changes } from "../panels/ChangesView";
import { isAgentActive } from "../workspace/agents";
import type { HostInfo, Project, Workspace, WorktreeEntry } from "../state/useServer";
import { SurfaceContext } from "../surface/surface-context";
import { useColorMode, setColorMode } from "../ui/colorMode";
import { YokeLogo } from "../ui/YokeLogo";
import { ShellIcon } from "./icons";
import { ChangesTree, useChangesView } from "./ChangesTree";
import { FileTree } from "./FileTree";
import { isTemporary, type OpenConversations } from "./openConversations";
import type { ShellProps } from "./types";
import "./explorer.css";

const globalPanels = { Open: "open", Projects: "projectTree", Chats: "chat", Devices: "device" };
const scopedPanels = { Files: "folder", Changes: "branch" };
export type ExplorerPanel = keyof typeof globalPanels | keyof typeof scopedPanels;

const groupsKey = "agent-team.explorerGroups";

function readGroupStates(): Record<string, boolean> {
  try {
    const raw: unknown = JSON.parse(readSetting(groupsKey) ?? "null");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const states: Record<string, boolean> = {};
    for (const [id, value] of Object.entries(raw)) {
      if (typeof value === "boolean") states[id] = value;
    }
    return states;
  } catch {
    return {};
  }
}

function useExplorerGroups() {
  const [states, setStates] = useState<Record<string, boolean>>(readGroupStates);
  return {
    isOpen: (id: string, defaultOpen: boolean) => states[id] ?? defaultOpen,
    setOpen: (id: string, open: boolean) => {
      setStates((prev) => {
        if (prev[id] === open) return prev;
        const next = { ...prev, [id]: open };
        writeSetting(groupsKey, JSON.stringify(next));
        return next;
      });
    },
  };
}

type ExplorerGroups = ReturnType<typeof useExplorerGroups>;

export function Rail({
  panel,
  expanded,
  count,
  scoped,
  onPanel,
  onQuickOpen,
  onUsage,
  onSettings,
  permissions,
  usageOpen,
}: {
  panel: ExplorerPanel;
  expanded: boolean;
  count: number;
  scoped: boolean;
  onPanel: (panel: ExplorerPanel) => void;
  onQuickOpen: () => void;
  onUsage: MouseEventHandler<HTMLButtonElement>;
  onSettings: () => void;
  permissions?: ReactNode;
  usageOpen: boolean;
}) {
  const mode = useColorMode();
  function panelButton(label: ExplorerPanel, icon: string, unavailable = false) {
    return (
      <button
        type="button"
        className="rail-button"
        key={label}
        aria-label={label}
        title={unavailable ? `${label} · No workspace` : label}
        aria-pressed={expanded && panel === label}
        data-unavailable={unavailable}
        onClick={() => onPanel(label)}
      >
        <ShellIcon name={icon} />
        {label === "Open" && count > 0 && (
          <span className="rail-count" aria-hidden="true">
            {count}
          </span>
        )}
      </button>
    );
  }
  return (
    <nav className="navigation-rail" aria-label="Primary navigation">
      <YokeLogo className="rail-logo" label="Yoke" />
      <div className="rail-group">
        {(Object.entries(globalPanels) as [keyof typeof globalPanels, string][]).map(
          ([label, icon]) => panelButton(label, icon),
        )}
      </div>
      <div className="rail-rule" />
      <div className="rail-group">
        {(Object.entries(scopedPanels) as [keyof typeof scopedPanels, string][]).map(
          ([label, icon]) => panelButton(label, icon, !scoped),
        )}
      </div>
      <div className="rail-tools">
        {permissions}
        <button
          type="button"
          className="rail-button"
          aria-label="Quick open"
          aria-keyshortcuts="Control+K Meta+K"
          title="Quick open · Ctrl+K"
          onClick={onQuickOpen}
        >
          <ShellIcon name="search" />
        </button>
        <button
          type="button"
          className="rail-button"
          aria-label="Usage"
          aria-haspopup="dialog"
          aria-expanded={usageOpen}
          title="Usage"
          onClick={onUsage}
        >
          <ShellIcon name="usage" />
        </button>
        <button
          type="button"
          className="rail-button"
          aria-label="Theme"
          title={mode === "dark" ? "Switch to Light" : "Switch to Dark"}
          onClick={() => setColorMode(mode === "dark" ? "light" : "dark")}
        >
          <ShellIcon name={mode === "dark" ? "sun" : "moon"} />
        </button>
        <button
          type="button"
          className="rail-button"
          aria-label="Settings"
          title="Settings"
          onClick={onSettings}
        >
          <ShellIcon name="settings" />
        </button>
      </div>
    </nav>
  );
}

function Group({
  title,
  children,
  size,
  open,
  onToggle,
  icon,
  action,
}: {
  title: string;
  children: ReactNode;
  size?: number;
  open: boolean;
  onToggle: (open: boolean) => void;
  icon?: string;
  action?: ReactNode;
}) {
  return (
    <details className="explorer-group" open={open}>
      <summary
        onClick={(event) => {
          event.preventDefault();
          onToggle(!open);
        }}
      >
        <ShellIcon name="chevron" size={13} />
        {icon && <ShellIcon name={icon} size={15} />}
        <span className="explorer-label" title={title}>
          {title}
        </span>
        {size !== undefined && <span className="explorer-count">{size}</span>}
        {action}
      </summary>
      <div className="explorer-group-body">{children}</div>
    </details>
  );
}

function StatusDot({ online }: { online: boolean }) {
  return <span className="explorer-dot" data-online={online} aria-hidden="true" />;
}

function WorkspaceRow({
  workspace,
  current,
  opened,
  device,
  onOpen,
  onClose,
  subtitle,
}: {
  workspace: Workspace;
  current: boolean;
  opened?: boolean;
  device?: string;
  onOpen: () => void;
  onClose?: () => void;
  subtitle?: string;
}) {
  const { name, git, archivedAt, unread, agents, view } = workspace;
  const busy = agents.some(isAgentActive);
  const sub = [subtitle, archivedAt != null && "Archived"].filter(Boolean).join(" · ");
  const description = [name, [device, git?.branch].filter(Boolean).join(" · "), workspace.cwd]
    .filter(Boolean)
    .join("\n");
  const icon = view?.mode === "standalone" ? "view" : "chat";
  return (
    <div className="explorer-workspace" data-current={current}>
      <button
        className="explorer-workspace-action"
        type="button"
        title={description}
        aria-current={current ? "page" : undefined}
        onClick={onOpen}
      >
        <span className="explorer-row-icon">
          <ShellIcon name={icon} size={15} />
          {opened && <span className="explorer-open-dot" aria-label="Open" title="Open" />}
        </span>
        <span className="explorer-label">
          <span className="explorer-name">{name}</span>
          {sub && <small>{sub}</small>}
        </span>
        {busy && <span className="explorer-working" aria-label="Working" title="Working" />}
        {!!unread && (
          <span
            className="explorer-unread"
            aria-label={`${unread} unread`}
            title={`${unread} unread`}
          >
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {onClose && (
        <button
          type="button"
          className="open-close"
          aria-label={`Close ${name}`}
          title="Close"
          onClick={onClose}
        >
          <ShellIcon name="close" size={12} />
        </button>
      )}
    </div>
  );
}

type Rows = (
  workspace: Workspace,
  options?: { close?: boolean; dot?: boolean; subtitle?: string },
) => ReactNode;

function groupBy<T, K>(items: readonly T[], key: (item: T) => K) {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const id = key(item);
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  return groups;
}

export function chatDate(timestamp: number, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  return timestamp >= +today ? "Today" : timestamp >= +yesterday ? "Yesterday" : "Earlier";
}

function Projects({
  workspaces,
  projects,
  hosts,
  online,
  row,
  openBoard,
  onNewInProject,
  groups,
}: {
  workspaces: Workspace[];
  projects: Project[];
  hosts: HostInfo[];
  online: boolean;
  row: Rows;
  openBoard: (id: string) => void;
  onNewInProject: (project: Project) => void;
  groups: ExplorerGroups;
}) {
  function byDevice(entries: Workspace[]) {
    const groups = groupBy(entries, (ws) => ws.hostId);
    return [...groups].map(([id, entries]) => {
      const host = hosts.find((item) => item.id === id);
      const connected = online && !!host?.connected;
      const branch = entries[0].git?.branch;
      const shared =
        entries.length > 1 && branch && entries.every((ws) => ws.git?.branch === branch);
      const label = host ? deviceLabel(host, hosts) : id;
      return (
        <div className="explorer-device-group" key={id}>
          <div
            className="explorer-device-sub"
            title={[label, shared && branch, connected ? "Online" : "Offline"]
              .filter(Boolean)
              .join(" · ")}
          >
            <StatusDot online={connected} />
            <span className="explorer-label">{label}</span>
            {shared && <small>{branch}</small>}
            {!connected && <small>Offline</small>}
          </div>
          {entries.map((ws) =>
            row(ws, { dot: true, subtitle: shared ? undefined : (ws.git?.branch ?? undefined) }),
          )}
        </div>
      );
    });
  }
  const known = new Set(projects.map((project) => project.id));
  const loose = workspaces.filter(
    (ws) => !isTemporary(ws) && !(ws.projectLink && known.has(ws.projectLink.projectId)),
  );
  return (
    <>
      {projects.map((project) => {
        const all = workspaces.filter((ws) => ws.projectLink?.projectId === project.id);
        const live = all.filter((ws) => ws.archivedAt == null);
        const archived = all.filter((ws) => ws.archivedAt != null);
        const groupId = `projects:project:${project.id}`;
        const archivedGroupId = `projects:archived:${project.id}`;
        return (
          <Group
            title={project.name}
            size={all.length}
            key={project.id}
            open={groups.isOpen(groupId, false)}
            onToggle={(open) => groups.setOpen(groupId, open)}
            icon="folder"
            action={
              project.archivedAt == null ? (
                <button
                  type="button"
                  className="explorer-group-action"
                  aria-label={`New conversation in ${project.name}`}
                  title={`New conversation in ${project.name}`}
                  disabled={!online}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onNewInProject(project);
                  }}
                >
                  <ShellIcon name="plus" size={13} />
                </button>
              ) : undefined
            }
          >
            {byDevice(live)}
            {!all.length && (
              <button className="shell-action" onClick={() => openBoard(project.id)}>
                Open board
              </button>
            )}
            {!!archived.length && (
              <Group
                title="Archived"
                size={archived.length}
                open={groups.isOpen(archivedGroupId, false)}
                onToggle={(open) => groups.setOpen(archivedGroupId, open)}
              >
                {byDevice(archived)}
              </Group>
            )}
          </Group>
        );
      })}
      {!!loose.length && (
        <Group
          title="Workspaces"
          size={loose.length}
          open={groups.isOpen("projects:loose", false)}
          onToggle={(open) => groups.setOpen("projects:loose", open)}
        >
          {byDevice(loose)}
        </Group>
      )}
      {!projects.length && !loose.length && (
        <p className="explorer-note">No projects or workspaces</p>
      )}
    </>
  );
}

type ExplorerProps = ShellProps & {
  panel: ExplorerPanel;
  conversations: OpenConversations;
  activeFile?: string;
  activeDiff?: string;
  onCollapse: () => void;
  onProjects: () => void;
  onOpenFile: (path: string) => void;
  onOpenDiff: (changes: Changes, file: ChangedFile) => void;
  onOpenBoard: (id: string) => void;
  onNewInProject: (project: Project) => void;
  onBindFolder?: (id: string) => void;
  onOpenScreen: (hostId: string, title: string, surfaceId?: string) => void;
  onDeviceFiles: () => void;
};

function folderName(cwd: string) {
  const cleaned = cwd.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || cleaned || ".";
}

function WorktreeSwitcher({
  workspace,
  connected,
  worktrees,
  dirSuggestions,
  onListWorktrees,
  onListDirs,
  onSelectCwd,
}: {
  workspace: Workspace;
  connected: boolean;
  worktrees?: WorktreeEntry[];
  dirSuggestions: { hostId?: string; prefix: string; dirs: string[] };
  onListWorktrees: () => void;
  onListDirs: (prefix: string) => void;
  onSelectCwd: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [customPath, setCustomPath] = useState("");
  const currentName = folderName(workspace.cwd);

  useEffect(() => {
    setOpen(false);
    setCustomPath("");
  }, [workspace.id, workspace.cwd]);

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && connected) onListWorktrees();
  }

  function submitCustom(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = customPath.trim();
    if (!trimmed) return;
    onSelectCwd(trimmed);
    setOpen(false);
    setCustomPath("");
  }

  const dirs =
    dirSuggestions.hostId === workspace.hostId &&
    customPath.trim() &&
    dirSuggestions.prefix === customPath
      ? dirSuggestions.dirs.slice(0, 8)
      : [];

  return (
    <div className="explorer-cwd-wrap">
      <button
        type="button"
        className="explorer-cwd-bar"
        aria-expanded={open}
        aria-label="Switch working directory"
        title={workspace.cwd || workspace.name}
        disabled={!connected}
        onClick={toggle}
      >
        <ShellIcon name="folder" size={13} />
        <span className="explorer-cwd-name">{currentName}</span>
        {workspace.git?.branch && (
          <span className="explorer-cwd-branch">
            <ShellIcon name="branch" size={11} />
            <span>{workspace.git.branch}</span>
          </span>
        )}
        <ShellIcon name={open ? "chevronDown" : "chevron"} size={12} />
      </button>
      {open && (
        <div className="explorer-cwd-menu" role="region" aria-label="Working directories">
          <div className="explorer-cwd-full" title={workspace.cwd}>
            {workspace.cwd}
          </div>
          {worktrees && worktrees.length > 0 && (
            <div className="explorer-cwd-list">
              {worktrees.map((wt) => (
                <button
                  key={wt.path}
                  type="button"
                  className="explorer-cwd-item"
                  data-current={wt.current}
                  title={wt.path}
                  onClick={() => {
                    if (!wt.current) onSelectCwd(wt.path);
                    setOpen(false);
                  }}
                >
                  <span className="explorer-cwd-item-head">
                    <span className="explorer-cwd-item-name">{folderName(wt.path)}</span>
                    {wt.branch && <span className="explorer-cwd-item-branch">{wt.branch}</span>}
                    {wt.dirty > 0 && (
                      <span className="explorer-cwd-item-dirty" title={`${wt.dirty} changed`}>
                        •{wt.dirty}
                      </span>
                    )}
                  </span>
                  <small className="explorer-cwd-item-path">{wt.path}</small>
                </button>
              ))}
            </div>
          )}
          <form className="explorer-cwd-form" onSubmit={submitCustom}>
            <input
              type="text"
              className="explorer-cwd-input"
              value={customPath}
              placeholder="Switch to path…"
              aria-label="Working directory path"
              onChange={(e) => {
                const next = e.target.value;
                setCustomPath(next);
                if (next.trim() && connected) onListDirs(next);
              }}
            />
            <button type="submit" className="shell-action" disabled={!customPath.trim()}>
              Switch
            </button>
          </form>
          {dirs.length > 0 && (
            <div className="explorer-cwd-suggestions">
              {dirs.map((d) => (
                <button
                  key={d}
                  type="button"
                  className="explorer-cwd-suggestion"
                  title={d}
                  onClick={() => {
                    setCustomPath(d);
                    if (connected) onListDirs(d);
                  }}
                >
                  {d}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function Explorer({
  panel,
  conversations,
  activeFile,
  activeDiff,
  onCollapse,
  onProjects,
  onOpenFile,
  onOpenDiff,
  onOpenBoard,
  onNewInProject,
  onBindFolder,
  onOpenScreen,
  onDeviceFiles,
  server,
  controllers: { session, tree },
}: ExplorerProps) {
  const { activeWs, activeWsId, sortedWorkspaces, deviceName } = session;
  const { openIds, open, close } = conversations;
  const { hosts, connected } = server;
  const { surfaces } = useContext(SurfaceContext);
  const scoped = panel === "Files" || panel === "Changes";
  const workspace =
    activeWs && !activeWs.task && activeWs.view?.mode !== "standalone" ? activeWs : undefined;
  const mode = useChangesView();
  const groupStates = useExplorerGroups();
  const [revision, refresh] = useState(0);
  const version = `${server.connectionGeneration}:${workspace?.cwd ?? ""}:${workspace?.git?.branch ?? ""}:${workspace?.git?.dirty ?? ""}:${workspace?.lastMessageAt ?? 0}:${revision}`;
  const result = useResource<Changes>(
    connected && panel === "Changes" && workspace
      ? gitUrl(fileQuery(workspace.id), workspace.cwd || ".")
      : undefined,
    version,
  );

  const openSet = new Set(openIds);
  const byId = new Map(sortedWorkspaces.map((ws) => [ws.id, ws]));
  const projects = new Map(tree.projects.map((project) => [project.id, project]));
  const row: Rows = (ws, options) => (
    <WorkspaceRow
      key={ws.id}
      workspace={ws}
      device={hostLabel(ws)}
      current={activeWsId === ws.id}
      opened={options?.dot && openSet.has(ws.id)}
      onOpen={() => open(ws.id)}
      onClose={options?.close ? () => close(ws.id) : undefined}
      subtitle={options?.subtitle}
    />
  );

  function hostLabel(ws: Workspace) {
    const host = hosts.find((host) => host.id === ws.hostId);
    return host ? deviceLabel(host, hosts) : ws.hostId;
  }

  function conversationRows(entries: Workspace[]) {
    const names = groupBy(entries, (ws) => ws.name);
    return entries.map((ws) => {
      const duplicate = names.get(ws.name)!.length > 1;
      return row(ws, {
        close: panel === "Open",
        subtitle: duplicate
          ? [hostLabel(ws), ws.git?.branch].filter(Boolean).join(" · ")
          : undefined,
      });
    });
  }

  function body() {
    if (scoped && !workspace) {
      const bindable =
        session.activeProject?.taskProject && session.activeProject.archivedAt == null
          ? session.activeProject
          : undefined;
      return (
        <div className="explorer-empty">
          <span>
            <ShellIcon name={scopedPanels[panel]} />
          </span>
          <strong>{bindable ? "No workspace folder" : "No workspace"}</strong>
          <p>
            {bindable
              ? `Project “${bindable.name}” has no workspace folder yet. Bind a folder to browse files, Git changes, and plugins.`
              : activeWs && isTemporary(activeWs)
                ? "This chat is not linked to a workspace."
                : "Choose a folder workspace to browse its contents."}
          </p>
          {bindable && onBindFolder && (
            <button
              type="button"
              className="shell-action"
              disabled={!connected}
              onClick={() => onBindFolder(bindable.id)}
            >
              Bind folder
            </button>
          )}
          <button type="button" className="shell-action" onClick={onProjects}>
            Browse projects
          </button>
        </div>
      );
    }
    if (panel === "Open") {
      const entries = openIds.flatMap((id) => {
        const ws = byId.get(id);
        return ws ? [ws] : [];
      });
      const groups = groupBy(entries, (ws) =>
        isTemporary(ws)
          ? "chats"
          : ws.projectLink && projects.has(ws.projectLink.projectId)
            ? `project:${ws.projectLink.projectId}`
            : "workspaces",
      );
      return entries.length ? (
        [...groups].map(([key, members]) => {
          const groupId = `open:${key}`;
          const project = key.startsWith("project:") ? projects.get(key.slice(8)) : undefined;
          return (
            <Group
              key={key}
              title={key === "chats" ? "Chats" : (project?.name ?? "Workspaces")}
              size={members.length}
              open={groupStates.isOpen(groupId, true)}
              onToggle={(open) => groupStates.setOpen(groupId, open)}
              icon={project ? "folder" : undefined}
              action={
                project && project.archivedAt == null ? (
                  <button
                    type="button"
                    className="explorer-group-action"
                    aria-label={`New conversation in ${project.name}`}
                    title={`New conversation in ${project.name}`}
                    disabled={!connected}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onNewInProject(project);
                    }}
                  >
                    <ShellIcon name="plus" size={13} />
                  </button>
                ) : undefined
              }
            >
              {conversationRows(members)}
            </Group>
          );
        })
      ) : (
        <p className="explorer-note">No open workspaces or chats</p>
      );
    }
    if (panel === "Projects")
      return (
        <Projects
          workspaces={sortedWorkspaces}
          projects={tree.projects}
          hosts={hosts}
          online={connected}
          row={row}
          openBoard={onOpenBoard}
          onNewInProject={onNewInProject}
          groups={groupStates}
        />
      );
    if (panel === "Chats") {
      const buckets = groupBy(sortedWorkspaces.filter(isTemporary), (ws) =>
        chatDate(ws.lastMessageAt ?? ws.createdAt),
      );
      return buckets.size ? (
        (["Today", "Yesterday", "Earlier"] as const).map((day) => {
          const entries = buckets.get(day);
          const groupId = `chats:${day}`;
          return entries?.length ? (
            <Group
              key={day}
              title={day}
              size={entries.length}
              open={groupStates.isOpen(groupId, true)}
              onToggle={(open) => groupStates.setOpen(groupId, open)}
            >
              {conversationRows(entries)}
            </Group>
          ) : null;
        })
      ) : (
        <p className="explorer-note">No temporary chats</p>
      );
    }
    if (panel === "Devices") {
      const ids = new Set([
        ...hosts.map((host) => host.id),
        ...sortedWorkspaces.filter((ws) => !isTemporary(ws)).map((ws) => ws.hostId),
        ...surfaces.map((surface) => surface.hostId),
      ]);
      return (
        <>
          {[...ids].map((id) => {
            const host = hosts.find((item) => item.id === id);
            const screens = surfaces.filter((surface) => surface.hostId === id);
            const online =
              (connected && !!host?.connected) ||
              surfaces.some((surface) => surface.hostId === id && surface.available);
            const title = host ? deviceLabel(host, hosts) : (screens[0]?.title ?? id);
            return (
              <div className="explorer-device-card" key={id}>
                <div className="explorer-device-title">
                  <StatusDot online={online} />
                  <strong className="explorer-label">{title}</strong>
                  <small>{online ? "Online" : "Offline"}</small>
                </div>
                {screens.map((screen) => (
                  <button
                    key={screen.id}
                    type="button"
                    className="shell-action"
                    onClick={() =>
                      onOpenScreen(
                        id,
                        screens.length > 1 ? `${title} · ${screen.title}` : title,
                        screen.id,
                      )
                    }
                  >
                    <ShellIcon name="screen" size={14} />{" "}
                    {screens.length > 1 ? screen.title : "Open live screen"}
                  </button>
                ))}
              </div>
            );
          })}
          {!ids.size && <p className="explorer-note">No devices available</p>}
          <button type="button" className="shell-action" onClick={onDeviceFiles}>
            Browse device files
          </button>
        </>
      );
    }
    if (!workspace) return null;
    if (!connected || session.device?.connected === false || session.missingDevice)
      return (
        <p className="explorer-note" role="status">
          Device offline
        </p>
      );
    if (panel === "Files")
      return (
        <FileTree
          key={`${workspace.id}:${workspace.cwd}`}
          query={fileQuery(workspace.id)}
          revision={version}
          activePath={activeFile}
          onOpen={onOpenFile}
        />
      );
    if (!result || "error" in result)
      return (
        <p className="explorer-note" role="status">
          {result && "error" in result ? result.error : "Loading changes…"}
        </p>
      );
    const changes = result.value;
    return (
      <ChangesTree
        key={`${workspace.id}:${workspace.cwd}`}
        changes={changes}
        mode={mode.mode}
        activePath={activeDiff}
        onOpen={(file) => onOpenDiff(changes, file)}
      />
    );
  }

  return (
    <aside className="explorer-sidebar" aria-label="Explorer">
      <header className="explorer-header">
        <h2>{panel}</h2>
        {scoped && workspace && (
          <span className="explorer-scope" title={workspace.cwd}>
            {workspace.name}
          </span>
        )}
        <div className="explorer-header-actions">
          {(panel === "Open" || panel === "Chats") && (
            <button
              type="button"
              className="shell-icon"
              aria-label="New chat"
              title="New chat"
              disabled={!connected || !tree.canCreateConversation}
              onClick={tree.startConversation}
            >
              <ShellIcon name="plus" size={14} />
            </button>
          )}
          {panel === "Projects" && (
            <button
              type="button"
              className="shell-icon"
              aria-label="New project"
              title="New project"
              disabled={!connected}
              onClick={tree.startProject}
            >
              <ShellIcon name="plus" size={14} />
            </button>
          )}
          {panel === "Changes" && workspace && (
            <button
              type="button"
              className="shell-icon"
              aria-label={mode.mode === "tree" ? "View as list" : "View as tree"}
              title={mode.mode === "tree" ? "View as list" : "View as tree"}
              onClick={mode.toggle}
            >
              <ShellIcon name={mode.mode === "tree" ? "list" : "tree"} size={14} />
            </button>
          )}
          {scoped && workspace && (
            <button
              type="button"
              className="shell-icon"
              aria-label={`Refresh ${panel.toLowerCase()}`}
              title="Refresh"
              onClick={() => {
                server.refreshWorkspaceGit(workspace.id);
                refresh((value) => value + 1);
              }}
            >
              <ShellIcon name="refresh" size={14} />
            </button>
          )}
          <button
            type="button"
            className="shell-icon"
            aria-label="Hide Explorer"
            title="Hide Explorer"
            onClick={onCollapse}
          >
            <ShellIcon name="sidebar" size={14} />
          </button>
        </div>
      </header>
      {scoped && workspace && (
        <WorktreeSwitcher
          workspace={workspace}
          connected={connected && session.device?.connected !== false && !session.missingDevice}
          worktrees={server.worktrees[workspace.id]?.worktrees}
          dirSuggestions={server.dirSuggestions}
          onListWorktrees={() => server.listWorktrees(workspace.id)}
          onListDirs={(prefix) => server.listDirs(prefix, workspace.hostId)}
          onSelectCwd={(nextPath) => {
            server.setWorkspaceCwd(workspace.id, nextPath);
            refresh((value) => value + 1);
          }}
        />
      )}
      <div className="explorer-body" key={panel}>
        {body()}
      </div>
      {activeWs && (
        <footer className="explorer-foot" title={activeWs.cwd || deviceName}>
          <ShellIcon name={activeWs.task ? "chat" : "branch"} size={14} />
          <span className="explorer-label">
            {isTemporary(activeWs)
              ? "Temporary chat"
              : [activeWs.git?.branch, deviceName].filter(Boolean).join(" · ") || activeWs.name}
          </span>
          <StatusDot
            online={connected && !session.missingDevice && session.device?.connected !== false}
          />
        </footer>
      )}
    </aside>
  );
}
