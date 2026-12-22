import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { ThemeProps } from "../../appearance";
import { BRAND_NAME } from "../../core/brand";
import { workerDevices } from "../../core/conversation";
import { deviceLabel } from "../../core/device-label";
import { formatRelative } from "../../format";
import type { WorkspaceGroup } from "../../sidebar/groups";
import type { Project, Workspace } from "../../state/useServer";
import { SurfaceContext } from "../../surface/surface-context";
import { YokeLogo } from "../../ui/YokeLogo";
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

export function usePrimarySidebar(secondaryOpen: boolean, viewOpen = false) {
  const viewportWidth = useSyncExternalStore(subscribeViewport, () => window.innerWidth);
  const floating = viewOpen || viewportWidth <= 680 || (secondaryOpen && viewportWidth <= 1100);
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
  controls,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  expanded?: boolean;
  controls?: string;
}) {
  return (
    <button
      type="button"
      className="wb-mini-button"
      aria-label={label}
      title={label}
      aria-expanded={expanded}
      aria-controls={controls}
      disabled={disabled}
      onClick={onClick}
    >
      <WbIcon name={icon} size={13} />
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
  project,
  open,
  floating,
  onDismiss,
  onShowProject,
  onStartWorker,
  onOpenWorkspace,
  onOpenBoard,
  onSearchHit,
  onRenameProject,
  onDeleteWorkspace,
}: ThemeProps & {
  view: SidebarView;
  project?: Project;
  open: boolean;
  floating: boolean;
  onDismiss: () => void;
  onShowProject: (id?: string) => void;
  onStartWorker: (project: Project) => void;
  onOpenWorkspace: (id: string) => void;
  onOpenBoard: (id: string) => void;
  onSearchHit: (workspaceId: string, messageId: string) => void;
  onRenameProject: (project: Project) => void;
  onDeleteWorkspace: (workspace: Workspace) => void;
}) {
  const [width, setWidth] = useState(initialWidth);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [archiveOverrides, setArchiveOverrides] = useState<Record<string, boolean>>({});
  const [projectActions, setProjectActions] = useState<string>();
  const archiveId = useId();
  const actionsId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; startX: number; width: number } | null>(null);
  const { connected, initialized } = server;
  const { surfaces } = useContext(SurfaceContext);
  const { activeWsId } = session;
  const { workspaces, groups, hosts, projects } = tree;
  const scope = project ? `project:${project.id}` : view;
  const filter = filters[scope] ?? "";
  const query = filter.trim().toLowerCase();
  const search = tree.searchQuery.trim();
  const now = Date.now();
  const workerProject = inspector.boardProject ?? session.activeProject;
  const workerTargets = workerDevices(workerProject, workspaces, hosts);
  const operable = connected && initialized;
  const conversations = view === "conversations";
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
    if (list.current) list.current.scrollTop = 0;
  }, [scope]);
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

  const deviceName = (id: string) => {
    const host = hosts.find((device) => device.id === id);
    return host ? deviceLabel(host, hosts) : id;
  };
  const match = (w: Workspace) =>
    !query || `${w.name} ${w.cwd} ${deviceName(w.hostId)}`.toLowerCase().includes(query);

  function row(w: Workspace) {
    const active = w.id === activeWsId;
    const archived = w.archivedAt != null;
    const link = conversations ? undefined : w.projectLink;
    const lead = link?.role === "lead";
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
    const role = lead
      ? "Leader"
      : w.view?.mode === "standalone"
        ? "View"
        : link
          ? "Worker"
          : undefined;
    const folder = conversations && !w.task ? w.cwd : "";
    const deviceStatus = `${device} · ${online ? "online" : "offline"}`;
    const showDevice = w.task || w.hostId !== "local" || !online || (conversations && !folder);
    const subtitle = [
      folder && (folder.split(/[\\/]/).filter(Boolean).pop() ?? folder),
      showDevice && (online ? device : `${device} · offline`),
    ]
      .filter(Boolean)
      .join(" · ");
    const time = formatRelative(w.lastMessageAt ?? w.createdAt, now)
      .replace(/ ago$/, "")
      .replace("just now", "now");
    return (
      <div
        key={w.id}
        className="wb-tree-row"
        data-current={active}
        data-archived={archived}
        data-conversation={conversations}
      >
        <button
          type="button"
          className="wb-tree-open"
          aria-current={active || undefined}
          aria-label={w.name}
          aria-description={[
            role,
            folder,
            device,
            online ? "online" : "offline",
            awaitsUser ? "waiting for your reply" : null,
            unread > 0 ? `${unread} unread messages` : null,
            archived ? "archived" : null,
          ]
            .filter(Boolean)
            .join(", ")}
          title={[w.name, w.cwd, deviceStatus].filter(Boolean).join("\n")}
          onClick={() => {
            onOpenWorkspace(w.id);
            if (floating) onDismiss();
          }}
        >
          <span className="wb-dot" data-tone={archived ? "idle" : online ? status : "offline"} />
          <span className="wb-tree-label">
            {w.view && (
              <span className="plugin-workspace-mark" role="img" aria-label="Application workspace">
                <WbIcon name="view" size={14} />
              </span>
            )}
            <span className="wb-clip">{w.name}</span>
            {subtitle && <span className="wb-tree-device wb-clip">{subtitle}</span>}
          </span>
          {lead && <span className="wb-tree-role">Leader</span>}
          {link?.role === "worker" && link.isolated && (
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
        {(!lead || archived) && (
          <div className="wb-tree-row-tools">
            {folder && (
              <IconButton
                icon="plus"
                label={`New workspace in ${folder}`}
                disabled={!operable}
                onClick={() => tree.onCreateWorkspaceIn(w.cwd, w.hostId)}
              />
            )}
            <IconButton
              icon="archive"
              label={`${archived ? "Restore" : "Archive"} ${w.name}`}
              disabled={!connected || running}
              onClick={() =>
                archived ? session.unarchiveWorkspace(w.id) : session.archiveWorkspace(w.id)
              }
            />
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

  function archiveFold(label: string, defaultOpen: boolean, body: ReactNode, clear?: () => void) {
    const expanded = archiveOverrides[scope] ?? defaultOpen;
    return (
      <div className="wb-tree-archive">
        <div className="wb-tree-archive-head">
          <button
            type="button"
            className="wb-tree-fold"
            aria-expanded={expanded}
            aria-controls={archiveId}
            onClick={() => setArchiveOverrides((previous) => ({ ...previous, [scope]: !expanded }))}
          >
            <span className="wb-tree-chevron" data-expanded={expanded}>
              <WbIcon name="chevron" size={12} />
            </span>
            {label}
          </button>
          {expanded && clear && (
            <button type="button" className="wb-tree-clear" disabled={!connected} onClick={clear}>
              Clear
            </button>
          )}
        </div>
        <div id={archiveId} hidden={!expanded}>
          {expanded && body}
        </div>
      </div>
    );
  }

  function showProject(id?: string) {
    setProjectActions(undefined);
    onShowProject(id);
    filterInput.current?.focus();
  }

  function projectTools(pr: Project, className: string) {
    const expanded = projectActions === pr.id;
    return (
      <div className={className} data-open={expanded}>
        <IconButton
          icon="board"
          label={`Open ${pr.name} Board`}
          onClick={() => {
            onOpenBoard(pr.id);
            if (floating) onDismiss();
          }}
        />
        {pr.archivedAt == null && (
          <IconButton
            icon="plus"
            label={`New worker in ${pr.name}`}
            disabled={!operable}
            onClick={() => onStartWorker(pr)}
          />
        )}
        <IconButton
          icon="more"
          label={`Actions for ${pr.name}`}
          expanded={expanded}
          controls={expanded ? actionsId : undefined}
          onClick={() => setProjectActions(expanded ? undefined : pr.id)}
        />
      </div>
    );
  }

  function projectOptions(pr: Project) {
    if (projectActions !== pr.id) return null;
    return (
      <div
        id={actionsId}
        role="group"
        className="wb-project-actions"
        aria-label={`Project actions for ${pr.name}`}
      >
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
    );
  }

  function projectRow(pr: Project, group?: WorkspaceGroup) {
    const sessions = [...(group?.workspaces ?? []), ...(group?.archived ?? [])];
    const unread = sessions.reduce(
      (sum, w) => sum + (w.id === activeWsId ? 0 : (w.unread ?? 0)),
      0,
    );
    const replies =
      group?.workspaces.filter(
        (w) => w.id !== activeWsId && w.awaitsUser && !w.agents.some(isAgentActive),
      ).length ?? 0;
    const status = group?.running ? "Sessions running" : "Idle";
    const replyStatus =
      replies === 1
        ? "1 session waiting for your reply"
        : `${replies} sessions waiting for your reply`;
    return (
      <div key={pr.id}>
        <div className="wb-tree-row wb-project-row">
          <button
            type="button"
            className="wb-tree-open"
            aria-label={pr.name}
            aria-description={[
              status,
              replies > 0 && replyStatus,
              unread > 0 && `${unread} unread messages`,
              pr.archivedAt != null && "archived",
            ]
              .filter(Boolean)
              .join(", ")}
            title={[pr.name, pr.root].filter(Boolean).join("\n")}
            onClick={() => showProject(pr.id)}
          >
            <span
              className="wb-dot"
              data-tone={group?.running ? "working" : "idle"}
              title={status}
            />
            <span className="wb-project-name wb-clip">{pr.name}</span>
            {replies > 0 && (
              <span className="wb-tree-reply" title={replyStatus}>
                reply
              </span>
            )}
            {unread > 0 && <span className="wb-tree-unread">{unread}</span>}
            <span className="wb-project-chevron">
              <WbIcon name="chevron" size={12} />
            </span>
          </button>
          {projectTools(pr, "wb-tree-row-tools")}
        </div>
        {projectOptions(pr)}
      </div>
    );
  }

  const projectGroups = new Map(
    groups.flatMap((group) => (group.project ? [[group.project.id, group] as const] : [])),
  );
  const group = project && projectGroups.get(project.id);
  const showProjects = view === "projects" && !project;
  const visibleProjects = showProjects
    ? projects
        .filter((pr) => `${pr.name} ${pr.root}`.toLowerCase().includes(query))
        .sort(
          (a, b) =>
            (projectGroups.get(b.id)?.lastActive ?? b.createdAt) -
            (projectGroups.get(a.id)?.lastActive ?? a.createdAt),
        )
    : [];
  const liveProjects = visibleProjects.filter((pr) => pr.archivedAt == null);
  const archivedProjects = visibleProjects.filter((pr) => pr.archivedAt != null);
  const projectArchives = group?.archived ?? [];
  const sessions = conversations
    ? session.sortedWorkspaces.filter(
        (w) =>
          w.archivedAt == null && (!w.projectLink || !projectGroups.has(w.projectLink.projectId)),
      )
    : [
        ...projectArchives.filter((w) => w.projectLink?.role === "lead"),
        ...(group?.workspaces ?? []),
      ];
  const archivedSessions = conversations
    ? tree.archived
    : projectArchives.filter((w) => w.projectLink?.role !== "lead");
  const visibleSessions = sessions.filter(match);
  const visibleArchives = archivedSessions.filter(match);

  function startOnDevice(hostId: string, worker: boolean) {
    nav.patch({
      start: "conversation",
      startHost: hostId,
      workerProject: worker ? workerProject?.id : undefined,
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
          <div className="wb-side-brand">
            <YokeLogo />
            {BRAND_NAME}
          </div>
          <header className="wb-side-head">
            {view === "projects" ? (
              <nav className="wb-breadcrumb" aria-label="Project breadcrumb">
                <ol>
                  <li>
                    {project ? (
                      <button type="button" onClick={() => showProject()}>
                        Projects
                      </button>
                    ) : (
                      <span aria-current="page">Projects</span>
                    )}
                  </li>
                  {project && (
                    <li>
                      <span aria-hidden="true">/</span>
                      <span className="wb-clip" aria-current="page" title={project.name}>
                        {project.name}
                      </span>
                    </li>
                  )}
                </ol>
              </nav>
            ) : (
              <span className="wb-clip">{viewLabels[view]}</span>
            )}
            {project && projectTools(project, "wb-side-tools")}
            {showProjects && (
              <IconButton
                icon="plus"
                label="New project"
                disabled={!operable}
                onClick={tree.startProject}
              />
            )}
            {conversations && (
              <div className="wb-side-tools">
                <IconButton
                  icon="plus"
                  label="New conversation"
                  disabled={!operable}
                  onClick={tree.startConversation}
                />
                <IconButton
                  icon="projects"
                  label="New workspace"
                  disabled={!operable}
                  onClick={() => tree.onCreateWorkspaceIn("~")}
                />
              </div>
            )}
            {view === "hosts" && (
              <IconButton
                icon="files"
                label="Browse device files"
                onClick={() => inspector.setDevices(true)}
              />
            )}
          </header>
          {project && projectOptions(project)}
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
                  ref={filterInput}
                  className="wb-side-input"
                  type="search"
                  aria-label={showProjects ? "Filter projects" : "Filter sessions"}
                  placeholder="Filter"
                  value={filter}
                  onChange={(e) => setFilters({ ...filters, [scope]: e.target.value })}
                />
              )}
            </div>
          )}
          <div className="wb-side-scroll" ref={list}>
            {showProjects && (
              <>
                {liveProjects.length > 0 && (
                  <section aria-label="Projects">
                    {liveProjects.map((pr) => projectRow(pr, projectGroups.get(pr.id)))}
                  </section>
                )}
                {archivedProjects.length > 0 &&
                  archiveFold(
                    "Archived projects",
                    false,
                    archivedProjects.map((pr) => projectRow(pr, projectGroups.get(pr.id))),
                  )}
                {visibleProjects.length === 0 && (
                  <p className="wb-side-message">
                    {query
                      ? "No matching projects."
                      : initialized
                        ? "No projects yet."
                        : connected
                          ? "Loading projects…"
                          : "Connecting to center…"}
                  </p>
                )}
              </>
            )}
            {(project || conversations) && (
              <>
                {visibleSessions.length > 0 && (
                  <section aria-label={project ? `${project.name} sessions` : "Conversations"}>
                    {visibleSessions.map(row)}
                  </section>
                )}
                {visibleArchives.length > 0 &&
                  archiveFold(
                    `Archived (${visibleArchives.length})`,
                    archivedSessions.some((w) => w.id === activeWsId),
                    visibleArchives.map(row),
                    () => tree.onPurgeArchived(project?.id ?? null),
                  )}
                {!visibleSessions.length && !visibleArchives.length && (
                  <p className="wb-side-message">
                    {query
                      ? "No matching sessions."
                      : project
                        ? "No sessions."
                        : "No conversations yet."}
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
                      onClick={() => onSearchHit(hit.workspaceId, hit.messageId)}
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
                        {surfaces.some((surface) => surface.hostId === host.id) && (
                          <button type="button" onClick={() => inspector.setDevices(true)}>
                            Live view
                          </button>
                        )}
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
