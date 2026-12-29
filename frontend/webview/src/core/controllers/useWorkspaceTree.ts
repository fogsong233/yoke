import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Project, Workspace } from "../../state/useServer";
import { workerDevices } from "../conversation";
import { useFlag } from "../navigation";
import type { SessionController } from "./useSessionController";
import type { WorkspaceContext } from "./useWorkspaceControllers";

export type WorkspaceTree = ReturnType<typeof useWorkspaceTree>;

export function useWorkspaceTree(
  { server, nav, activeWs, activeProject, device }: WorkspaceContext,
  {
    activeWsId,
    sortedWorkspaces,
    onSelectWorkspace,
    jumpToMessage,
    isAnyRunning,
  }: SessionController,
) {
  const {
    workspaces,
    projects,
    hosts,
    connected,
    connectionGeneration,
    searchServer,
    searchResults,
  } = server;
  const [searchQuery, setSearchQuery] = useState("");
  const historyKey = nav.getSnapshot().key;
  useLayoutEffect(() => {
    const query = nav.searches.get(historyKey);
    if (query !== undefined) setSearchQuery(query);
  }, [historyKey, nav]);
  useEffect(() => {
    const query = searchQuery.trim();
    if (!query || !connected) return;
    const timer = setTimeout(() => searchServer(query), 200);
    return () => clearTimeout(timer);
  }, [connected, connectionGeneration, searchQuery, searchServer]);
  const searchHits = searchResults.query === searchQuery.trim() ? searchResults.hits : null;
  const openSearchHit = useCallback(
    (wsId: string, msgId: string) => {
      nav.searches.set(nav.getSnapshot().key, searchQuery);
      setSearchQuery("");
      jumpToMessage(wsId, msgId);
    },
    [nav, jumpToMessage, searchQuery],
  );

  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const askDeleteProject = useCallback((id: string) => {
    if (projectsRef.current.some((project) => project.id === id)) setDeletingProjectId(id);
  }, []);
  const closeDeleteProject = useCallback(() => setDeletingProjectId(null), []);
  const deletingProject = projects.find((project) => project.id === deletingProjectId);
  const deleteProjectBody = deletingProject
    ? projectDeletionBody(workspaces, deletingProject)
    : undefined;
  const deleteProject = server.deleteProject;
  const confirmDeleteProject = useCallback(() => {
    if (deletingProject) deleteProject(deletingProject.id);
  }, [deletingProject, deleteProject]);
  const [purgeScope, setPurgeScope] = useState<{ projectId: string | null } | null>(null);
  const onPurgeArchived = useCallback(
    (projectId: string | null) => setPurgeScope({ projectId }),
    [],
  );
  const closePurge = useCallback(() => setPurgeScope(null), []);
  const purgeArchived = server.purgeArchived;
  const confirmPurge = useCallback(() => {
    if (purgeScope) purgeArchived(purgeScope.projectId);
  }, [purgeScope, purgeArchived]);
  const purgeBody = purgeScope
    ? archivedDeletionBody(workspaces, projects, purgeScope.projectId)
    : undefined;
  const archiveProject = server.archiveProject;
  const onArchiveProject = useCallback((id: string) => archiveProject(id, true), [archiveProject]);
  const onRestoreProject = useCallback((id: string) => archiveProject(id, false), [archiveProject]);
  const renameProject = server.renameProject;

  const [createHost, setCreateHost] = useState<string>();
  const [createInPath, setCreateInPath] = useState<string>();
  const [createProjectId, setCreateProjectId] = useState<string>();
  const setShowCreateFlag = useFlag(nav, "create");
  const setShowCreate = useCallback(
    (open: boolean) => {
      if (!open) setCreateProjectId(undefined);
      setShowCreateFlag(open);
    },
    [setShowCreateFlag],
  );
  const start = nav.route.start;
  const workerProject = nav.route.workerProject;
  const startHost = nav.route.startHost;
  const onCreateWorkspace = useCallback(
    () => nav.patch({ start: "choose", workerProject: undefined }),
    [nav],
  );
  const startConversation = useCallback(
    () =>
      nav.patch(
        { start: "conversation", workerProject: undefined },
        nav.route.start === "choose" ? "replace" : "push",
      ),
    [nav],
  );
  const startProject = useCallback(
    () => nav.patch({ start: "project" }, nav.route.start === "choose" ? "replace" : "push"),
    [nav],
  );
  const closeStart = useCallback(
    () => nav.patch({ start: undefined, workerProject: undefined, startHost: undefined }, "close"),
    [nav],
  );
  const onCreateWorkspaceIn = useCallback(
    (cwd: string, hostId?: string, projectId?: string) => {
      if (cwd === "") {
        nav.patch({ start: "conversation", workerProject: projectId });
        return;
      }
      setCreateHost(hostId);
      setCreateInPath(cwd);
      setCreateProjectId(projectId);
      setShowCreateFlag(true);
    },
    [setShowCreateFlag, nav],
  );
  const projectFolders = useMemo(
    () => [
      ...projects.filter((p) => p.root).map((p) => ({ hostId: p.hostId ?? "local", cwd: p.root })),
      ...projects.flatMap((p) => p.folders?.map((f) => ({ hostId: f.hostId, cwd: f.path })) ?? []),
      ...workspaces
        .filter((w) => w.projectLink && w.cwd)
        .map((w) => ({ hostId: w.hostId, cwd: w.cwd })),
    ],
    [projects, workspaces],
  );
  const workerTargets = workerDevices(
    workerProject
      ? projects.find((p) => p.id === workerProject)
      : nav.route.devices
        ? activeProject
        : undefined,
    workspaces,
    hosts,
  );
  const createTask = server.createTask;
  const createConversation = useCallback(
    (name: string, host: string, model: string, effort?: string) =>
      createTask(name, host, model, workerProject, effort),
    [createTask, workerProject],
  );
  const [upgradeTask, setUpgradeTask] = useState<string>();
  useEffect(() => {
    if (upgradeTask && (upgradeTask !== activeWsId || activeWs?.projectLink))
      setUpgradeTask(undefined);
  }, [activeWsId, activeWs?.projectLink, upgradeTask]);
  const canUpgrade = !!(activeWs?.task && !activeWs.projectLink && activeWs.archivedAt == null);
  const upgradeEnabled = canUpgrade && connected && !isAnyRunning && !!device?.connected;
  const openUpgrade = useCallback(() => {
    if (upgradeEnabled) setUpgradeTask(activeWsId ?? undefined);
  }, [upgradeEnabled, activeWsId]);
  const closeUpgrade = useCallback(() => setUpgradeTask(undefined), []);
  const promoteTask = server.promoteTask;
  const confirmUpgrade = useCallback(
    (name: string, path?: string) => {
      if (!upgradeTask || nav.route.workspace !== upgradeTask) return;
      promoteTask(upgradeTask, name, path);
      closeUpgrade();
    },
    [upgradeTask, nav, promoteTask, closeUpgrade],
  );
  const startReplayDemo = server.startReplayDemo;
  const onReplayDemo = useCallback(
    () => startReplayDemo(onSelectWorkspace),
    [startReplayDemo, onSelectWorkspace],
  );

  return {
    workspaces,
    projects,
    hosts,
    searchQuery,
    setSearchQuery,
    searchHits,
    openSearchHit,
    deviceChats: sortedWorkspaces.filter((w) => w.id !== activeWsId && w.archivedAt == null),
    deletingProject,
    deleteProjectBody,
    askDeleteProject,
    confirmDeleteProject,
    closeDeleteProject,
    renameProject,
    bindProjectFolder: server.bindProjectFolder,
    onArchiveProject,
    onRestoreProject,
    purgeBody,
    onPurgeArchived,
    confirmPurge,
    closePurge,
    start,
    workerProject,
    startHost,
    startConversation,
    startProject,
    closeStart,
    onCreateWorkspace,
    onCreateWorkspaceIn,
    showCreate: nav.route.create,
    setShowCreate,
    createHost,
    createInPath,
    createProjectId,
    projectFolders,
    workerTargets,
    canCreateConversation: hosts.some((host) => host.taskChat),
    createConversation,
    createWorkspace: server.createWorkspace,
    createProject: server.createProject,
    listDirs: server.listDirs,
    dirSuggestions: server.dirSuggestions,
    canUpgrade,
    upgradeEnabled,
    upgradeOpen: !!upgradeTask && upgradeTask === activeWsId && canUpgrade,
    openUpgrade,
    closeUpgrade,
    confirmUpgrade,
    onReplayDemo,
  };
}

