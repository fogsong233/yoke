import { t as uiText, useLocale } from "../i18n";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useFlag } from "../core/navigation";
import type { FileRef } from "../chat/fileRef";
import { AgentPopover } from "../chat/AgentPopover";
import { Canvas, type Content, type Tab } from "../layout";
import { useDock } from "../layout/dock";
import { invalidateReading, ReadingContext, useReadings } from "../panels/reading";
import { TreeProvider } from "../panels/TreeProvider";
import { useTreeHandles } from "../panels/Resources";
import { ContentView, tabTitle } from "../panels/ContentView";
import { PermissionsButton, PermissionsDialog } from "../permissions/Permissions";
import { TaskSearchDialog } from "../workspace/TaskSearchDialog";
import {
  StartStage,
  WorkspaceDialogs,
  type WorkspaceOperation,
} from "../workspace/WorkspaceDialogs";
import { AgentGlyph } from "../workspace/avatar";
import { setColorMode, useColorMode } from "../ui/colorMode";
import { YokeLogo } from "../ui/YokeLogo";
import { Icon } from "../ui/icons";
import { Tool } from "../ui/Tool";
import { Toasts } from "../ui/overlays";
import type { Project } from "../state/useServer";
import { Perspective, usePerspective } from "./Perspective";
import { useDestinations } from "./useDestinations";
import { Navigation } from "./Navigation";
import { Conversation, ConversationActions } from "./Conversation";
import { QuickOpen } from "./QuickOpen";
import { useCommands } from "./commands";
import { useProjects } from "./useProjects";
import type { StudioProps } from "./types";
import "./quick-open.css";
import "./studio.css";

