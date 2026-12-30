import { t as uiText, useLocale } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { useFlag } from "../core/navigation";
import type { FileRef } from "../chat/fileRef";
import { AgentPopover } from "../chat/AgentPopover";
import { Canvas, type Content, type Tab } from "../layout";
import { navigationPanels } from "../layout/workbench";
import type { PanelName } from "../layout/content";
import { UsageBar } from "../usage/UsageBar";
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

import { setColorMode, useColorMode } from "../ui/colorMode";
import { YokeLogo } from "../ui/YokeLogo";

import { Tool, Menu } from "../ui/Tool";
import { Toasts } from "../ui/overlays";
import type { Project } from "../state/useServer";
import { FollowControls, useFollow } from "./Follow";
import { useDestinations } from "./useDestinations";
import { useNavigation } from "./Navigation";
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
  const view = useFollow(app, scope);
  const { canvas, close, plugin, pluginTitle, chat, standalone } = useDestinations(app, view);
  const readings = useReadings(canvas.scope, canvas.panes, server.workspaces, scope);
  const mode = useColorMode();
  const trees = useTreeHandles();
  const changes = useTreeHandles();
  const [palette, setPalette] = useState<"quick" | "history">();
  const [permissions, setPermissions] = useState(false);
  const [operation, setOperation] = useState<WorkspaceOperation | null>(null);
  const setDrawer = useFlag(nav, "drawer");
  const drawer = !!nav.route.drawer;
  function showPanel(panel: PanelName) {
    view.hold();
    canvas.open({ kind: "panel", panel });
  }
  function showProjects() {
    showPanel("projects");
  }
  function showPermissions() {
    setPermissions(true);
  }
  const collapsed = useRef<PanelName[]>([]);
  function toggleNavigation() {
    const left = canvas.tabs.filter((t) => t.kind === "panel" && t.panel !== "sessions");
    if (left.length) {
      const active = new Set(canvas.panes.map((p) => p.active));
      collapsed.current = left
        .sort((a, b) => Number(active.has(a.id)) - Number(active.has(b.id)))
        .flatMap((t) => (t.kind === "panel" ? [t.panel] : []));
      for (const tab of left) canvas.close("tab", tab.id);
    } else if (collapsed.current.length) collapsed.current.forEach(showPanel);
    else {
      showProjects();
      showPanel("changes");
      showPanel("files");
    }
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
    showFiles: showPanel,
    settings,
    showPermissions,
    startWorker,
    setOperation,
    openPlugin,
    pluginTitle,
    revealChat,
  });
  const navigation = useNavigation({
    app,
    canvas,
    projects,
    open,
    openSession,
    startWorker,
    files: trees,
    changes,
    bind: () => {
      if (project) setOperation({ kind: "bind-folder", id: project.id });
    },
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
        toggleNavigation();
      }
    } else if (key === "escape" && !palette) {
      if (drawer) {
        e.preventDefault();
        setDrawer(false);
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
    if (nav.route.drawer) {
      canvas.open({ kind: "panel", panel: "sessions" });
      setDrawer(false);
    }
  }, [canvas, nav, setDrawer]);

  function render(tab: Tab) {
    if (tab.kind === "panel") return navigation.render(tab);
    if (tab.kind === "chat") return <Conversation app={app} owner={tab.owner} open={open} />;
    return (
      <ReadingContext.Provider value={readings.get(tab.id)}>
        <ContentView
          {...app}
          tab={tab}
          manual={tab.kind === "diff" ? changes.manual : trees.manual}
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
      <div className="yoke-root studio">
        <header className="studio-header">
          <div className="brand">
            <Tool
              label={uiText("quickOpen")}
              aria-keyshortcuts="Control+k Meta+k"
              onClick={() => setPalette("quick")}
            >
              <YokeLogo />
            </Tool>
          </div>
          <FollowControls view={view} selection={canvas.selection} />
          <span className="spacer" />
          <nav className="studio-tools" aria-label={uiText("primaryNavigation")}>
            <Tool
              icon="device"
              label={uiText("devices")}
              onClick={() => open({ kind: "devices" })}
            />
            <Menu
              icon="layout"
              label={uiText("studioLayout")}
              items={[
                ...navigationPanels.map((panel) => {
                  const tab = canvas.tabs.find((t) => t.kind === "panel" && t.panel === panel);
                  const name = tabTitle({ kind: "panel", panel, id: "" }, app);
                  const active =
                    tab &&
                    canvas.panes.some((p) => p.active === tab.id) &&
                    (!(canvas.maximized || canvas.compact) || tab.id === canvas.active);
                  return {
                    label: uiText(active ? "hidePanel" : "reopenPanel", { panel: name }),
                    run: () => (active && tab ? canvas.close("tab", tab.id) : showPanel(panel)),
                  };
                }),
                ...(chat && !standalone ? [{ label: uiText("chat"), run: revealChat }] : []),
                { label: uiText("studioReset"), run: canvas.reset },
                { label: uiText("quickOpen"), separator: true, run: () => setPalette("quick") },
                { label: uiText("tasks"), run: () => open({ kind: "tasks" }) },
                ...(project
                  ? [
                      {
                        label: uiText("board"),
                        run: () => open({ kind: "board", projectId: project.id }),
                      },
                    ]
                  : []),
                {
                  label: mode === "dark" ? uiText("lightTheme") : uiText("darkTheme"),
                  run: () => setColorMode(mode === "dark" ? "light" : "dark"),
                },
                ...view.actors.map(({ workspace, agent }, index) => ({
                  separator: index === 0,
                  key: JSON.stringify([workspace.id, agent.id]),
                  label: uiText("followActor", { agent: agent.name, workspace: workspace.name }),
                  run: () => view.choose({ workspace, agent }),
                })),
              ]}
            />
            <PermissionsButton server={server} open={permissions} onClick={showPermissions} />
            <Tool icon="settings" label={uiText("settings")} onClick={() => settings()} />
          </nav>
        </header>
        <div className="studio-body">
          <main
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
              footer={<UsageBar server={server} session={session} />}
              panelMenu={navigation.menu}
              label={(tab) => tabTitle(tab, app)}
              actions={(tab) =>
                tab.kind === "panel" ? (
                  navigation.actions(tab)
                ) : tab.kind === "chat" && tab.owner === ws?.id ? (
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
