import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { ThemeProps } from "../../appearance";
import { workerDevices } from "../../core/conversation";
import { deviceLabel } from "../../core/device-label";
import { formatRelative } from "../../format";
import { isGroupExpanded, type WorkspaceGroup } from "../../sidebar/groups";
import type { Project, Workspace } from "../../state/useServer";
import { agentState, isAgentActive } from "../../workspace/agents";
import { viewLabels, type SidebarView } from "./ActivityBar";
import { WbIcon } from "./icons";

const initialWidth = 256;
const minWidth = 190;
const maxWidth = 400;
const stageMinWidth = 390;

function subscribeViewport(listener: () => void) {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

export function usePrimarySidebar(secondaryOpen: boolean) {
  const viewportWidth = useSyncExternalStore(subscribeViewport, () => window.innerWidth);
  const floating = viewportWidth <= 680 || (secondaryOpen && viewportWidth <= 1100);
  const [dockedOpen, setDockedOpen] = useState(true);
  const [floatingOpen, setFloatingOpen] = useState(false);
  const dismiss = useCallback(() => setFloatingOpen(false), []);
  useEffect(() => {
    if (!floating) setFloatingOpen(false);
  }, [floating]);
  return {
    floating,
    open: floating ? floatingOpen : dockedOpen,
    setOpen: floating ? setFloatingOpen : setDockedOpen,
    dismiss,
  };
}

function IconButton({
  icon,
  label,
  onClick,
  disabled,
  expanded,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  expanded?: boolean;
}) {
  return (
    <button
      type="button"
      className="wb-mini-button"
      aria-label={label}
      title={label}
      aria-expanded={expanded}
      disabled={disabled}
      onClick={onClick}
    >
      <WbIcon name={icon} size={13} />
    </button>
  );
}

function Fold({
  children,
  expanded,
  onToggle,
}: {
  children: ReactNode;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button type="button" className="wb-tree-fold" aria-expanded={expanded} onClick={onToggle}>
      <span className="wb-tree-chevron" data-expanded={expanded}>
        <WbIcon name="chevron" size={12} />
      </span>
      {children}
    </button>
  );
}

function SearchExcerpt({ text, query }: { text: string; query: string }) {
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </>
  );
}