function projectDeletionBody(workspaces: Workspace[], project: Project) {
  if (project.taskProject)
    return "Deletes the project board and notes. The leader and workers stay as separate conversations.";
  const sessions = workspaces.filter(
    (w) => w.projectLink?.projectId === project.id && w.projectLink.role === "worker",
  ).length;
  const kept =
    sessions === 0
      ? ""
      : sessions === 1
        ? " The session it started stays as a plain workspace."
        : ` The ${sessions} sessions it started stay as plain workspaces.`;
  return `Deletes its lead session, objectives and notes.${kept}`;
}

function archivedDeletionBody(
  workspaces: Workspace[],
  projects: Project[],
  projectId: string | null,
) {
  const known = new Set(projects.map((p) => p.id));
  const project = projects.find((p) => p.id === projectId);
  // A project's lead goes with the project.
  const doomed = workspaces.filter((w) => {
    const link = w.projectLink && known.has(w.projectLink.projectId) ? w.projectLink : null;
    if (w.archivedAt == null || link?.role === "lead") return false;
    return projectId === null ? !link : link?.projectId === projectId;
  });
  const whose = project ? ` of ${project.name}` : " that belong to no project";
  return `Permanently delete the ${doomed.length} archived session(s)${whose}, with their message history and logs.`;
}