export function Studio(app: StudioProps) {
  useLocale();
  const {
    nav,
    server,
    controllers: { tree, session, inspector, notice, notify },
  } = app;
  const { activeWs: ws, activeProject: project } = session;
  const projects = useProjects(app);
  const scope = projects.active?.key ?? "home";
  const dock = useDock(scope);
  const view = usePerspective(app, scope);
  const { canvas, close, plugin, pluginTitle, chat, standalone } = useDestinations(app, view, dock);
  const readings = useReadings(canvas.scope, canvas.panes, server.workspaces, scope);
  const mode = useColorMode();
  const trees = useTreeHandles();
  const [palette, setPalette] = useState<"quick" | "history">();
  const [permissions, setPermissions] = useState(false);
  const [operation, setOperation] = useState<WorkspaceOperation | null>(null);
  const setDrawer = useFlag(nav, "drawer");
  const drawer = dock.narrow && !!nav.route.drawer;
  const visible = dock.narrow ? drawer : !dock.config.hidden;
  function navigation(show: boolean) {
    if (dock.narrow) {
      if (show !== drawer) setDrawer(show);
    } else dock.patch({ hidden: !show });
  }
  function showProjects() {
    dock.showIndex(!visible || !dock.index);
    navigation(true);
  }
  function showPermissions() {
    if (drawer) setDrawer(false);
    setPermissions(true);
  }
  function settings(tab?: string) {
    nav.patch({ settings: tab ?? (server.initialized ? "General" : "Appearance") });
  }
  function startWorker(project: Project) {
    const host =
      project.hostId ??
      server.workspaces.find((w) => w.projectLink?.projectId === project.id)?.hostId ??
      ws?.hostId;
    tree.onCreateWorkspaceIn(project.taskProject ? "" : project.root, host, project.id);
  }
  function open(content: Content) {
    view.hold();
    canvas.open(content);
    if (drawer) setDrawer(false);
  }
  function openSession(id: string, target: "chat" | "layout" = "chat") {
    if (id === ws?.id) {
      if (target === "layout") {
        if (drawer) setDrawer(false);
      } else if (standalone && plugin) open(plugin);
      else open({ kind: "chat", owner: id });
      return;
    }
    view.leave(id, target);
  }
  function activate(tab: Tab) {
    view.hold();
    if ((tab.kind === "chat" || tab.kind === "plugin") && tab.owner !== ws?.id)
      view.leave(tab.owner);
  }
  function openFile(ref: FileRef, owner = ws?.id) {
    if (owner) open({ kind: "file", owner, ref });
  }
  function revealChat() {
    if (chat && !standalone) open(chat);
  }
  function openPlugin() {
    if (plugin) open(plugin);
  }
  const commands = useCommands(app, {
    open,
    showProjects,
    showFiles: (mode) => {
      dock.reveal(mode);
      navigation(true);
    },
    settings,
    showPermissions,
    startWorker,
    setOperation,
    openPlugin,
    pluginTitle,
    revealChat,
  });
  const shortcut = useRef<(event: KeyboardEvent) => void>(null);
  shortcut.current = (e) => {
    const route = nav.route;
    if (
      e.defaultPrevented ||
      e.repeat ||
      e.isComposing ||
      e.keyCode === 229 ||
      permissions ||
      operation ||
      route.settings ||
      route.start ||
      route.create ||
      tree.deletingProject ||
      tree.purgeBody ||
      tree.upgradeOpen ||
      session.addAgentFor ||
      inspector.searchPromptOpen
    )
      return;
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      if (key === "k" || (key === "f" && e.shiftKey)) {
        e.preventDefault();
        setPalette(palette ? undefined : key === "k" ? "quick" : "history");
      } else if (key === "b" && !palette) {
        e.preventDefault();
        navigation(!visible);
      }
    } else if (key === "escape" && !palette) {
      if (drawer) {
        e.preventDefault();
        setDrawer(false);
      } else if (dock.index) {
        e.preventDefault();
        dock.showIndex(false);
      } else if (canvas.maximized) {
        e.preventDefault();
        canvas.maximize(false);
      }
    }
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => shortcut.current?.(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
  useEffect(() => {
    if (!dock.narrow && nav.route.drawer) setDrawer(false);
  }, [dock.narrow, nav, setDrawer]);

  function render(tab: Tab) {
    if (tab.kind === "chat") return <Conversation app={app} owner={tab.owner} open={open} />;
    return (
      <ReadingContext.Provider value={readings.get(tab.id)}>
        <ContentView
          {...app}
          tab={tab}
          manual={trees.manual}
          revealChat={revealChat}
          onOpenFile={openFile}
          onOperation={setOperation}
          onClose={() => {
            close([tab]);
            canvas.close("tab", tab.id);
          }}
        />
      </ReadingContext.Provider>
    );
  }
  return (
    <TreeProvider workspaces={server.workspaces}>
      <div
        className="yoke-root studio"
        data-docked={!dock.narrow && visible}
        style={{ "--dock-width": `${dock.width}px` } as CSSProperties}
      >
        <header className="studio-header" inert={drawer}>
          <div className="brand">
            <Tool label={uiText("settings")} onClick={() => settings()}>
              <YokeLogo />
            </Tool>
            <button
              type="button"
              className="project-switch"
              aria-label={uiText("switchProject")}
              title={projects.active?.name ?? uiText("projects")}
              aria-expanded={visible && dock.index}
              onClick={showProjects}
            >
              <strong className="clip">{projects.active?.name ?? uiText("projects")}</strong>
              <Icon name="sort" size={14} />
            </button>
            <span className="spacer" />
            <Tool
              icon="sidebar"
              label={visible ? uiText("hideSidebar") : uiText("openNavigation")}
              aria-pressed={visible}
              onClick={() => navigation(!visible)}
            />
          </div>
          <Perspective view={view} selection={canvas.selection} />
          <span className="spacer" />
          <nav className="studio-tools" aria-label={uiText("primaryNavigation")}>
            <Tool
              icon="search"
              label={uiText("quickOpen")}
              aria-keyshortcuts="Control+k Meta+k"
              onClick={() => setPalette("quick")}
            />
            {!dock.narrow && (
              <>
                <Tool
                  icon="device"
                  label={uiText("devices")}
                  onClick={() => open({ kind: "devices" })}
                />
                <Tool
                  icon="tasks"
                  label={uiText("tasks")}
                  onClick={() => open({ kind: "tasks" })}
                />
                {project && (
                  <Tool
                    icon="board"
                    label={uiText("board")}
                    onClick={() => open({ kind: "board", projectId: project.id })}
                  />
                )}
              </>
            )}
            <PermissionsButton server={server} open={permissions} onClick={showPermissions} />
            <Tool
              icon={mode === "dark" ? "sun" : "moon"}
              label={mode === "dark" ? uiText("lightTheme") : uiText("darkTheme")}
              onClick={() => setColorMode(mode === "dark" ? "light" : "dark")}
            />
          </nav>
        </header>
        <div className="studio-body">
          <Navigation
            app={app}
            dock={dock}
            projects={projects}
            canvas={canvas}
            trees={trees}
            manual={trees.manual}
            open={open}
            openSession={openSession}
            startWorker={startWorker}
            bind={() => {
              if (project) setOperation({ kind: "bind-folder", id: project.id });
            }}
            hide={() => navigation(false)}
          />
          <main
            inert={drawer}
            onInputCapture={view.hold}
            onKeyDownCapture={(e) => {
              if (e.target instanceof HTMLTextAreaElement) view.hold();
            }}
          >
            <Canvas
              canvas={canvas}
              render={render}
              onOpen={() => setPalette("quick")}
              onActivate={activate}
              onReveal={(tab) => invalidateReading(readings.get(tab.id))}
              onClose={close}
              icon={(tab) => {
                const agent =
                  tab.kind === "chat" &&
                  server.workspaces.find((w) => w.id === tab.owner)?.agents[0];
                return agent ? <AgentGlyph agent={agent} size={15} /> : undefined;
              }}
              label={(tab) => tabTitle(tab, app)}
              actions={(tab) =>
                tab.kind === "chat" && tab.owner === ws?.id ? (
                  <ConversationActions app={app} plugin={plugin} open={open} />
                ) : null
              }
              empty={
                !ws ? (
                  <StartStage {...app} onDevices={() => open({ kind: "devices" })} />
                ) : undefined
              }
            />
          </main>
        </div>
        <Toasts
          items={[
            ...(notice ? [{ text: notice, dismiss: () => notify(null) }] : []),
            ...(server.lastError
              ? [{ text: server.lastError, error: true, dismiss: server.clearError }]
              : []),
          ]}
        />
        {ws && !standalone && <AgentPopover {...app} />}
        {ws?.task && inspector.searchPromptOpen && server.connected && (
          <TaskSearchDialog
            agents={ws.agents}
            hosts={server.hosts}
            onGrant={inspector.confirmSearch}
            onClose={inspector.closeSearch}
          />
        )}
        {permissions && (
          <PermissionsDialog
            server={server}
            workspace={ws}
            agentId={session.member?.id}
            onClose={() => setPermissions(false)}
          />
        )}
        {palette && (
          <QuickOpen
            {...app}
            key={palette}
            commands={commands}
            openIds={canvas.tabs.flatMap((t) => (t.kind === "chat" ? [t.owner] : []))}
            siblingFiles={canvas.tabs.flatMap((t) =>
              t.kind === "file" && t.owner === ws?.id ? [t.ref.path] : [],
            )}
            onOpenWorkspace={openSession}
            onOpenFile={openFile}
            onClose={() => setPalette(undefined)}
            initialHistory={palette === "history"}
          />
        )}
        <WorkspaceDialogs
          {...app}
          operation={operation}
          onCloseOperation={() => setOperation(null)}
        />
      </div>
    </TreeProvider>
  );
}
