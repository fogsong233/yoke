import { t as uiText, useLocale } from "../i18n";
import { useRef, useLayoutEffect } from "react";
import type { StudioProps } from "./types";
import type { useProjects } from "./useProjects";
import { useChangesView } from "../panels/ChangesTree";
import { Resources, useTreeHandles } from "../panels/Resources";
import { Projects } from "../panels/Projects";
import { Sessions } from "../panels/Sessions";
import { DockPanels } from "../layout/DockPanels";
import { Divider } from "../layout/Divider";
import type { Dock } from "../layout/dock";
import type { CanvasController, Content } from "../layout";
import type { Project } from "../state/useServer";
import { keepTabWithin } from "../ui/overlays";
import { Tool } from "../ui/Tool";
import { UsageBar } from "../usage/UsageBar";

export function Navigation({
  app,
  dock,
  projects,
  canvas,
  open,
  openSession,
  startWorker,
  bind,
  hide,
  manual,
  trees,
}: {
  app: StudioProps;
  dock: Dock;
  projects: ReturnType<typeof useProjects>;
  canvas: CanvasController;
  open: (content: Content) => void;
  openSession: (id: string, target?: "layout") => void;
  startWorker: (project: Project) => void;
  bind: () => void;
  hide: () => void;
  manual: number;
  trees: ReturnType<typeof useTreeHandles>;
}) {
  useLocale();
  const {
    server,
    controllers: { session, tree, inspector },
  } = app;
  const group = projects.active;
  const project = group?.project;
  const changes = dock.files === "changes";
  const mode = useChangesView();
  const drawer = dock.narrow && !!app.nav.route.drawer;
  const hidden = dock.narrow ? !drawer : dock.config.hidden;
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!drawer) return;
    const previous = document.activeElement;
    const current = root.current;
    if (!current?.contains(previous)) current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, [drawer]);
  function refresh() {
    for (const root of inspector.roots) if (root.wsId) server.refreshWorkspaceGit(root.wsId);
    trees.refresh();
  }
  const showDevices = () => open({ kind: "devices" });
  const canBind = !!project && project.archivedAt == null;
  const add =
    project && project.archivedAt == null ? () => startWorker(project) : tree.startConversation;
  return (
    <>
      {drawer && (
        <button
          className="drawer-shade"
          type="button"
          tabIndex={-1}
          aria-label={uiText("closeNavigation")}
          onClick={hide}
        />
      )}
      <aside
        className="studio-dock"
        role={drawer ? "dialog" : undefined}
        aria-modal={drawer || undefined}
        aria-label={uiText("navigation")}
        tabIndex={-1}
        ref={root}
        hidden={hidden}
        onKeyDown={drawer ? keepTabWithin : undefined}
      >
        {dock.index && (
          <Projects
            projects={projects}
            back={() => dock.showIndex(false)}
            open={(group) => {
              dock.showIndex(false);
              openSession(projects.destination(group), "layout");
            }}
            create={tree.startProject}
            start={startWorker}
            board={(projectId) => open({ kind: "board", projectId })}
            connected={server.connected}
          />
        )}
        <div className="dock-contents" hidden={dock.index}>
          <DockPanels
            scope={group?.key ?? ""}
            dock={dock}
            files={{
              actions: (
                <>
                  <Tool
                    label={changes ? "Show Files" : "Show Changes"}
                    icon={changes ? "folder" : "branch"}
                    onClick={() => dock.reveal(changes ? "files" : "changes")}
                  />
                  <Tool
                    label={changes ? "Refresh changes" : "Refresh files"}
                    icon="refresh"
                    disabled={!server.connected}
                    onClick={refresh}
                  />
                </>
              ),
              menu: [
                ...(changes
                  ? [
                      {
                        label: mode.mode === "tree" ? "View as list" : "View as tree",
                        run: mode.toggle,
                      },
                    ]
                  : []),
                { label: "Collapse or expand folders", run: trees.toggle },
                ...(canBind
                  ? [{ label: project.taskProject ? "Bind folder" : "Project folders", run: bind }]
                  : []),
                { label: "Browse device files", run: showDevices },
              ],
              content: (
                <Resources
                  app={app}
                  changes={changes}
                  mode={mode.mode}
                  manual={manual}
                  handles={trees.handles}
                  query={dock.queries.files}
                  open={open}
                  showDevices={showDevices}
                  bind={canBind ? bind : undefined}
                  startDrag={canvas.startDrag}
                  selection={canvas.selection}
                />
              ),
            }}
            sessions={{
              count: group?.sessions.length ?? 0,
              actions: (
                <Tool
                  icon="plus"
                  label={
                    project
                      ? uiText("newConversationInParameter", { arg1: project.name })
                      : "New chat"
                  }
                  disabled={!server.connected || project?.archivedAt != null}
                  onClick={add}
                />
              ),
              menu: [
                {
                  label: "New chat",
                  run: tree.startConversation,
                  disabled: !server.connected || !tree.canCreateConversation,
                },
                {
                  label: "New workspace",
                  run: tree.onCreateWorkspace,
                  disabled: !server.connected,
                },
                { label: "New project", run: tree.startProject, disabled: !server.connected },
                {
                  label: "My messages",
                  run: () => {
                    if (session.activeWs) {
                      open({ kind: "chat", owner: session.activeWs.id });
                      session.setShowingSent(!session.showingSent);
                    }
                  },
                  disabled: !session.activeWs,
                },
              ],
              content: (
                <Sessions
                  group={group}
                  hosts={server.hosts}
                  selected={session.activeWs?.id}
                  query={dock.queries.sessions}
                  open={openSession}
                  startDrag={canvas.startDrag}
                />
              ),
            }}
          />
        </div>
        {dock.narrow && (
          <div className="drawer-tools">
            <Tool
              label={uiText("projects")}
              icon="projectTree"
              onClick={() => dock.showIndex(!dock.index)}
            />
            <Tool label={uiText("devices")} icon="device" onClick={showDevices} />
            <Tool label={uiText("tasks")} icon="tasks" onClick={() => open({ kind: "tasks" })} />
            {project && (
              <Tool
                label={uiText("board")}
                icon="board"
                onClick={() => open({ kind: "board", projectId: project.id })}
              />
            )}
            <Tool label={uiText("settings")} icon="settings" onClick={app.openSettings} />
            <span className="spacer" />
            <Tool label={uiText("closeDrawer")} icon="close" onClick={hide} />
          </div>
        )}
        <UsageBar server={server} session={session} />
      </aside>
      {!dock.narrow && !hidden && (
        <Divider
          label={uiText("resizeSidebar")}
          vertical
          value={dock.width}
          min={dock.columns ? 396 : 196}
          max={dock.columns ? 850 : 560}
          reset={dock.columns ? 474 : 250}
          onChange={(value) => dock.patch(dock.columns ? { columns: value } : { width: value })}
        />
      )}
    </>
  );
}
