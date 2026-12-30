import { t as uiText } from "../i18n/runtime";
import type { StudioProps } from "./types";
import type { QuickCommand } from "./QuickOpen";
import type { Content } from "../layout";
import type { Project } from "../state/useServer";
import type { WorkspaceOperation } from "../workspace/WorkspaceDialogs";
import { setColorMode, useColorMode } from "../ui/colorMode";

export function useCommands(
  { server, controllers: { session, tree, takeSnapshot } }: StudioProps,
  {
    open,
    showProjects,
    showFiles,
    settings,
    showPermissions,
    startWorker,
    setOperation,
    openPlugin,
    pluginTitle,
    revealChat,
  }: {
    open: (content: Content) => void;
    showProjects: () => void;
    showFiles: (mode: "files" | "changes") => void;
    settings: (tab?: string) => void;
    showPermissions: () => void;
    startWorker: (project: Project) => void;
    setOperation: (op: WorkspaceOperation) => void;
    openPlugin: () => void;
    pluginTitle: string;
    revealChat: () => void;
  },
): QuickCommand[] {
  const mode = useColorMode();
  const { activeWs: ws, activeProject } = session;
  const binding = ws?.view;
  const standalone = binding?.mode === "standalone";
  const lead = ws?.projectLink?.role === "lead";
  const operable = server.connected && server.initialized;
  return [
    {
      id: "new-chat",
      title: uiText("newChat"),
      icon: "plus",
      disabled: !operable || !tree.canCreateConversation,
      run: tree.startConversation,
    },
    {
      id: "projects",
      title: uiText("browseProjects"),
      icon: "projectTree",
      run: () => showProjects(),
    },
    {
      id: "theme",
      title: uiText("toggleTheme"),
      icon: mode === "dark" ? "sun" : "moon",
      run: () => setColorMode(mode === "dark" ? "light" : "dark"),
    },
    { id: "settings", title: uiText("settings"), icon: "settings", run: () => settings() },
    { id: "permissions", title: uiText("permissions"), icon: "shield", run: showPermissions },
    { id: "files", title: uiText("showFiles"), icon: "folder", run: () => showFiles("files") },
    {
      id: "changes",
      title: uiText("showChanges"),
      icon: "changes",
      run: () => showFiles("changes"),
    },
    {
      id: "devices",
      title: uiText("showDevices"),
      icon: "device",
      run: () => open({ kind: "devices" }),
    },
    {
      id: "new-project",
      title: uiText("newProject"),
      icon: "plus",
      disabled: !operable,
      run: tree.startProject,
    },
    {
      id: "new-workspace",
      title: uiText("newWorkspace"),
      icon: "plus",
      disabled: !operable,
      run: tree.onCreateWorkspace,
    },
    {
      id: "new-worker",
      title: uiText("newWorker"),
      icon: "plus",
      disabled: !operable || !activeProject || activeProject.archivedAt != null,
      run: () => {
        if (activeProject) startWorker(activeProject);
      },
    },
    {
      id: "rename-project",
      title: uiText("renameProject"),
      icon: "edit",
      disabled: !operable || !activeProject,
      run: () => {
        if (activeProject) setOperation({ kind: "rename-project", id: activeProject.id });
      },
    },
    {
      id: "bind-folder",
      title: activeProject?.taskProject ? uiText("bindFolder") : uiText("projectFolders"),
      icon: "folder",
      disabled: !operable || !activeProject || activeProject.archivedAt != null,
      run: () => {
        if (activeProject && activeProject.archivedAt == null)
          setOperation({ kind: "bind-folder", id: activeProject.id });
      },
    },
    {
      id: "archive-project",
      title:
        activeProject?.archivedAt != null ? uiText("restoreProject") : uiText("archiveProject"),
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
      title: uiText("deleteProject"),
      icon: "trash",
      disabled: !operable || !activeProject,
      run: () => {
        if (activeProject) tree.askDeleteProject(activeProject.id);
      },
    },
    {
      id: "archive-workspace",
      title: ws?.archivedAt != null ? uiText("restoreWorkspace") : uiText("archiveWorkspace"),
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
      title: uiText("deleteWorkspace"),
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
      title: uiText("clearArchivedSessions"),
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
      id: "tasks",
      title: uiText("openTasks"),
      icon: "tasks",
      disabled: !ws || standalone,
      run: () => open({ kind: "tasks" }),
    },
    {
      id: "open-plugin",
      title: uiText("openParameter", { arg1: pluginTitle }),
      icon: "view",
      disabled: !binding || standalone,
      run: openPlugin,
    },
    {
      id: "my-messages",
      title: uiText("myMessages"),
      icon: "chat",
      disabled: !ws || standalone,
      run: () => {
        revealChat();
        session.setShowingSent(!session.showingSent);
      },
    },
    {
      id: "add-agent",
      title: uiText("addAgent"),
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
      title: uiText("p2pConnectionStatus"),
      icon: "device",
      disabled: !server.initialized,
      run: () => settings("P2P"),
    },
    {
      id: "appearance",
      title: uiText("appearanceSettings"),
      icon: "settings",
      run: () => settings("Appearance"),
    },
    {
      id: "replay",
      title: uiText("replayRenderingDemo"),
      icon: "play",
      disabled: !server.initialized,
      run: tree.onReplayDemo,
    },
    { id: "snapshot", title: uiText("saveLayoutSnapshot"), icon: "copy", run: takeSnapshot },
    ...tree.projects.map((project) => ({
      id: JSON.stringify(["board", project.id]),
      title: uiText("projectBoardTitle", { name: project.name }),
      icon: "board",
      hint: project.root,
      disabled: standalone,
      run: () => open({ kind: "board", projectId: project.id }),
    })),
  ];
}
