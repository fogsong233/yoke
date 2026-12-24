import {
  PluginApprovals,
  PluginTriggers,
  PluginProbes,
  PluginPageHeader,
  PluginWorkspace,
  pluginViewTitle,
  usePluginPresentation,
  ViewToggle,
} from "../../plugin/PluginView";
import { useEffect, useRef, useState } from "react";
import type { ThemeProps } from "../../appearance";
import { routeHash, type Route } from "../../core/navigation";
import type { Project, Workspace } from "../../state/useServer";
import { ActivityBar, type SidebarView } from "./ActivityBar";
import { BoardStage } from "./BoardStage";
import { CommandPalette, type Command } from "./CommandPalette";
import { Composer } from "./Composer";
import { InspectorDock } from "./InspectorDock";
import { Sidebar, usePrimarySidebar } from "./Sidebar";
import { StageHeader } from "./StageHeader";
import { StartStage, WorkspaceDialogs, type WorkspaceOperation } from "./StartStage";
import { StatusBar } from "./StatusBar";
import { StreamView } from "./StreamView";
import { Titlebar } from "./Titlebar";
import { WbIcon } from "./icons";
import { useEditorTabs } from "./useEditorTabs";

type SidebarSelection = { view: SidebarView; projectId?: string };

function workspaceSidebar(projectId?: string): SidebarSelection {
  return projectId ? { view: "projects", projectId } : { view: "conversations" };
}

