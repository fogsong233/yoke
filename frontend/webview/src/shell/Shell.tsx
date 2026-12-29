import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FileRef } from "../chat/fileRef";
import { useFlag } from "../core/navigation";
import type { ChangedFile, Changes } from "../panels/ChangesView";
import {
  PluginApprovals,
  PluginTriggers,
  PluginWorkspace,
  pluginViewTitle,
} from "../plugin/PluginView";
import { AgentPopover } from "./AgentPopover";
import { Composer } from "./Composer";
import { ShellIcon } from "./icons";
import { StartStage, WorkspaceDialogs, type WorkspaceOperation } from "./WorkspaceDialogs";
import { PermissionsButton, PermissionsDialog } from "../permissions/Permissions";
import { StreamView } from "./StreamView";
import { UsagePopover } from "./UsagePopover";
import { Toasts } from "../ui/overlays";
import { setColorMode, useColorMode } from "../ui/colorMode";
import { TaskSearchDialog } from "../workspace/TaskSearchDialog";
import { ChatHeader } from "./ChatHeader";
import { Explorer, Rail, type ExplorerPanel } from "./Explorer";
import { Layout } from "./Layout";
import { useNarrowScreen, useStageSide } from "./layoutState";
import { isTemporary, useOpenConversations } from "./openConversations";
import { QuickOpen, type QuickCommand } from "./QuickOpen";
import { Stage } from "./Stage";
import { StageBody, tabTitle } from "./StageBody";
import { closeStageTabs, useStageTabs, type CloseAction, type StageContent } from "./stageTabs";
import type { ShellProps } from "./types";
import { TraceOpenContext } from "./traceContext";
import "./layout.css";
import "./quick-open.css";
import "./shell.css";

