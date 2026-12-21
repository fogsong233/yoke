import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fileTarget, type FileRef } from "../../chat/fileRef";
import { fileRoots, primaryObjectiveId, scopeSessions } from "../../panels/scope";
import type { SessionInfo } from "../../project/BoardPage";
import type { IssueModules } from "../../state/useServer";
import { isAgentActive } from "../../workspace/agents";
import { useFlag, type Route } from "../navigation";
import { readSetting, writeSetting } from "../settings";
import type { WorkspaceContext } from "./useWorkspaceControllers";

export type InspectorController = ReturnType<typeof useInspectorController>;
type Panel = NonNullable<Route["panel"]>;
const WORKSPACE_ROOT: FileRef = { path: "." };
const NO_ISSUES: IssueModules = [];

export function useInspectorController({
  server,
  nav,
  activeWs,
  activeProject,
  device,
  notify,
}: WorkspaceContext) {
  const { workspaces, projects, taskSearch, cancelTaskSearch, grantTaskSearch } = server;
  const fileTargets = useRef(new Map<string, Route["file"]>());
  const workspacesRef = useRef(workspaces);
  workspacesRef.current = workspaces;
  const fileForWorkspace = useCallback((id: string) => fileTargets.current.get(id), []);
  const openPanel = nav.route.panel;
  const panelMax = !!nav.route.maximized;
  const closePanel = useCallback(
    () => nav.patch({ panel: undefined, file: undefined, maximized: undefined }, "close"),
    [nav],
  );
  useEffect(() => {
    if (activeWs?.task && openPanel) closePanel();
  }, [activeWs?.task, openPanel, closePanel]);
  const selectPanel = useCallback(
    (panel: Panel) => {
      if (nav.route.panel === panel) {
        if (nav.route.devices) nav.patch({ devices: undefined }, "close");
        return;
      }
      nav.patch({
        devices: undefined,
        panel,
        file: panel === "files" ? fileForWorkspace(nav.route.workspace ?? "") : undefined,
        maximized: undefined,
      });
    },
    [nav, fileForWorkspace],
  );
  const togglePanel = useCallback(
    (panel: Panel) =>
      nav.route.panel === panel && !nav.route.devices ? closePanel() : selectPanel(panel),
    [nav, closePanel, selectPanel],
  );
  const toggleMax = useCallback(
    () =>
      nav.patch(
        { maximized: nav.route.maximized ? undefined : true },
        nav.route.maximized ? "close" : "push",
      ),
    [nav],
  );
  const [panelPinned, setPanelPinned] = useState(() => readSetting("panelDock") !== "0");
  const togglePin = useCallback(() => {
    writeSetting("panelDock", panelPinned ? "0" : "1");
    setPanelPinned(!panelPinned);
  }, [panelPinned]);
  const [filesWidth, setWidth] = useState(() => Number(readSetting("filesPanelWidth")) || null);
  const setFilesWidth = useCallback((width: number | null) => {
    setWidth(width);
    writeSetting("filesPanelWidth", width === null ? null : String(width));
  }, []);

  const fileSeq = useRef(0);
  const showFile = useCallback(
    (wsId: string, ref: FileRef, session = nav.route.workspace) => {
      if (!session || nav.route.workspace !== session) return;
      if (workspacesRef.current.find((w) => w.id === wsId)?.task) {
        notify("The file browser needs a directory workspace.");
        return;
      }
      fileSeq.current++;
      const file = { ...ref, owner: wsId };
      fileTargets.current.set(session, file);
      nav.patch({ devices: undefined, panel: "files", file });
    },
    [nav, notify],
  );
  const fileScope = nav.route.workspace ?? "";
  const targetFile = nav.route.file;
  const files = activeWs && {
    wsId: targetFile?.owner ?? activeWs.id,
    ref: targetFile ?? WORKSPACE_ROOT,
    seq: fileSeq.current + ":" + nav.revision,
  };
  const keepFile = useCallback(
    (ref: FileRef, wsId: string) => {
      const file = { ...ref, owner: wsId };
      fileTargets.current.set(fileScope, file);
      nav.patch({ file });
    },
    [fileScope, nav],
  );
  const fileOwner = workspaces.find((w) => w.id === files?.wsId);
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
  const openBoard = useCallback(
    (id = activeProject?.id) => {
      if (id) nav.patch({ agents: undefined, board: id });
    },
    [nav, activeProject?.id],
  );
  const closeBoard = useCallback(() => nav.patch({ board: undefined }, "close"), [nav]);
  const sessionsKey = workspaces
    .map((w) => {
      const state =
        w.archivedAt != null ? "archived" : w.agents.some(isAgentActive) ? "working" : "idle";
      return `${w.id}\u0000${w.name}\u0000${state}`;
    })
    .join("\u0001");
  const boardSessions = useMemo(
    () =>
      new Map(
        sessionsKey
          .split("\u0001")
          .filter(Boolean)
          .map((entry) => {
            const [id, name, state] = entry.split("\u0000");
            return [id, { name, state } as SessionInfo];
          }),
      ),
    [sessionsKey],
  );
  const boardIssues = (boardProjectId && server.issues[boardProjectId]) || NO_ISSUES;
  const boardObjective =
    activeWs && boardProject && activeWs.projectLink?.projectId === boardProject.id
      ? primaryObjectiveId(activeWs.id, boardProject.objectives)
      : null;
  const boardLead =
    boardProject?.leadWorkspaceId && workspaces.some((w) => w.id === boardProject.leadWorkspaceId)
      ? boardProject.leadWorkspaceId
      : undefined;
  const boardAllowEditor =
    !!boardProject &&
    !boardProject.taskProject &&
    (!server.managedCenter ||
      server.hosts.some((host) => host.id === boardProject.hostId && host.connected));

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
  useEffect(() => {
    if (taskSearch && taskSearch.workspaceId !== selectedId) cancelTaskSearch();
    if (searchFor && searchFor !== selectedId) setSearchFor(undefined);
  }, [selectedId, taskSearch, searchFor, cancelTaskSearch]);
  const searchable = !!(
    activeWs?.task &&
    !activeWs.archivedAt &&
    activeWs.agents.length &&
    server.connected &&
    device?.connected
  );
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
    openPanel,
    selectPanel,
    togglePanel,
    closePanel,
    panelMax,
    toggleMax,
    panelPinned,
    togglePin,
    filesWidth,
    setFilesWidth,
    files,
    fileOwner,
    showFile,
    fileOpener,
    fileForWorkspace,
    keepFile,
    roots,
    scope,
    tasks: {
      open: nav.route.agents !== undefined,
      agentId: nav.route.agents || null,
      sessions: scope,
      show: openTasks,
      selectAgent: selectTaskAgent,
      close: closeTasks,
      actions: taskActions,
    },
    boardProjectId,
    boardProject,
    boardSessions,
    boardIssues,
    boardObjective,
    boardLead,
    boardAllowEditor,
    openBoard,
    closeBoard,
    devicesOpen: !!nav.route.devices,
    setDevices,
    openDeviceConversation,
    searchable,
    searchPromptOpen: !!searchFor && searchFor === activeId,
    taskSearch: taskSearch?.workspaceId === activeId ? taskSearch : undefined,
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