export function Sidebar({
  server,
  nav,
  controllers: { session, tree, inspector },
  view,
  open,
  floating,
  onDismiss,
  onRenameProject,
  onDeleteWorkspace,
}: ThemeProps & {
  view: SidebarView;
  open: boolean;
  floating: boolean;
  onDismiss: () => void;
  onRenameProject: (project: Project) => void;
  onDeleteWorkspace: (workspace: Workspace) => void;
}) {
  const [width, setWidth] = useState(initialWidth);
  const [filter, setFilter] = useState("");
  const [archiveOverrides, setArchiveOverrides] = useState<Record<string, boolean>>({});
  const [projectActions, setProjectActions] = useState<string>();
  const searchInput = useRef<HTMLInputElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; startX: number; width: number } | null>(null);
  const { connected, initialized, searchServer } = server;
  const wasConnected = useRef(connected);
  const { activeWsId } = session;
  const { workspaces, groups, hosts, projects } = tree;
  const query = filter.trim().toLowerCase();
  const search = tree.searchQuery.trim();
  const now = Date.now();
  const project = inspector.boardProject ?? session.activeProject;
  const workerTargets = workerDevices(project, workspaces, hosts);
  function narrowWidth(next: number) {
    const stage = slot.current?.parentElement?.querySelector<HTMLElement>(".wb-stage");
    const stageWidth = stage?.offsetWidth;
    const displayed = slot.current?.offsetWidth;
    const room =
      !floating && displayed && stageWidth
        ? displayed + Math.max(0, stageWidth - stageMinWidth)
        : maxWidth;
    setWidth(Math.max(minWidth, Math.min(next, maxWidth, room)));
  }
  useEffect(() => {
    if (view === "search" && open) searchInput.current?.focus();
  }, [view, open]);
  useEffect(() => {
    if (!floating || !open) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      onDismiss();
    };
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, [floating, open, onDismiss]);
  useEffect(() => {
    if (connected && !wasConnected.current && search && tree.searchHits === null)
      searchServer(search);
    wasConnected.current = connected;
  }, [connected, search, tree.searchHits, searchServer]);

  const deviceName = (id: string) => {
    const host = hosts.find((device) => device.id === id);
    return host ? deviceLabel(host, hosts) : id;
  };
  const match = (w: Workspace) =>
    !query || `${w.name} ${w.cwd} ${deviceName(w.hostId)}`.toLowerCase().includes(query);

  function row(w: Workspace, newInFolder = false) {
    const active = w.id === activeWsId;
    const archived = w.archivedAt != null;
    const lead = w.projectLink?.role === "lead";
    const running = !archived && w.agents.some(isAgentActive);
    const unread = active ? 0 : (w.unread ?? 0);
    const awaitsUser = !active && !running && w.awaitsUser;
    const host = hosts.find((device) => device.id === w.hostId);
    const online = connected && (host?.connected ?? (w.hostId === "local" && !hosts.length));
    const status = w.agents.some((agent) => agentState(agent) === "working")
      ? "working"
      : running
        ? "waiting"
        : (session.finishedStatus[w.id] ?? "idle");
    const device = deviceName(w.hostId);
    const role = lead ? "Lead" : w.projectLink ? "Worker" : undefined;
    const time = formatRelative(w.lastMessageAt ?? w.createdAt, now)
      .replace(/ ago$/, "")
      .replace("just now", "now");
    return (
      <div key={w.id} className="wb-tree-row" data-current={active} data-archived={archived}>
        <button
          type="button"
          className="wb-tree-open"
          aria-current={active || undefined}
          aria-label={w.name}
          aria-description={[
            role,
            device,
            online ? "online" : "offline",
            awaitsUser ? "waiting for your reply" : null,
            unread > 0 ? `${unread} unread messages` : null,
            archived ? "archived" : null,
          ]
            .filter(Boolean)
            .join(", ")}
          title={[w.name, w.cwd, `${device} · ${online ? "online" : "offline"}`]
            .filter(Boolean)
            .join("\n")}
          onClick={() => {
            session.onSelectWorkspace(w.id);
            if (floating) onDismiss();
          }}
        >
          <span className="wb-dot" data-tone={archived ? "idle" : online ? status : "offline"} />
          <span className="wb-clip">{w.name}</span>
          {(w.task || w.hostId !== "local" || !online) && (
            <span
              className="wb-tree-device wb-clip"
              title={`${device} · ${online ? "online" : "offline"}`}
            >
              {device}
              {!online && " · offline"}
            </span>
          )}
          {w.projectLink?.role === "worker" && w.projectLink.isolated && (
            <span className="wb-tree-device" title="Can see only its own task">
              isolated
            </span>
          )}
          {awaitsUser && (
            <span className="wb-tree-reply" title="Waiting for your reply">
              reply
            </span>
          )}
          {unread > 0 && <span className="wb-tree-unread">{unread}</span>}
        </button>
        <span
          className="wb-tree-time"
          title={new Date(w.lastMessageAt ?? w.createdAt).toLocaleString()}
        >
          {time}
        </span>
        {(!lead || archived || newInFolder) && (
          <div className="wb-tree-row-tools">
            {newInFolder && (
              <IconButton
                icon="plus"
                label={`New workspace in ${w.cwd || device}`}
                disabled={!connected}
                onClick={() => tree.onCreateWorkspaceIn(w.cwd, w.hostId)}
              />
            )}
            {(archived || !lead) && (
              <IconButton
                icon="archive"
                label={`${archived ? "Restore" : "Archive"} ${w.name}`}
                disabled={!connected || running}
                onClick={() =>
                  archived ? session.unarchiveWorkspace(w.id) : session.archiveWorkspace(w.id)
                }
              />
            )}
            {!lead && (
              <IconButton
                icon="trash"
                label={`Delete ${w.name}`}
                disabled={!connected}
                onClick={() => onDeleteWorkspace(w)}
              />
            )}
          </div>
        )}
      </div>
    );
  }

  function archiveFold(
    key: string,
    label: string,
    defaultOpen: boolean,
    body: ReactNode,
    clear?: () => void,
  ) {
    const expanded = archiveOverrides[key] ?? defaultOpen;
    return (
      <div className="wb-tree-archive">
        <div className="wb-tree-archive-head">
          <Fold
            expanded={expanded}
            onToggle={() => setArchiveOverrides((previous) => ({ ...previous, [key]: !expanded }))}
          >
            <span>{label}</span>
          </Fold>
          {expanded && clear && (
            <button type="button" className="wb-tree-clear" disabled={!connected} onClick={clear}>
              Clear
            </button>
          )}
        </div>
        {expanded && body}
      </div>
    );
  }

  function group(g: WorkspaceGroup) {
    const pr = g.project;
    const all = [...g.workspaces, ...g.archived];
    const containsActive = all.some((w) => w.id === activeWsId);
    const wholeGroup = g.label.toLowerCase().includes(query);
    const live = wholeGroup ? g.workspaces : g.workspaces.filter(match);
    const archived = wholeGroup ? g.archived : g.archived.filter(match);
    if (query && !wholeGroup && !live.length && !archived.length) return null;
    if (!pr && !g.temporary && all.length === 1) return row(all[0], true);
    const expanded = g.temporary
      ? tree.groupOverrides[g.key] !== false
      : isGroupExpanded(g, tree.groupOverrides, now, containsActive);
    const first = all[0];
    const cwd = pr?.root ?? first?.cwd ?? "";
    const hostId = pr?.hostId ?? first?.hostId;
    const git = first?.git;
    const branch = git?.branch && !/^(main|master)$/.test(git.branch) ? git.branch : null;
    const actions = !!pr && projectActions === pr.id;
    const addLabel = pr
      ? `New worker in ${pr.name}`
      : g.temporary
        ? "New conversation"
        : `New workspace in ${cwd}`;
    const hasClearableArchive = g.archived.some((w) => w.projectLink?.role !== "lead");
    return (
      <div key={g.key} className="wb-tree-section">
        <div className="wb-tree-group-head">
          <Fold expanded={expanded} onToggle={() => tree.toggleGroup(g.key, !expanded)}>
            <span className="wb-clip" title={cwd || g.label}>
              {g.temporary ? "Conversations" : g.label}
            </span>
            {branch && (
              <span className="wb-tree-branch wb-clip" title={branch}>
                {branch}
              </span>
            )}
            {!expanded && g.running && (
              <span className="wb-dot" data-tone="working" title="Sessions running" />
            )}
          </Fold>
          <div className="wb-tree-group-tools" data-open={actions}>
            {pr && (
              <IconButton
                icon="board"
                label={`Open ${pr.name} Board`}
                onClick={() => {
                  inspector.openBoard(pr.id);
                  if (floating) onDismiss();
                }}
              />
            )}
            {pr?.archivedAt == null && (
              <IconButton
                icon="plus"
                label={addLabel}
                disabled={!connected || !initialized}
                onClick={() => {
                  if (g.temporary) tree.startConversation();
                  else
                    tree.onCreateWorkspaceIn(
                      pr?.taskProject ? "" : cwd,
                      hostId,
                      pr?.taskProject ? pr.id : undefined,
                    );
                }}
              />
            )}
            {pr && (
              <IconButton
                icon="more"
                label={`Actions for ${pr.name}`}
                expanded={actions}
                onClick={() => setProjectActions(actions ? undefined : pr.id)}
              />
            )}
          </div>
        </div>
        {actions && (
          <div className="wb-project-actions" aria-label={`Project actions for ${pr.name}`}>
            <button
              type="button"
              disabled={!connected}
              onClick={() => {
                setProjectActions(undefined);
                onRenameProject(pr);
              }}
            >
              Rename
            </button>
            <button
              type="button"
              disabled={!connected}
              onClick={() => {
                setProjectActions(undefined);
                if (pr.archivedAt != null) tree.onRestoreProject(pr.id);
                else tree.onArchiveProject(pr.id);
              }}
            >
              {pr.archivedAt != null ? "Restore" : "Archive"}
            </button>
            <button
              type="button"
              disabled={!connected}
              onClick={() => {
                setProjectActions(undefined);
                tree.askDeleteProject(pr.id);
              }}
            >
              Delete
            </button>
          </div>
        )}
        {expanded && (
          <>
            {live.map((w) => row(w))}
            {archived.length > 0 &&
              archiveFold(
                g.key,
                `Archived (${archived.length})`,
                archived.some((w) => w.id === activeWsId),
                archived.map((w) => row(w)),
                pr && hasClearableArchive ? () => tree.onPurgeArchived(pr.id) : undefined,
              )}
            {!all.length && <p className="wb-side-message">No sessions.</p>}
          </>
        )}
      </div>
    );
  }

  const projectGroups = groups.filter((g) => g.project);
  const groupedProjects = new Set(projectGroups.map((g) => g.project?.id));
  for (const pr of projects) {
    if (!groupedProjects.has(pr.id))
      projectGroups.push({
        key: `project:${pr.id}`,
        label: pr.name,
        project: pr,
        workspaces: [],
        archived: [],
        running: false,
        lastActive: pr.createdAt,
      });
  }
  const shelved = projectGroups.filter((g) => g.project?.archivedAt != null);
  const folders = groups.filter((g) => !g.project && !g.temporary);
  const temporary = groups.find((g) => g.temporary);
  const looseArchives = tree.archived.filter(match);
  const liveProjects = projectGroups
    .filter((g) => g.project?.archivedAt == null)
    .map(group)
    .filter(Boolean);
  const standalone = folders.map(group).filter(Boolean);
  const archivedProjects = shelved.map(group).filter(Boolean);
  const conversations = temporary && group(temporary);

  function jump(workspaceId: string, messageId: string) {
    if (nav.route.board || nav.route.devices) {
      nav.searches.set(nav.getSnapshot().key, tree.searchQuery);
      tree.setSearchQuery("");
      nav.navigate({ workspace: workspaceId, message: messageId });
    } else tree.openSearchHit(workspaceId, messageId);
    if (floating) onDismiss();
  }

  function startOnDevice(hostId: string, worker: boolean) {
    nav.patch({
      start: "conversation",
      startHost: hostId,
      workerProject: worker ? project?.id : undefined,
    });
  }

  return (
    <>
      {floating && open && (
        <button
          type="button"
          className="wb-primary-backdrop"
          aria-label="Dismiss Primary Side Bar"
          tabIndex={-1}
          onClick={onDismiss}
        />
      )}
      <div
        ref={slot}
        className="wb-primary-slot"
        data-floating={floating}
        style={{ width }}
        hidden={!open}
      >
        <aside className="wb-sidebar" aria-label={viewLabels[view]} id="wb-primary-sidebar">
          <header className="wb-side-head">
            <span>{viewLabels[view]}</span>
            {view === "workspaces" && (
              <IconButton
                icon="plus"
                label="New workspace"
                disabled={!initialized || !connected}
                onClick={tree.onCreateWorkspace}
              />
            )}
            {view === "hosts" && (
              <IconButton
                icon="files"
                label="Browse device files"
                onClick={() => inspector.setDevices(true)}
              />
            )}
          </header>
          {view !== "hosts" && (
            <div className="wb-side-filter">
              {view === "search" ? (
                <input
                  ref={searchInput}
                  id="wb-history-search"
                  className="wb-side-input"
                  type="search"
                  aria-label="Search workspace history"
                  placeholder="Search history"
                  value={tree.searchQuery}
                  onChange={(e) => tree.setSearchQuery(e.target.value)}
                />
              ) : (
                <input
                  className="wb-side-input"
                  type="search"
                  aria-label="Filter workspaces"
                  placeholder="Filter"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              )}
            </div>
          )}
          <div className="wb-side-scroll">
            {view === "workspaces" && (
              <>
                {liveProjects.length > 0 && <section aria-label="Projects">{liveProjects}</section>}
                {conversations && <section aria-label="Conversations">{conversations}</section>}
                {standalone.length > 0 && (
                  <section aria-label="Standalone">
                    <h2 className="wb-tree-heading">Standalone</h2>
                    {standalone}
                  </section>
                )}
                {archivedProjects.length > 0 &&
                  archiveFold(
                    "archived-projects",
                    "Archived projects",
                    shelved.some((g) =>
                      [...g.workspaces, ...g.archived].some((w) => w.id === activeWsId),
                    ),
                    archivedProjects,
                  )}
                {looseArchives.length > 0 &&
                  archiveFold(
                    "archived-sessions",
                    `Archived (${looseArchives.length})`,
                    looseArchives.some((w) => w.id === activeWsId),
                    looseArchives.map((w) => row(w)),
                    looseArchives.some(
                      (w) =>
                        w.projectLink?.role !== "lead" ||
                        !groupedProjects.has(w.projectLink.projectId),
                    )
                      ? () => tree.onPurgeArchived(null)
                      : undefined,
                  )}
                {!liveProjects.length &&
                  !conversations &&
                  !standalone.length &&
                  !archivedProjects.length &&
                  !looseArchives.length && (
                    <p className="wb-side-message">
                      {query
                        ? "No matching workspaces."
                        : initialized
                          ? "No workspaces yet."
                          : connected
                            ? "Loading workspaces…"
                            : "Connecting to center…"}
                    </p>
                  )}
              </>
            )}
            {view === "search" &&
              (!search ? (
                <p className="wb-side-message">Search across devices and archived sessions.</p>
              ) : tree.searchHits === null ? (
                <p className="wb-side-message" role="status">
                  {connected ? "Searching…" : "Reconnect to search history."}
                </p>
              ) : tree.searchHits.length === 0 ? (
                <p className="wb-side-message" role="status">
                  No results found.
                </p>
              ) : (
                tree.searchHits.map((hit, index) => {
                  const workspace = workspaces.find((w) => w.id === hit.workspaceId);
                  return (
                    <button
                      type="button"
                      className="wb-history-hit"
                      key={`${hit.workspaceId}:${hit.messageId}:${index}`}
                      onClick={() => jump(hit.workspaceId, hit.messageId)}
                    >
                      <span className="wb-history-top">
                        <strong className="wb-clip">{hit.workspaceName}</strong>
                        <time dateTime={new Date(hit.timestamp).toISOString()}>
                          {formatRelative(hit.timestamp, now)}
                        </time>
                      </span>
                      {workspace && (
                        <span className="wb-tree-device wb-clip">
                          {deviceName(workspace.hostId)}
                        </span>
                      )}
                      <span className="wb-history-excerpt">
                        <SearchExcerpt text={hit.snippet} query={search} />
                      </span>
                    </button>
                  );
                })
              ))}
            {view === "hosts" && (
              <>
                {hosts.map((host) => {
                  const online = connected && host.connected;
                  const localMetrics = server.systemStatus;
                  const metrics = online
                    ? host.type === "local" && localMetrics && "cpuUsage" in localMetrics
                      ? localMetrics
                      : host.metrics
                    : undefined;
                  const available = online && host.taskChat;
                  const worker = workerTargets.devices.some((device) => device.id === host.id);
                  const name = deviceLabel(host, hosts);
                  return (
                    <section key={host.id} className="wb-host-row" aria-label={name}>
                      <div className="wb-host-head">
                        <span className="wb-dot" data-tone={online ? "online" : "offline"} />
                        <strong className="wb-clip">{name}</strong>
                        <span>
                          {online ? (host.type === "local" ? "local" : "online") : "offline"}
                        </span>
                      </div>
                      {metrics && (
                        <div className="wb-host-metrics">
                          CPU {Math.round(metrics.cpuUsage)}%
                          {metrics.memTotal > 0 &&
                            ` · Mem ${Math.round((100 * metrics.memUsed) / metrics.memTotal)}%`}
                        </div>
                      )}
                      <div className="wb-host-actions">
                        {host.taskChat && (
                          <button
                            type="button"
                            disabled={!available}
                            onClick={() => startOnDevice(host.id, false)}
                          >
                            New conversation
                          </button>
                        )}
                        {worker && (
                          <button
                            type="button"
                            disabled={!available}
                            onClick={() => startOnDevice(host.id, true)}
                          >
                            New worker
                          </button>
                        )}
                      </div>
                    </section>
                  );
                })}
                {!hosts.length && <p className="wb-side-message">No devices registered.</p>}
              </>
            )}
          </div>
        </aside>
        <div
          className="wb-primary-resizer"
          role="separator"
          aria-label="Primary Side Bar width"
          aria-orientation="vertical"
          aria-controls="wb-primary-sidebar"
          aria-valuemin={minWidth}
          aria-valuemax={maxWidth}
          aria-valuenow={width}
          tabIndex={0}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture?.(e.pointerId);
            drag.current = {
              pointer: e.pointerId,
              startX: e.clientX,
              width: slot.current?.offsetWidth || width,
            };
          }}
          onPointerMove={(e) => {
            const start = drag.current;
            if (start?.pointer === e.pointerId) narrowWidth(start.width + e.clientX - start.startX);
          }}
          onPointerUp={() => {
            drag.current = null;
          }}
          onPointerCancel={() => {
            drag.current = null;
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
          onDoubleClick={() => narrowWidth(initialWidth)}
          onKeyDown={(e) => {
            const displayed = slot.current?.offsetWidth || width;
            const next = new Map([
              ["ArrowLeft", displayed - 10],
              ["ArrowRight", displayed + 10],
              ["Home", minWidth],
              ["End", maxWidth],
              ["Enter", initialWidth],
            ]).get(e.key);
            if (next === undefined) return;
            e.preventDefault();
            narrowWidth(next);
          }}
        />
      </div>
    </>
  );
}