export function Shell(props: ShellProps) {
  const {
    server,
    nav,
    openSettings,
    controllers: { session, tree, inspector, notice, notify, takeSnapshot },
  } = props;
  const { activeWs: ws, activeProject } = session;
  const scope = ws?.id ?? "";
  const binding = ws?.view;
  const standalone = binding?.mode === "standalone";
  const directory = !!ws && !ws.task && !standalone;
  const temporary = !!ws && isTemporary(ws);
  const lead = ws?.projectLink?.role === "lead";
  const pluginState = ws && server.pluginStates?.[ws.id];
  const pluginTitle = pluginViewTitle(pluginState, ws);
  const mode = useColorMode();
  const { side, swap } = useStageSide(ws?.id);
  const conversations = useOpenConversations(props);
  const tabs = useStageTabs(scope);
  const selection = tabs.selection;
  const [panel, setPanel] = useState<ExplorerPanel>(() =>
    nav.route.devices
      ? "Devices"
      : nav.route.panel === "changes"
        ? "Changes"
        : nav.route.panel === "files" && (!nav.route.file || nav.route.file.path === ".")
          ? "Files"
          : "Open",
  );
  const [expanded, setExpanded] = useState(true);
  const [mobileStage, setMobileStage] = useState<string>();
  const [palette, setPalette] = useState<"quick" | "history">();
  const [usage, setUsage] = useState<HTMLButtonElement>();
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const [operation, setOperation] = useState<WorkspaceOperation | null>(null);
  const openDrawer = useFlag(nav, "drawer");
  const drawer = !!nav.route.drawer;
  const narrow = useNarrowScreen();
  const explorerOpen = drawer || expanded;
  const dialogOpen = !!(
    permissionsOpen ||
    nav.route.settings ||
    nav.route.start ||
    nav.route.create ||
    tree.deletingProject ||
    tree.purgeBody ||
    tree.upgradeOpen ||
    session.addAgentFor ||
    inspector.searchPromptOpen ||
    operation
  );
  const route = nav.route;
  const routed = useRef("");
  const surfacedSearch = useRef<number | undefined>(undefined);
  const autoView = useRef(new Set<string>());
  const drawerButton = useRef<HTMLElement | null>(null);

  function showNavigation() {
    if (document.activeElement instanceof HTMLElement)
      drawerButton.current = document.activeElement;
    openDrawer(true);
  }

  function hideNavigation() {
    openDrawer(false);
  }

  function showPanel(next: ExplorerPanel) {
    setPanel(next);
    setExpanded(true);
    if (narrow && !drawer) showNavigation();
  }

  function collapseExplorer() {
    if (drawer) hideNavigation();
    setExpanded(false);
  }

  function togglePanel(next: ExplorerPanel) {
    if (explorerOpen && panel === next) collapseExplorer();
    else showPanel(next);
  }

  function revealChat() {
    setMobileStage(undefined);
    if (tabs.maximized) tabs.maximize(false);
  }

  function openStage(content: StageContent) {
    tabs.open(content);
    setMobileStage(scope);
    if (drawer) openDrawer(false);
  }

  function openFile(ref: FileRef, owner = ws?.id) {
    if (owner) openStage({ kind: "file", owner, ref });
  }

  function openDiff(changes: Changes, file: ChangedFile) {
    if (ws) openStage({ kind: "diff", owner: ws.id, dir: ws.cwd || ".", changes, file });
  }

  function openPlugin() {
    if (binding && ws)
      openStage({ kind: "plugin", owner: ws.id, viewId: binding.viewId, title: pluginTitle });
  }

  function openBoard(projectId: string) {
    openStage({ kind: "board", projectId });
  }

  function openWorkspace(id: string) {
    setMobileStage(undefined);
    conversations.open(id);
  }

  function closeTabs(action: CloseAction, id?: string) {
    const after = closeStageTabs(tabs, action, id);
    const before = new Set(after.tabs.map((tab) => tab.id));
    const removed = tabs.tabs.filter((tab) => !before.has(tab.id));
    const changes: Partial<typeof route> = {};
    for (const tab of removed) {
      if (tab.kind === "search" && tab.requestId === inspector.taskSearch?.requestId)
        inspector.cancelTaskSearch();
      if (tab.kind === "board" && tab.projectId === route.board) changes.board = undefined;
      if (tab.kind === "devices" && route.devices) changes.devices = undefined;
      if (
        tab.kind === "file" &&
        route.file?.path === tab.ref.path &&
        (route.file.owner ?? scope) === tab.owner
      ) {
        changes.file = undefined;
        changes.panel = undefined;
        changes.maximized = undefined;
      }
    }
    tabs.close(action, id);
    if (Object.keys(changes).length) nav.patch(changes, "replace");
    if (!after.tabs.length) revealChat();
  }

  // Old links and message/file links still go through the navigation controller.
  // Import each destination into the current conversation's tab group once.
  const restoreRoute = useRef(() => {});
  restoreRoute.current = () => {
    if (!server.initialized || standalone || (route.workspace && !ws)) return;
    const key = JSON.stringify([
      scope,
      route.panel,
      route.file,
      route.board,
      !!route.devices,
      !!route.maximized,
    ]);
    if (key === routed.current) return;
    routed.current = key;
    if (route.devices) {
      setPanel("Devices");
      tabs.open({ kind: "devices" });
      setMobileStage(scope);
    } else if (route.board && inspector.boardProject) {
      tabs.open({ kind: "board", projectId: route.board });
      setMobileStage(scope);
    } else if (route.panel === "files" && route.file && route.file.path !== "." && ws) {
      const { owner = ws.id, ...ref } = route.file;
      tabs.open({ kind: "file", owner, ref });
      if (route.maximized) tabs.maximize(true);
      setMobileStage(scope);
    } else if (route.panel && (!route.file || route.file.path === ".") && directory) {
      setPanel(route.panel === "files" ? "Files" : "Changes");
      setExpanded(true);
    }
  };
  useLayoutEffect(
    () => restoreRoute.current(),
    [scope, route, server.initialized, standalone, inspector.boardProject?.id],
  );

  // Split and fullscreen bindings have a first view. Launcher bindings open on demand.
  useLayoutEffect(() => {
    if (!binding || (binding.mode !== "split" && binding.mode !== "fullscreen")) return;
    const key = JSON.stringify([scope, binding.viewId]);
    if (autoView.current.has(key)) return;
    autoView.current.add(key);
    openPlugin();
    if (binding.mode === "fullscreen") tabs.maximize(true);
    // The binding's first presentation does not run again when the user closes the tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, binding?.viewId, binding?.mode]);

  useLayoutEffect(() => {
    if (route.message) revealChat();
    // A message jump reveals the chat without changing its saved side.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.message, scope]);

  useEffect(() => {
    const search = inspector.taskSearch;
    if (!search || standalone || surfacedSearch.current === search.requestId) return;
    surfacedSearch.current = search.requestId;
    openStage({ kind: "search", requestId: search.requestId });
    // Later batches update the existing view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspector.taskSearch?.requestId, scope, standalone]);

  function settings(tab?: string) {
    setUsage(undefined);
    if (tab) nav.patch({ settings: tab });
    else if (server.initialized) openSettings();
    else nav.patch({ settings: "Appearance" });
  }

  function showPermissions() {
    setUsage(undefined);
    if (drawer) hideNavigation();
    setPermissionsOpen(true);
  }

  const shortcuts = useRef<(event: KeyboardEvent) => void>(() => {});
  shortcuts.current = (event) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.repeat ||
      dialogOpen
    )
      return;
    const key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      if (key === "k" || (key === "f" && event.shiftKey)) {
        event.preventDefault();
        setUsage(undefined);
        setPalette(palette ? undefined : key === "f" ? "history" : "quick");
      } else if (key === "b" && !palette) {
        event.preventDefault();
        if (explorerOpen) collapseExplorer();
        else showPanel(panel);
      }
    } else if (
      key === "s" &&
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !standalone &&
      ws &&
      !palette &&
      !usage
    ) {
      event.preventDefault();
      swap();
    } else if (event.key === "Escape" && drawer && !palette && !usage) {
      event.preventDefault();
      hideNavigation();
    }
  };
  useEffect(() => {
    const handler = (event: KeyboardEvent) => shortcuts.current(event);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const operable = server.connected && server.initialized;
  function startInProject(project: (typeof tree.projects)[number]) {
    const fallbackHost =
      project.hostId ??
      server.workspaces.find((entry) => entry.projectLink?.projectId === project.id)?.hostId ??
      ws?.hostId;
    tree.onCreateWorkspaceIn(
      project.taskProject || !project.root ? "" : project.root,
      fallbackHost,
      project.id,
    );
  }
  function startWorker() {
    if (!activeProject) return;
    startInProject(activeProject);
  }

  const commands: QuickCommand[] = [
    {
      id: "new-chat",
      title: "New chat",
      icon: "plus",
      disabled: !operable || !tree.canCreateConversation,
      run: tree.startConversation,
    },
    {
      id: "projects",
      title: "Browse projects",
      icon: "projectTree",
      run: () => showPanel("Projects"),
    },
    {
      id: "swap",
      title: "Swap panes",
      icon: "swap",
      hint: "Alt+S",
      disabled: !ws || standalone,
      run: swap,
    },
    {
      id: "theme",
      title: "Toggle theme",
      icon: mode === "dark" ? "sun" : "moon",
      run: () => setColorMode(mode === "dark" ? "light" : "dark"),
    },
    { id: "settings", title: "Settings", icon: "settings", run: () => settings() },
    { id: "permissions", title: "Permissions", icon: "shield", run: showPermissions },
    { id: "files", title: "Show Files", icon: "folder", run: () => showPanel("Files") },
    { id: "changes", title: "Show Changes", icon: "changes", run: () => showPanel("Changes") },
    { id: "devices", title: "Show Devices", icon: "device", run: () => showPanel("Devices") },
    {
      id: "new-project",
      title: "New project",
      icon: "plus",
      disabled: !operable,
      run: tree.startProject,
    },
    {
      id: "new-workspace",
      title: "New workspace",
      icon: "plus",
      disabled: !operable,
      run: tree.onCreateWorkspace,
    },
    {
      id: "new-worker",
      title: "New worker",
      icon: "plus",
      disabled: !operable || !activeProject || activeProject.archivedAt != null,
      run: startWorker,
    },
    {
      id: "rename-project",
      title: "Rename project",
      icon: "edit",
      disabled: !operable || !activeProject,
      run: () => {
        if (activeProject) setOperation({ kind: "rename-project", id: activeProject.id });
      },
    },
    {
      id: "bind-folder",
      title: activeProject?.taskProject ? "Bind folder" : "Project folders",
      icon: "folder",
      disabled: !operable || !activeProject || activeProject.archivedAt != null,
      run: () => {
        if (activeProject && activeProject.archivedAt == null)
          setOperation({ kind: "bind-folder", id: activeProject.id });
      },
    },
    {
      id: "archive-project",
      title: activeProject?.archivedAt != null ? "Restore project" : "Archive project",
      icon: "archive",
      disabled: !operable || !activeProject,
      run: () => {
        if (activeProject)
          (activeProject.archivedAt == null ? tree.onArchiveProject : tree.onRestoreProject)(
            activeProject.id,
          );
      },
    },
    {
      id: "delete-project",
      title: "Delete project",
      icon: "trash",
      disabled: !operable || !activeProject,
      run: () => {
        if (activeProject) tree.askDeleteProject(activeProject.id);
      },
    },
    {
      id: "archive-workspace",
      title: ws?.archivedAt != null ? "Restore workspace" : "Archive workspace",
      icon: "archive",
      disabled:
        !ws ||
        !operable ||
        (ws.archivedAt == null && (!session.canArchive || session.isAnyRunning)),
      run: () => {
        if (ws)
          (ws.archivedAt == null ? session.archiveWorkspace : session.unarchiveWorkspace)(ws.id);
      },
    },
    {
      id: "delete-workspace",
      title: "Delete workspace",
      icon: "trash",
      disabled: !ws || !operable,
      run: () => {
        if (!ws) return;
        if (lead && activeProject) tree.askDeleteProject(activeProject.id);
        else setOperation({ kind: "delete-workspace", id: ws.id });
      },
    },
    {
      id: "clear-archive",
      title: "Clear archived sessions",
      icon: "trash",
      disabled:
        !operable ||
        !server.workspaces.some(
          (entry) =>
            entry.archivedAt != null &&
            entry.projectLink?.role !== "lead" &&
            (!activeProject || entry.projectLink?.projectId === activeProject.id),
        ),
      run: () => tree.onPurgeArchived(activeProject?.id ?? null),
    },
    {
      id: "device-files",
      title: "Browse device files",
      icon: "device",
      disabled: standalone,
      run: () => openStage({ kind: "devices" }),
    },
    {
      id: "stage-tasks",
      title: "Open Tasks",
      icon: "tasks",
      disabled: !ws || standalone,
      run: () => openStage({ kind: "tasks" }),
    },
    {
      id: "stage-plugin",
      title: `Open ${pluginTitle}`,
      icon: "view",
      disabled: !binding || standalone,
      run: openPlugin,
    },
    {
      id: "my-messages",
      title: "My messages",
      icon: "chat",
      disabled: !ws || standalone,
      run: () => {
        revealChat();
        session.setShowingSent(!session.showingSent);
      },
    },
    {
      id: "add-agent",
      title: "Add agent",
      icon: "plus",
      disabled:
        !operable ||
        !ws ||
        standalone ||
        ws.archivedAt != null ||
        session.missingDevice ||
        session.device?.connected === false,
      run: () => session.setAddAgentFor(ws?.id ?? null),
    },
    {
      id: "p2p",
      title: "P2P connection status",
      icon: "device",
      disabled: !server.initialized,
      run: () => settings("P2P"),
    },
    {
      id: "appearance",
      title: "Appearance settings",
      icon: "settings",
      run: () => settings("Appearance"),
    },
    {
      id: "replay",
      title: "Replay rendering demo",
      icon: "play",
      disabled: !server.initialized,
      run: tree.onReplayDemo,
    },
    { id: "snapshot", title: "Save layout snapshot", icon: "copy", run: takeSnapshot },
    ...tree.projects.map((project) => ({
      id: `board:${project.id}`,
      title: `${project.name} Board`,
      icon: "board",
      hint: project.root,
      disabled: standalone,
      run: () => openBoard(project.id),
    })),
  ];

  const toastItems = [
    ...(notice ? [{ text: notice, dismiss: () => notify(null) }] : []),
    ...(server.lastError
      ? [{ text: server.lastError, error: true, dismiss: server.clearError }]
      : []),
  ];
  const permissionButton = (
    <PermissionsButton
      server={server}
      rail={!narrow || drawer}
      open={permissionsOpen}
      onClick={showPermissions}
    />
  );
  const mobilePermissions = narrow && !drawer && permissionButton;

  return (
    <div className="yoke-root">
      <Layout
        stageSide={side}
        drawer={drawer && narrow}
        drawerButton={drawerButton}
        onCloseDrawer={hideNavigation}
        mobilePane={selection && mobileStage === scope ? "stage" : "chat"}
        maximized={!standalone && !!tabs.maximized && !!selection}
        rail={
          <Rail
            permissions={(!narrow || drawer) && permissionButton}
            panel={panel}
            expanded={explorerOpen}
            count={conversations.openIds.length}
            scoped={directory}
            onPanel={togglePanel}
            onQuickOpen={() => {
              setUsage(undefined);
              setPalette("quick");
            }}
            onUsage={(event) => setUsage(usage ? undefined : event.currentTarget)}
            usageOpen={!!usage}
            onSettings={() => settings()}
          />
        }
        explorer={
          explorerOpen && (
            <Explorer
              {...props}
              panel={panel}
              conversations={{ ...conversations, open: openWorkspace }}
              activeFile={
                selection?.kind === "file" && selection.owner === scope
                  ? selection.ref.path
                  : undefined
              }
              activeDiff={
                selection?.kind === "diff" && selection.owner === scope
                  ? selection.file.path
                  : undefined
              }
              onCollapse={collapseExplorer}
              onProjects={() => showPanel("Projects")}
              onOpenFile={(path) => openFile({ path })}
              onOpenDiff={openDiff}
              onOpenBoard={openBoard}
              onNewInProject={startInProject}
              onBindFolder={(id) => setOperation({ kind: "bind-folder", id })}
              onOpenScreen={(hostId, title, surfaceId) =>
                openStage({ kind: "screen", hostId, title, surfaceId })
              }
              onDeviceFiles={() => openStage({ kind: "devices" })}
            />
          )
        }
        chat={
          standalone ? undefined : (
            <>
              <ChatHeader
                permissions={!(selection && mobileStage === scope) && mobilePermissions}
                props={props}
                pluginTitle={pluginTitle}
                onNavigation={showNavigation}
                onShowStage={selection ? () => setMobileStage(scope) : undefined}
                onNewConversation={
                  !temporary && activeProject && activeProject.archivedAt == null
                    ? () => startInProject(activeProject)
                    : undefined
                }
                onBoard={
                  !temporary && activeProject ? () => openBoard(activeProject.id) : undefined
                }
                onBindFolder={
                  !temporary && activeProject?.taskProject && activeProject.archivedAt == null
                    ? () => setOperation({ kind: "bind-folder", id: activeProject.id })
                    : undefined
                }
                onPlugin={binding ? openPlugin : undefined}
                onTasks={ws && !temporary ? () => openStage({ kind: "tasks" }) : undefined}
              />
              {ws ? (
                <>
                  {lead && (
                    <div className="chat-plugin-controls">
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
                    </div>
                  )}
                  <TraceOpenContext.Provider value={(trace) => openStage({ kind: "trace", trace })}>
                    <StreamView {...props} />
                  </TraceOpenContext.Provider>
                  <div className="chat-toast-anchor">
                    <Toasts items={toastItems} />
                  </div>
                  <Composer {...props} />
                </>
              ) : (
                <>
                  <StartStage {...props} onDevices={() => showPanel("Devices")} />
                  <div className="chat-toast-anchor">
                    <Toasts items={toastItems} />
                  </div>
                </>
              )}
            </>
          )
        }
        stage={
          standalone && ws ? (
            <section className="content-stage standalone-stage" aria-label="Content Stage">
              <header className="chat-pane-header">
                <button
                  className="shell-icon shell-mobile"
                  type="button"
                  aria-label="Open navigation"
                  onClick={showNavigation}
                >
                  <ShellIcon name="menu" />
                </button>
                <button
                  className="shell-icon"
                  type="button"
                  aria-label="Back"
                  title="Back"
                  onClick={() => {
                    conversations.close(ws.id);
                    revealChat();
                  }}
                >
                  <ShellIcon name="back" size={15} />
                </button>
                <strong className="explorer-label">{pluginTitle}</strong>
                {mobilePermissions}
              </header>
              <PluginWorkspace workspaceId={ws.id} state={pluginState} />
              <div className="stage-toast-anchor">
                <Toasts items={toastItems} />
              </div>
            </section>
          ) : (
            selection && (
              <Stage
                permissions={mobileStage === scope && mobilePermissions}
                tabs={tabs}
                scope={scope}
                label={(tab) => tabTitle(tab, props)}
                onSwap={ws ? swap : undefined}
                onBack={revealChat}
                onClose={closeTabs}
              >
                <StageBody
                  key={JSON.stringify([selection.kind === "tasks" ? scope : null, selection.id])}
                  {...props}
                  tab={selection}
                  revealChat={revealChat}
                  onOpenFile={openFile}
                  onClose={() => closeTabs("tab", selection.id)}
                  onOperation={setOperation}
                />
                <div className="stage-toast-anchor">
                  <Toasts items={mobileStage === scope || tabs.maximized ? toastItems : []} />
                </div>
              </Stage>
            )
          )
        }
      />
      {ws && !standalone && <AgentPopover {...props} />}
      {ws?.task && inspector.searchPromptOpen && server.connected && (
        <TaskSearchDialog
          agents={ws.agents}
          hosts={server.hosts}
          onGrant={inspector.confirmSearch}
          onClose={inspector.closeSearch}
        />
      )}
      {usage && <UsagePopover {...props} anchor={usage} onClose={() => setUsage(undefined)} />}
      {permissionsOpen && (
        <PermissionsDialog
          server={server}
          workspace={ws}
          agentId={session.member?.id}
          onClose={() => setPermissionsOpen(false)}
        />
      )}
      {palette && (
        <QuickOpen
          {...props}
          key={palette}
          commands={commands}
          openIds={conversations.openIds}
          siblingFiles={tabs.tabs.flatMap((tab) =>
            tab.kind === "file" && tab.owner === scope ? [tab.ref.path] : [],
          )}
          onOpenWorkspace={openWorkspace}
          onOpenFile={openFile}
          onClose={() => setPalette(undefined)}
          initialHistory={palette === "history"}
        />
      )}
      <WorkspaceDialogs
        {...props}
        operation={operation}
        onCloseOperation={() => setOperation(null)}
      />
    </div>
  );
}