export function Shell(props: ThemeProps) {
  const { nav, server, controllers, openSettings, drafts } = props;
  const { session, inspector, tree, notice, notify, takeSnapshot } = controllers;
  const tabs = useEditorTabs(props);
  const [sidebar, setSidebar] = useState<SidebarSelection>({ view: "projects" });
  const { view } = sidebar;
  const sidebarProject = tree.projects.find((project) => project.id === sidebar.projectId);
  const previousNavigation = useRef<{
    key?: number;
    route?: Route;
    workspaceId?: string;
    projectId?: string;
    leader?: boolean;
  }>({});
  const [launcher, setLauncher] = useState<{ mode: "menu" | "palette"; query?: string } | null>(
    null,
  );
  const [operation, setOperation] = useState<WorkspaceOperation | null>(null);
  const [telemetryOpen, setTelemetryOpen] = useState(false);
  const [taskWorkspace, setTaskWorkspace] = useState<string | null>(null);
  const [viewWorkspace, setViewWorkspace] = useState<string | null>(null);
  const { activeWs, activeWsId, activeProject } = session;
  const pluginState = activeWsId ? server.pluginStates?.[activeWsId] : undefined;
  const plugin = usePluginPresentation(activeWs);
  const standalone = plugin.standalone && !inspector.boardProject;
  const viewTitle = pluginViewTitle(pluginState, activeWs);
  const tasksOpen =
    taskWorkspace !== null &&
    taskWorkspace === activeWsId &&
    !inspector.devicesOpen &&
    !inspector.openPanel;
  const viewOpen =
    plugin.launcher &&
    viewWorkspace !== null &&
    viewWorkspace === activeWsId &&
    !inspector.devicesOpen &&
    !inspector.openPanel &&
    !tasksOpen;
  const secondaryOpen =
    tasksOpen ||
    viewOpen ||
    inspector.devicesOpen ||
    !!inspector.openPanel ||
    !!inspector.taskSearch;
  const {
    open: primaryOpen,
    setOpen: setPrimaryOpen,
    floating,
    dismiss,
  } = usePrimarySidebar(secondaryOpen, standalone);
  const creating = !!tree.start || !!tree.showCreate;
  const operable = server.connected && server.initialized;
  const modal = !!(
    nav.route.settings ||
    creating ||
    tree.deletingProject ||
    tree.purgeBody ||
    operation ||
    session.addAgentFor ||
    inspector.searchPromptOpen ||
    tree.upgradeOpen
  );
  const archived = activeWs?.archivedAt != null;
  const hasFiles = !!activeWs && !activeWs.task;
  const boardTarget =
    activeProject ?? sidebarProject ?? (tree.projects.length === 1 ? tree.projects[0] : undefined);
  const { key: historyKey, route } = nav.getSnapshot();
  const workspaceId = activeWs?.id;
  const projectId = activeProject?.id;
  const leader = activeWs?.projectLink?.role === "lead";
  const { workspaceIds } = drafts;

  useEffect(() => {
    if (taskWorkspace !== null && !tasksOpen) setTaskWorkspace(null);
  }, [taskWorkspace, tasksOpen]);
  useEffect(() => {
    if (viewWorkspace !== null && !viewOpen) setViewWorkspace(null);
  }, [viewWorkspace, viewOpen]);
  useEffect(() => {
    const previous = previousNavigation.current;
    const openedDrawer =
      route.drawer && (!previous.route?.drawer || route.workspace !== previous.route.workspace);
    const restoredSearch =
      historyKey !== previous.key &&
      nav.searches.has(historyKey) &&
      (!previous.route || routeHash(route) !== routeHash(previous.route));
    previousNavigation.current = {
      key: historyKey,
      route,
      workspaceId: workspaceId ?? previous.workspaceId,
      projectId: workspaceId ? projectId : previous.projectId,
      leader: workspaceId ? leader : previous.leader,
    };
    if (openedDrawer) {
      setSidebar(workspaceId ? workspaceSidebar(projectId) : { view: "projects" });
      setPrimaryOpen(true);
    } else if (restoredSearch) {
      setSidebar({ view: "search" });
      setPrimaryOpen(true);
    } else if (
      workspaceId &&
      (workspaceId !== previous.workspaceId || (projectId && projectId !== previous.projectId))
    ) {
      const removedLeader =
        previous.leader && previous.workspaceId && !workspaceIds.has(previous.workspaceId);
      setSidebar((current) =>
        removedLeader && current.projectId && current.projectId === previous.projectId
          ? current
          : workspaceSidebar(projectId),
      );
    }
  }, [workspaceId, projectId, leader, workspaceIds, historyKey, route, nav, setPrimaryOpen]);
  useEffect(() => {
    if (sidebar.projectId && !sidebarProject)
      setSidebar((current) =>
        current.projectId === sidebar.projectId ? { view: "projects" } : current,
      );
  }, [sidebar.projectId, sidebarProject]);
  useEffect(() => {
    if (!operation) return;
    const entries = operation.kind === "rename-project" ? tree.projects : server.workspaces;
    if (!entries.some((entry) => entry.id === operation.id)) setOperation(null);
  }, [operation, tree.projects, server.workspaces]);

  function showView(next: SidebarView) {
    if (next === "search" && view === "search" && primaryOpen)
      document.getElementById("wb-history-search")?.focus();
    if (view !== next) setSidebar({ view: next });
    setPrimaryOpen(true);
  }

  function toggleView(next: SidebarView) {
    if (primaryOpen && view === next) setPrimaryOpen(false);
    else showView(next);
  }

  function revealWorkspace(workspace: Workspace) {
    const id = workspace.projectLink?.projectId;
    setSidebar(
      workspaceSidebar(tree.projects.some((project) => project.id === id) ? id : undefined),
    );
  }

  function openSearchHit(id: string, messageId: string) {
    const workspace = server.workspaces.find((w) => w.id === id);
    if (workspace) revealWorkspace(workspace);
    if (nav.route.board || nav.route.devices) {
      nav.searches.set(nav.getSnapshot().key, tree.searchQuery);
      tree.setSearchQuery("");
      nav.navigate({ workspace: id, message: messageId });
    } else tree.openSearchHit(id, messageId);
    if (floating) dismiss();
  }

  function toggleTasks() {
    if (tasksOpen) setTaskWorkspace(null);
    else if (activeWsId) {
      setViewWorkspace(null);
      if (inspector.devicesOpen) inspector.setDevices(false);
      if (inspector.openPanel) inspector.closePanel();
      setTaskWorkspace(activeWsId);
    }
  }

  function togglePluginView() {
    if (viewOpen) setViewWorkspace(null);
    else if (activeWsId && plugin.launcher) {
      setTaskWorkspace(null);
      if (inspector.devicesOpen) inspector.setDevices(false);
      if (inspector.openPanel) inspector.closePanel();
      setViewWorkspace(activeWsId);
    }
  }

  function showPanel(panel: "files" | "changes") {
    setTaskWorkspace(null);
    setViewWorkspace(null);
    if (inspector.devicesOpen) inspector.setDevices(false);
    inspector.selectPanel(panel);
  }

  function toggleSecondary() {
    if (tasksOpen) setTaskWorkspace(null);
    else if (viewOpen) setViewWorkspace(null);
    else if (inspector.devicesOpen) inspector.setDevices(false);
    else if (inspector.openPanel) inspector.closePanel();
    else if (inspector.taskSearch) inspector.cancelTaskSearch();
    else if (hasFiles) showPanel("files");
    else if (activeWs) toggleTasks();
    else inspector.setDevices(true);
  }

  function showSettings() {
    if (server.initialized) openSettings();
    else nav.patch({ settings: "Appearance" });
  }

  function toggleBoard() {
    if (inspector.boardProjectId) tabs.closeBoard();
    else if (boardTarget) tabs.openBoard(boardTarget.id);
    else if (tree.projects.length > 0) setLauncher({ mode: "palette", query: "board" });
  }

  function beginRename(project: Project) {
    setOperation({ kind: "rename-project", id: project.id });
  }

  function beginDelete(workspace: Workspace) {
    const lead =
      workspace.projectLink?.role === "lead" ? workspace.projectLink.projectId : undefined;
    if (lead && tree.projects.some((project) => project.id === lead)) tree.askDeleteProject(lead);
    else setOperation({ kind: "delete-workspace", id: workspace.id });
  }

  const togglePrimary = () => setPrimaryOpen((open) => !open);
  const togglePalette = () =>
    setLauncher((current) => (current?.mode === "palette" ? null : { mode: "palette" }));
  const toggleTelemetry = () => setTelemetryOpen((open) => !open);
  const showDevices = () => inspector.setDevices(true);
  const startWorker = (project: Project) => {
    if (project.archivedAt != null) return;
    const host =
      project.hostId ??
      server.workspaces.find((w) => w.id === project.leadWorkspaceId)?.hostId ??
      server.workspaces.find((w) => w.projectLink?.projectId === project.id)?.hostId;
    tree.onCreateWorkspaceIn(
      project.taskProject ? "" : project.root,
      host,
      project.taskProject ? project.id : undefined,
    );
  };

  const commandProject = inspector.boardProject ?? activeProject;
  const clearableArchive = commandProject
    ? tree.groups
        .find((group) => group.project?.id === commandProject.id)
        ?.archived.some((w) => w.projectLink?.role !== "lead")
    : tree.archived.length > 0;
  const commands: Command[] = [
    {
      id: "workspace.new",
      title: "New workspace",
      icon: "plus",
      disabled: !operable,
      run: tree.onCreateWorkspace,
    },
    {
      id: "conversation.new",
      title: "New conversation",
      icon: "chat",
      keywords: "temporary task",
      disabled: !operable,
      run: tree.startConversation,
    },
    {
      id: "project.new",
      title: "New project",
      icon: "plus",
      disabled: !operable,
      run: tree.startProject,
    },
    {
      id: "worker.new",
      title: "New worker",
      icon: "plus",
      disabled: !operable || !commandProject || commandProject.archivedAt != null,
      run: () => {
        if (commandProject) startWorker(commandProject);
      },
    },
    {
      id: "project.rename",
      title: "Rename project",
      icon: "edit",
      disabled: !operable || !commandProject,
      run: () => {
        if (commandProject) beginRename(commandProject);
      },
    },
    {
      id: "project.archive",
      title: commandProject?.archivedAt != null ? "Restore project" : "Archive project",
      icon: "archive",
      disabled: !operable || !commandProject,
      run: () => {
        if (!commandProject) return;
        if (commandProject.archivedAt != null) tree.onRestoreProject(commandProject.id);
        else tree.onArchiveProject(commandProject.id);
      },
    },
    {
      id: "project.delete",
      title: "Delete project",
      icon: "trash",
      disabled: !operable || !commandProject,
      run: () => {
        if (commandProject) tree.askDeleteProject(commandProject.id);
      },
    },
    {
      id: "workspace.archive",
      title: archived ? "Restore workspace" : "Archive workspace",
      icon: "archive",
      disabled:
        !operable || !activeWs || (!archived && (!session.canArchive || session.isAnyRunning)),
      run: () => {
        if (activeWs)
          (archived ? session.unarchiveWorkspace : session.archiveWorkspace)(activeWs.id);
      },
    },
    {
      id: "workspace.delete",
      title: "Delete workspace",
      icon: "trash",
      disabled: !operable || !activeWs,
      run: () => {
        if (activeWs) beginDelete(activeWs);
      },
    },
    {
      id: "archive.clear",
      title: "Clear archived sessions",
      detail: commandProject?.name,
      icon: "trash",
      disabled: !operable || !clearableArchive,
      run: () => tree.onPurgeArchived(commandProject?.id ?? null),
    },
    {
      id: "view.projects",
      title: "Show Projects",
      icon: "projects",
      run: () => showView("projects"),
    },
    {
      id: "view.conversations",
      title: "Show Conversations",
      icon: "chat",
      run: () => showView("conversations"),
    },
    { id: "view.primary", title: "Toggle Primary Side Bar", icon: "sidebar", run: togglePrimary },
    {
      id: "view.secondary",
      title: "Toggle Secondary Side Bar",
      icon: "inspector",
      run: toggleSecondary,
    },
    {
      id: "view.search",
      title: "Search history",
      icon: "search",
      keywords: "messages archived devices",
      run: () => showView("search"),
    },
    {
      id: "view.hosts",
      title: "Show Hosts",
      icon: "hosts",
      keywords: "devices",
      run: () => showView("hosts"),
    },
    {
      id: "view.board",
      title: inspector.boardProjectId ? "Close Project Board" : "Open Project Board",
      icon: "board",
      disabled: !boardTarget && !inspector.boardProjectId,
      run: toggleBoard,
    },
    {
      id: "view.files",
      title: "Open Files",
      icon: "files",
      disabled: !hasFiles,
      run: () => showPanel("files"),
    },
    {
      id: "view.changes",
      title: "Open Changes",
      icon: "changes",
      keywords: "diff",
      disabled: !hasFiles,
      run: () => showPanel("changes"),
    },
    {
      id: "view.tasks",
      title: tasksOpen ? "Close Tasks" : "Open Tasks",
      icon: "tasks",
      disabled: !activeWs,
      run: toggleTasks,
    },
    {
      id: "view.plugin",
      title: viewOpen ? "Close View" : "Open View",
      icon: "view",
      disabled: !plugin.launcher,
      run: togglePluginView,
    },
    {
      id: "view.devices",
      title: "Browse device files",
      icon: "hosts",
      keywords: "share P2P",
      run: showDevices,
    },
    {
      id: "view.sent",
      title: "My messages",
      icon: "chat",
      disabled: !activeWs || !!inspector.boardProjectId,
      run: () => session.setShowingSent(!session.showingSent),
    },
    {
      id: "view.agents",
      title: "Show session agents",
      icon: "layers",
      disabled: !activeWs || plugin.standalone || !!inspector.boardProjectId,
      run: () => session.openAgents(),
    },
    {
      id: "agent.add",
      title: "Add agent",
      icon: "plus",
      disabled:
        !operable ||
        !activeWs ||
        plugin.standalone ||
        archived ||
        !!inspector.boardProjectId ||
        session.missingDevice ||
        session.device?.connected === false,
      run: () => session.setAddAgentFor(activeWsId),
    },
    { id: "view.settings", title: "Settings", icon: "settings", run: showSettings },
    {
      id: "view.appearance",
      title: "Appearance settings",
      icon: "settings",
      run: () => nav.patch({ settings: "Appearance" }),
    },
    {
      id: "view.p2p",
      title: "P2P connection status",
      icon: "hosts",
      disabled: !server.initialized,
      run: () => nav.patch({ settings: "P2P" }),
    },
    {
      id: "view.telemetry",
      title: "Telemetry and quotas",
      icon: "settings",
      keywords: "account usage CPU memory",
      run: () => setTelemetryOpen(true),
    },
    {
      id: "developer.replay",
      title: "Replay rendering demo",
      icon: "play",
      disabled: !server.initialized,
      run: tree.onReplayDemo,
    },
    { id: "developer.snapshot", title: "Save layout snapshot", icon: "copy", run: takeSnapshot },
  ];

  if (launcher?.mode === "palette") {
    const destinations: Command[] = [
      ...session.sortedWorkspaces.map((w): Command => ({
        id: `workspace:${w.id}`,
        title: w.name,
        detail: [w.cwd, w.hostId, w.archivedAt != null && "Archived"].filter(Boolean).join(" · "),
        icon: "chat",
        destination: true,
        run: () => {
          revealWorkspace(w);
          tabs.openWorkspace(w.id);
        },
      })),
      ...tree.projects.map((project): Command => ({
        id: `board:${project.id}`,
        title: `${project.name} Board`,
        detail: project.root,
        icon: "board",
        destination: true,
        run: () => tabs.openBoard(project.id),
      })),
    ];
    commands.unshift(...destinations);
  }

  return (
    <div className="wb-root">
      {!standalone && (
        <Titlebar
          {...props}
          primaryOpen={primaryOpen}
          secondaryOpen={secondaryOpen}
          menuOpen={launcher?.mode === "menu"}
          onMenu={() =>
            setLauncher((current) => (current?.mode === "menu" ? null : { mode: "menu" }))
          }
          onPalette={togglePalette}
          onTogglePrimary={togglePrimary}
          onToggleSecondary={toggleSecondary}
          onSearch={() => showView("search")}
          shortcutsDisabled={modal || telemetryOpen}
        />
      )}
      <div className="wb-body" data-primary-docked={primaryOpen && !floating}>
        {!standalone && (
          <ActivityBar
            {...props}
            openSettings={showSettings}
            view={view}
            primaryOpen={primaryOpen}
            onView={toggleView}
            onToggleBoard={toggleBoard}
          />
        )}
        <Sidebar
          {...props}
          view={view}
          project={sidebarProject}
          open={primaryOpen}
          floating={floating}
          onDismiss={dismiss}
          onShowProject={(projectId) => setSidebar({ view: "projects", projectId })}
          onStartWorker={startWorker}
          onOpenWorkspace={tabs.openWorkspace}
          onOpenBoard={tabs.openBoard}
          onSearchHit={openSearchHit}
          onRenameProject={beginRename}
          onDeleteWorkspace={beginDelete}
        />
        <main className="wb-stage" data-plugin-layout={activeWs?.view && plugin.mode}>
          {!standalone && (
            <StageHeader
              {...props}
              tabs={tabs}
              tasksOpen={tasksOpen}
              onToggleTasks={toggleTasks}
              viewOpen={viewOpen}
              onToggleView={
                plugin.launcher && !inspector.boardProject ? togglePluginView : undefined
              }
              viewTitle={viewTitle}
              pluginTools={
                !inspector.boardProject && (
                  <>
                    <PluginProbes
                      state={pluginState}
                      send={server.sendPlugin}
                      online={server.connected}
                    />
                    {plugin.switchable && (
                      <ViewToggle chat={plugin.mode === "chat"} toggle={plugin.toggle} />
                    )}
                  </>
                )
              }
            />
          )}
          {inspector.boardProject ? (
            <BoardStage {...props} onRenameProject={beginRename} onCloseBoard={tabs.closeBoard} />
          ) : activeWs && standalone ? (
            <>
              <PluginPageHeader
                title={activeWs.name}
                onOpenDrawer={() => {
                  if (primaryOpen) dismiss();
                  else {
                    revealWorkspace(activeWs);
                    setPrimaryOpen(true);
                  }
                }}
              />
              <PluginWorkspace workspaceId={activeWs.id} state={pluginState} />
            </>
          ) : activeWs ? (
            <>
              {leader && (
                <>
                  <PluginApprovals
                    state={pluginState}
                    send={server.sendPlugin}
                    online={server.connected}
                  />
                  <PluginTriggers
                    state={pluginState}
                    send={server.sendPlugin}
                    online={server.connected}
                  />
                </>
              )}
              {plugin.mode !== "chat" && !plugin.launcher && (
                <PluginWorkspace
                  workspaceId={activeWs.id}
                  state={pluginState}
                  onChat={() => plugin.toggle(true)}
                  messages={activeWs?.messages}
                />
              )}
              <div className="wb-plugin-chat">
                <StreamView {...props} />
                <Composer {...props} />
              </div>
            </>
          ) : (
            <StartStage {...props} />
          )}
        </main>
        {!standalone && (
          <InspectorDock
            {...props}
            tasksOpen={tasksOpen}
            onToggleTasks={toggleTasks}
            viewOpen={viewOpen}
            onToggleView={togglePluginView}
            hasPluginView={plugin.launcher}
            pluginState={pluginState}
            pluginViewTitle={viewTitle}
          />
        )}
      </div>
      {!standalone && (
        <StatusBar
          {...props}
          tasksOpen={tasksOpen}
          telemetryOpen={telemetryOpen}
          onToggleTasks={toggleTasks}
          onShowChanges={() => showPanel("changes")}
          onShowHosts={() => showView("hosts")}
          onToggleTelemetry={toggleTelemetry}
        />
      )}
      {launcher && (
        <CommandPalette
          key={launcher.mode}
          commands={commands}
          menu={launcher.mode === "menu"}
          initialQuery={launcher.query}
          onClose={() => setLauncher(null)}
        />
      )}
      <WorkspaceDialogs
        {...props}
        operation={operation}
        onCloseOperation={() => setOperation(null)}
      />
      {(notice || server.lastError) && (
        <div className="wb-notices">
          {notice && (
            <div role="status">
              {notice}
              <button
                type="button"
                className="wb-mini-button"
                aria-label="Dismiss notice"
                onClick={() => notify(null)}
              >
                <WbIcon name="close" size={13} />
              </button>
            </div>
          )}
          {server.lastError && (
            <div role="alert">
              {server.lastError}
              <button
                type="button"
                className="wb-mini-button"
                aria-label="Dismiss error"
                onClick={server.clearError}
              >
                <WbIcon name="close" size={13} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
