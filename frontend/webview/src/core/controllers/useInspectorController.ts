import { t as uiText } from "../../i18n/runtime";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fileTarget, type FileRef } from "../../chat/fileRef";
import { resolveCrossDeviceFileOwner } from "../file-target";
import { fileRoots, scopeSessions } from "../../panels/scope";
import type { SessionInfo } from "../../project/BoardStage";
import { isAgentActive } from "../../workspace/agents";
import { useFlag } from "../navigation";
import type { WorkspaceContext } from "./useWorkspaceControllers";
import { useStableRows } from "./useStableRows";

export type InspectorController = ReturnType<typeof useInspectorController>;
export function useInspectorController({
  server,
  nav,
  activeWs,
  activeProject,
  device,
  notify,
}: WorkspaceContext) {
  const { workspaces, projects, hosts, taskSearch, cancelTaskSearch, grantTaskSearch } = server;
  const workspacesRef = useRef(workspaces);
  workspacesRef.current = workspaces;
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const hostsRef = useRef(hosts);
  hostsRef.current = hosts;
  const openPanel = nav.route.panel;
  const closePanel = useCallback(
    () => nav.patch({ panel: undefined, file: undefined, maximized: undefined }, "close"),
    [nav],
  );
  const fileOwnerId = nav.route.file?.owner;
  const hasDirectoryFileOwner =
    openPanel === "files" &&
    !!fileOwnerId &&
    workspaces.some((w) => w.id === fileOwnerId && !w.task);
  useEffect(() => {
    if (activeWs?.task && openPanel && !hasDirectoryFileOwner) closePanel();
  }, [activeWs?.task, openPanel, hasDirectoryFileOwner, closePanel]);
  const showFile = useCallback(
    (wsId: string, ref: FileRef, session = nav.route.workspace) => {
      if (!session || nav.route.workspace !== session) return;
      const resolved = resolveCrossDeviceFileOwner({
        refPath: ref.path,
        sourceWsId: wsId,
        workspaces: workspacesRef.current,
        projects: projectsRef.current,
        hosts: hostsRef.current,
      });
      if (resolved.kind === "unavailable") {
        notify(
          uiText(
            resolved.reason === "offline"
              ? "noOnlineDirectoryWorkspaceCanOpenThis"
              : "theFileBrowserNeedsADirectoryWorkspace",
          ),
        );
        return;
      }
      const file = { ...ref, owner: resolved.workspaceId };
      nav.patch({ devices: undefined, panel: "files", file });
    },
    [nav, notify],
  );
  const fileScope = nav.route.workspace ?? "";
  const scope = useMemo(
    () => scopeSessions(activeWs, workspaces, activeProject),
    [activeWs, workspaces, activeProject],
  );
  const roots = useMemo(() => fileRoots(scope), [scope]);
  const openTasks = useCallback((agentId?: string) => nav.patch({ agents: agentId ?? "" }), [nav]);
  const selectTaskAgent = useCallback(
    (agentId: string | null) => nav.patch({ agents: agentId ?? "" }, "replace"),
    [nav],
  );
  const closeTasks = useCallback(() => nav.patch({ agents: undefined }, "close"), [nav]);
  const { cancelSubagent, cancelWakeup, abort } = server;
  const taskActions = useMemo(
    () => ({ onStopTask: cancelSubagent, onCancelWake: cancelWakeup, onStopAll: abort }),
    [cancelSubagent, cancelWakeup, abort],
  );
  // A delivered message's paths belong to its source workspace.
  const fileOpener = useMemo(() => {
    const byWs = new Map<string, (ref: string) => void>();
    return (wsId: string) => {
      let open = byWs.get(wsId);
      if (!open) {
        open = (ref) => showFile(wsId, fileTarget(ref), fileScope);
        byWs.set(wsId, open);
      }
      return open;
    };
  }, [showFile, fileScope]);

  const boardProjectId = nav.route.board;
  const boardProject = projects.find((p) => p.id === boardProjectId);
  useEffect(() => {
    if (server.initialized && boardProjectId && !boardProject && nav.route.board === boardProjectId)
      nav.patch({ board: undefined }, "replace");
  }, [server.initialized, boardProjectId, boardProject, nav]);
  const closeBoard = useCallback(() => nav.patch({ board: undefined }, "close"), [nav]);
  const sessions = useStableRows(
    workspaces.map((w): SessionInfo & { id: string } => ({
      id: w.id,
      name: w.name,
      state: w.archivedAt != null ? "archived" : w.agents.some(isAgentActive) ? "working" : "idle",
    })),
    (a, b) => a.id === b.id && a.name === b.name && a.state === b.state,
  );
  const boardSessions = useMemo(
    () => new Map(sessions.map(({ id, name, state }) => [id, { name, state }])),
    [sessions],
  );
  const boardLead =
    boardProject?.leadWorkspaceId && workspaces.some((w) => w.id === boardProject.leadWorkspaceId)
      ? boardProject.leadWorkspaceId
      : undefined;
  const setDevices = useFlag(nav, "devices");
  const openDeviceConversation = useCallback(
    (startHost: string, worker: boolean) =>
      nav.patch(
        {
          start: "conversation",
          startHost,
          workerProject: worker ? activeProject?.id : undefined,
          devices: undefined,
        },
        "replace",
      ),
    [nav, activeProject?.id],
  );
  const [searchFor, setSearchFor] = useState<string>();
  const activeId = activeWs?.id;
  const selectedId = nav.route.workspace;
  const searchable = !!(
    activeWs?.task &&
    !activeWs.archivedAt &&
    activeWs.agents.length &&
    server.connected &&
    device?.connected
  );
  const ownsSearch = !!(
    taskSearch &&
    activeWs?.task &&
    !activeWs.archivedAt &&
    activeWs.id === taskSearch.workspaceId &&
    activeWs.id === selectedId &&
    activeWs.hostId === taskSearch.hostId &&
    activeWs.projectLink?.projectId === taskSearch.projectId &&
    activeWs.agents.some((a) => a.id === taskSearch.agentId)
  );
  useEffect(() => {
    if (taskSearch && !ownsSearch) cancelTaskSearch();
    if (searchFor && (searchFor !== selectedId || !searchable)) setSearchFor(undefined);
  }, [selectedId, taskSearch, ownsSearch, searchFor, searchable, cancelTaskSearch]);
  const toggleSearch = useCallback(() => {
    if (taskSearch) cancelTaskSearch();
    else if (searchable) setSearchFor(activeId);
  }, [activeId, searchable, taskSearch, cancelTaskSearch]);
  const searchFromDevices = useCallback(() => {
    if (!searchable || taskSearch) return;
    nav.patch({ devices: undefined, drawer: undefined }, "close");
    setSearchFor(activeId);
  }, [nav, searchable, taskSearch, activeId]);
  const closeSearch = useCallback(() => setSearchFor(undefined), []);
  const confirmSearch = useCallback(
    (agentId: string, targets: Parameters<typeof grantTaskSearch>[2]) => {
      if (!activeId) return;
      grantTaskSearch(activeId, agentId, targets);
      closeSearch();
    },
    [activeId, grantTaskSearch, closeSearch],
  );
  const retrySearch = useCallback(
    (targets: Parameters<typeof grantTaskSearch>[2]) => {
      if (taskSearch && activeId && taskSearch.workspaceId === activeId)
        grantTaskSearch(activeId, taskSearch.agentId, targets, true);
    },
    [activeId, taskSearch, grantTaskSearch],
  );
  const revealDraft = useCallback(
    (fromDevice: boolean, closeDock = false) => {
      if (fromDevice && nav.route.drawer) nav.patch({ drawer: undefined }, "close");
      if (closeDock && nav.route.panel) closePanel();
      else if (nav.route.maximized) nav.patch({ maximized: undefined }, "close");
    },
    [closePanel, nav],
  );

  return {
    fileOpener,
    roots,
    tasks: {
      open: nav.route.agents !== undefined,
      agentId: nav.route.agents || null,
      sessions: scope,
      show: openTasks,
      selectAgent: selectTaskAgent,
      close: closeTasks,
      actions: taskActions,
    },
    boardProject,
    boardSessions,
    boardLead,
    closeBoard,
    setDevices,
    openDeviceConversation,
    searchable,
    searchPromptOpen: !!searchFor && searchFor === activeId,
    taskSearch: ownsSearch ? taskSearch : undefined,
    toggleSearch,
    searchFromDevices,
    closeSearch,
    confirmSearch,
    retrySearch,
    cancelTaskSearch,
    extractImages: server.extractImages,
    revealDraft,
  };
}
