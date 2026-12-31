import { t as uiText } from "../i18n";
import { useRef, useState, useLayoutEffect, type ReactNode } from "react";
import type { StudioProps } from "./types";
import type { useProjects } from "./useProjects";
import { useChangesView } from "../panels/ChangesTree";
import { Resources, type useTreeHandles } from "../panels/Resources";
import { Devices } from "../panels/Devices";
import { UsagePanel, UsageIcon } from "../usage/UsagePanel";
import { DeviceIcon } from "../usage/DeviceLoad";
import { Projects } from "../panels/Projects";
import { Sessions } from "../panels/Sessions";
import { tabTitle } from "../panels/ContentView";
import type { CanvasController, Content, Tab } from "../layout";
import type { PanelName } from "../layout/content";
import type { Project } from "../state/useServer";
import { Tool } from "../ui/Tool";

type Handles = ReturnType<typeof useTreeHandles>;
type Options = {
  app: StudioProps;
  projects: ReturnType<typeof useProjects>;
  canvas: CanvasController;
  open: (content: Content) => void;
  openSession: (id: string, target?: "layout") => void;
  startWorker: (project: Project) => void;
  bind: () => void;
  files: Handles;
  changes: Handles;
};

function PanelBody({
  children,
  query,
  label,
  setFilter,
  positions,
  identity,
}: {
  children: ReactNode;
  query?: string;
  label: string;
  setFilter: (value?: string) => void;
  positions: Map<string, number>;
  identity: string;
}) {
  const body = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const filtering = query !== undefined;
  useLayoutEffect(() => {
    if (filtering) search.current?.focus();
  }, [filtering]);
  useLayoutEffect(() => {
    const scroller = body.current?.querySelector<HTMLElement>("[data-panel-scroll],.dock-scroll");
    if (!scroller) return;
    scroller.scrollTop = positions.get(identity) ?? 0;
    return () => {
      positions.set(identity, scroller.scrollTop);
    };
  }, [identity, positions]);
  return (
    <div className="panel-body" ref={body}>
      {query !== undefined && (
        <div className="panel-filter">
          <input
            type="search"
            value={query}
            ref={search}
            placeholder={label}
            aria-label={label}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                event.preventDefault();
                body.current
                  ?.closest(".canvas-group")
                  ?.querySelector<HTMLButtonElement>("[data-panel-search]")
                  ?.focus();
                setFilter();
              }
            }}
          />
          <Tool icon="close" label={uiText("close")} onClick={() => setFilter()} />
        </div>
      )}
      {children}
    </div>
  );
}

