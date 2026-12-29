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
      title: "New chat",
      icon: "plus",
      disabled: !operable || !tree.canCreateConversation,
      run: tree.startConversation,
    },
    {
      id: "projects",
      title: "Browse projects",
      icon: "projectTree",
      run: () => showProjects(),
    },
    {
      id: "theme",
      title: "Toggle theme",
      icon: mode === "dark" ? "sun" : "moon",
      run: () => setColorMode(mode === "dark" ? "light" : "dark"),
    },
    { id: "settings", title: "Settings", icon: "settings", run: () => settings() },
    { id: "permissions", title: "Permissions", icon: "shield", run: showPermissions },
    { id: "files", title: "Show Files", icon: "folder", run: () => showFiles("files") },
    { id: "changes", title: "Show Changes", icon: "changes", run: () => showFiles("changes") },
    { id: "devices", title: "Show Devices", icon: "device", run: () => open({ kind: "devices" }) },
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
      run: () => {
        if (activeProject) startWorker(activeProject);
      },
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
      id: "tasks",
      title: "Open Tasks",
      icon: "tasks",
      disabled: !ws || standalone,
      run: () => open({ kind: "tasks" }),
    },
    {
      id: "open-plugin",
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
      id: JSON.stringify(["board", project.id]),
      title: `${project.name} Board`,
      icon: "board",
      hint: project.root,
      disabled: standalone,
      run: () => open({ kind: "board", projectId: project.id }),
    })),
  ];
}