export function useNavigation(options: Options) {
  const { app, projects, canvas, open, openSession, startWorker, bind, files, changes } = options;
  const {
    server,
    controllers: { session, inspector, tree },
  } = app;
  const [filters, set] = useState(new Map<string, string>());
  const [positions] = useState(() => new Map<string, number>());
  const mode = useChangesView();
  const group = projects.active;
  const project = group?.project;
  const canBind = !!project && project.archivedAt == null;
  const showDevices = () => open({ kind: "panel", panel: "devices" });
  const [selection, selectDevice] = useState<string>();
  const deviceId =
    server.hosts.find((h) => h.id === selection)?.id ?? session.device?.id ?? server.hosts[0]?.id;
  const usage = { server, session, targetAgent: app.controllers.composer.targetAgent };
  function panelIcon(panel: PanelName) {
    if (panel === "devices") return <DeviceIcon server={server} deviceId={deviceId} />;
    if (panel === "usage") return <UsageIcon {...usage} />;
    return null;
  }
  const key = (panel: PanelName) => JSON.stringify([panel === "projects" ? "" : group?.key, panel]);
  function filter(panel: PanelName, value?: string) {
    set((current) => {
      const next = new Map(current);
      if (value === undefined) next.delete(key(panel));
      else next.set(key(panel), value);
      return next;
    });
  }
  function actions(tab: Extract<Tab, { kind: "panel" }>) {
    const { panel } = tab;
    if (panel === "usage" || panel === "devices") return null;
    const handles = panel === "changes" ? changes : files;
    const label = tabTitle(tab, app);
    function refresh() {
      for (const root of inspector.roots) if (root.wsId) server.refreshWorkspaceGit(root.wsId);
      handles.refresh();
    }
    return (
      <>
        <Tool
          data-panel-search=""
          icon="search"
          label={uiText("filterPanel", { name: label })}
          aria-pressed={filters.has(key(panel))}
          onClick={() => filter(panel, filters.has(key(panel)) ? undefined : "")}
        />
        {panel === "projects" ? (
          <Tool
            icon="plus"
            label={uiText("newProject")}
            disabled={!server.connected}
            onClick={tree.startProject}
          />
        ) : panel === "sessions" ? (
          (project || group?.temporary) && (
            <Tool
              icon="plus"
              label={
                project
                  ? uiText("newWorkerInProject", { name: project.name })
                  : uiText("newTemporaryChat")
              }
              disabled={!server.connected || project?.archivedAt != null}
              onClick={project ? () => startWorker(project) : tree.startConversation}
            />
          )
        ) : (
          <Tool
            icon="refresh"
            label={uiText("panelRefresh", { panel: label })}
            disabled={!server.connected}
            onClick={refresh}
          />
        )}
      </>
    );
  }
  function menu(tab: Tab) {
    if (tab.kind !== "panel") return [];
    if (tab.panel === "usage" || tab.panel === "devices") return [];
    if (tab.panel === "projects")
      return [
        {
          label: uiText("newTemporaryChat"),
          run: tree.startConversation,
          disabled: !server.connected,
        },
      ];
    if (tab.panel === "sessions")
      return [
        {
          label: uiText("myMessages"),
          disabled: !session.activeWs,
          run: () => {
            if (session.activeWs) {
              open({ kind: "chat", owner: session.activeWs.id });
              session.setShowingSent(!session.showingSent);
            }
          },
        },
      ];
    return [
      ...(tab.panel === "changes"
        ? [
            {
              label: mode.mode === "tree" ? uiText("changesAsList") : uiText("changesAsTree"),
              run: mode.toggle,
            },
          ]
        : []),
      { label: uiText("panelFolders"), run: (tab.panel === "changes" ? changes : files).toggle },
      ...(canBind
        ? [
            {
              label: project.taskProject ? uiText("bindFolder") : uiText("projectFolders"),
              run: bind,
            },
          ]
        : []),
      { label: uiText("browseDeviceFiles"), run: showDevices },
    ];
  }
  function render(tab: Extract<Tab, { kind: "panel" }>) {
    const { panel } = tab;
    if (panel === "usage") return <UsagePanel {...usage} />;
    if (panel === "devices")
      return (
        <Devices
          app={app}
          deviceId={deviceId}
          selectDevice={selectDevice}
          openChat={openSession}
          open={open}
        />
      );
    const id = key(panel);
    const query = filters.get(id);
    const handles = panel === "changes" ? changes : files;
    const connected = server.initialized && server.connected;
    return (
      <PanelBody
        query={query}
        setFilter={(value) => filter(panel, value)}
        positions={positions}
        identity={id}
        label={uiText("filterPanel", { name: tabTitle(tab, app) })}
      >
        {panel === "projects" ? (
          <Projects
            projects={projects}
            query={query}
            open={(g) => {
              canvas.restoreFocus();
              openSession(projects.destination(g), "layout");
            }}
            start={startWorker}
            board={(projectId) => open({ kind: "board", projectId })}
            connected={server.connected}
          />
        ) : panel === "sessions" ? (
          <Sessions
            group={group}
            hosts={server.hosts}
            selected={session.activeWs?.id}
            query={query}
            open={openSession}
            startDrag={canvas.startDrag}
            archive={connected ? session.archiveWorkspace : undefined}
            restore={connected ? session.unarchiveWorkspace : undefined}
          />
        ) : (
          <div className="dock-scroll">
            <Resources
              app={app}
              changes={panel === "changes"}
              mode={mode.mode}
              manual={handles.manual}
              handles={handles.handles}
              query={query}
              open={open}
              showDevices={showDevices}
              bind={canBind ? bind : undefined}
              startDrag={canvas.startDrag}
              selection={canvas.selection}
            />
          </div>
        )}
      </PanelBody>
    );
  }
  return { render, actions, menu, panelIcon };
}
