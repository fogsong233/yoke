import { t as uiText } from "../../i18n/runtime";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AUTO_RELOAD, type AgentInfo, type Workspace } from "../../state/useServer";
import type { AgentPopoverActions } from "../../chat/AgentPopover";
import { isAgentActive } from "../../workspace/agents";
import { modelsForDevice, workspaceLibraryHost } from "../conversation";
import { deviceLabel } from "../device-label";
import { modelsForHost } from "../../workspace/ModelPicker";
import { useFlag } from "../navigation";
import type { Drafts } from "./useDrafts";
import type { InspectorController } from "./useInspectorController";
import type { WorkspaceContext } from "./useWorkspaceControllers";
import { useStableRows } from "./useStableRows";

export type SessionController = ReturnType<typeof useSessionController>;
const JUMP_PAGE = 200;
const JUMP_MAX_PAGES = 10;

export function useSessionController(
  {
    server,
    nav,
    activeWs,
    activeProject,
    conversation,
    device,
    missingDevice,
    portableOffline,
    notify,
  }: WorkspaceContext,
  drafts: Drafts,
  { tasks }: InspectorController,
  filterMembers: boolean,
  autoSelectWorkspace: boolean,
) {
  const {
    workspaces,
    projects,
    connected,
    connectionGeneration,
    markSeen,
    loadMessages,
    deleteWorkspace,
    loadMessageDetails,
    loadSubagentEvents,
    cancelSubagent,
    cancelQueued,
    interrupt,
    removeAgent,
    clearContext,
    sendMessage,
  } = server;
  const { activeWsId, setActiveWsId } = drafts;
  const activeWsRef = useRef(activeWs);
  activeWsRef.current = activeWs;
  const workspacesRef = useRef(workspaces);
  workspacesRef.current = workspaces;
  const sortedWorkspaces = useMemo(
    () =>
      [...workspaces].sort(
        (a, b) => (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt),
      ),
    [workspaces],
  );
  useEffect(() => {
    if (!autoSelectWorkspace) return;
    if (!activeWsId && sortedWorkspaces.length > 0) setActiveWsId(sortedWorkspaces[0].id);
    if (activeWsId && server.initialized && !activeWs)
      setActiveWsId(sortedWorkspaces[0]?.id ?? null);
  }, [
    autoSelectWorkspace,
    sortedWorkspaces,
    activeWsId,
    activeWs,
    setActiveWsId,
    server.initialized,
  ]);
  useEffect(() => {
    if (activeWsId) {
      try {
        localStorage.setItem("activeWsId", activeWsId);
      } catch {}
    }
  }, [activeWsId]);

  const links = useStableRows(
    [...workspaces, ...projects].map(({ id, name }) => ({ id, name })),
    (a, b) => a.id === b.id && a.name === b.name,
  );
  const sessionLinks = useMemo(() => {
    const names = new Map(links.map(({ id, name }) => [id, name]));
    return { nameOf: (id: string) => names.get(id) };
  }, [links]);
  const onSelectWorkspace = useCallback(
    (id: string) =>
      nav.patch(
        {
          workspace: id,
          drawer: undefined,
          devices: undefined,
          board: undefined,
          agents: undefined,
          sent: undefined,
          message: undefined,
          panel: undefined,
          file: undefined,
          maximized: undefined,
        },
        nav.route.drawer || nav.route.devices ? "replace" : "push",
      ),
    [nav],
  );
  // A direct session link should reveal the chat even when its project has a saved layout.
  const requestedChat = useRef<typeof nav.route>(null);
  const openWorkspace = useCallback(
    (id: string, target: "chat" | "layout" = "chat") => {
      if (!workspacesRef.current.some((w) => w.id === id)) {
        notify(uiText("thatSessionNoLongerExists"));
        return;
      }
      onSelectWorkspace(id);
      requestedChat.current = target === "chat" ? nav.route : null;
    },
    [onSelectWorkspace, notify, nav],
  );
  const onDeleteWorkspace = useCallback(
    (id: string) => {
      deleteWorkspace(id);
      setActiveWsId((current) => (current === id ? null : current));
    },
    [deleteWorkspace, setActiveWsId],
  );

  const [filters, setFilters] = useState(() => new Map<string, string>());
  const selectMember = useCallback(
    (id: string | null) => {
      if (!activeWsId) return;
      setFilters((prev) => {
        const next = new Map(prev);
        if (id) next.set(activeWsId, id);
        else next.delete(activeWsId);
        return next;
      });
    },
    [activeWsId],
  );
  const filterId = activeWs && filterMembers ? filters.get(activeWs.id) : undefined;
  const member =
    filterId && conversation && conversation.members.length > 1
      ? conversation.members.find(({ agent }) => agent.id === filterId)?.agent
      : undefined;
  useEffect(() => {
    if (filterId && !member) selectMember(null);
  }, [filterId, member, selectMember]);
  const thread = useMemo(
    () => (activeWs && member ? memberThread(activeWs, member) : activeWs),
    [activeWs, member],
  );
  const memberId = member?.id;
  const isAnyRunning = activeWs?.agents.some(isAgentActive) ?? false;
  const deviceName = device ? deviceLabel(device, server.hosts) : activeWs?.hostId;
  const activeHostId = activeWs?.hostId;
  const { refreshModels } = server;
  const deviceModels = useMemo(
    () => modelsForDevice(modelsForHost(server.hosts, activeHostId, server.models), device, false),
    [server.hosts, activeHostId, server.models, device],
  );
  const conversationModels = useMemo(
    () => modelsForDevice(deviceModels, device, !!activeWs?.task),
    [deviceModels, device, activeWs?.task],
  );
  const refreshDeviceModels = useCallback(() => {
    if (activeHostId) refreshModels(activeHostId);
  }, [activeHostId, refreshModels]);
  const refreshingModels = !!(activeHostId && server.refreshingModels[activeHostId]);

  const addAgentFor = nav.route.add;
  const setAddAgentFor = useCallback(
    (id: string | null) => nav.patch({ add: id ?? undefined }, id ? "push" : "close"),
    [nav],
  );
  const taskActions = tasks.actions;
  const agentActions = useMemo<AgentPopoverActions>(
    () => ({
      onStop: (id) => void interrupt(id),
      onAddAgent: (id) => setAddAgentFor(id),
      onClearContext: (id, agentId) => clearContext(id, agentId),
      onRemoveAgent: (id, agentId) => removeAgent(id, agentId),
      onSetModel: (id, agentId, model) => void sendMessage(id, `/model ${model}`, agentId),
      onSetEffort: (id, agentId, effort) => void sendMessage(id, `/effort ${effort}`, agentId),
      ...taskActions,
    }),
    [setAddAgentFor, interrupt, clearContext, removeAgent, sendMessage, taskActions],
  );
  const agentHost = addAgentFor ? workspaces.find((w) => w.id === addAgentFor)?.hostId : undefined;
  const agentAccounts =
    server.hosts.find((host) => host.id === agentHost)?.accounts ??
    (agentHost === "local" ? server.accounts : []);

  const attended = usePageAttended();
  const showingSent = !!nav.route.sent;
  const setShowingSent = useFlag(nav, "sent");
  const fullConversation =
    !!activeWs && !memberId && !showingSent && !nav.route.drawer && !nav.route.settings;
  const activeBusy = activeWs?.agents.some((a) => a.busy) ?? false;
  const needsMark = (activeWs?.unread ?? 0) > 0;
  const marked = useRef<{ generation: number; id: string; busy: boolean } | null>(null);
  const [finishedStatus, setFinishedStatus] = useState<Record<string, "done" | "failed">>({});
  const markVisibleConversation = useCallback(() => {
    // mark_seen acknowledges the entire workspace, including any hidden replies.
    if (!activeWsId || !fullConversation || !attended || !connected || portableOffline) {
      marked.current = null;
      return;
    }
    const last = marked.current;
    if (
      !needsMark &&
      last?.generation === connectionGeneration &&
      last.id === activeWsId &&
      last.busy === activeBusy
    )
      return;
    marked.current = { generation: connectionGeneration, id: activeWsId, busy: activeBusy };
    markSeen(activeWsId);
    setFinishedStatus((prev) => {
      if (!(activeWsId in prev)) return prev;
      const next = { ...prev };
      delete next[activeWsId];
      return next;
    });
  }, [
    activeWsId,
    fullConversation,
    needsMark,
    activeBusy,
    attended,
    connected,
    connectionGeneration,
    portableOffline,
    markSeen,
  ]);
  const seenTicks = useRef<Record<string, number>>({});
  useEffect(() => {
    const seen: string[] = [];
    for (const ws of workspaces) {
      const tick = ws.seenTick ?? 0;
      if (tick !== (seenTicks.current[ws.id] ?? 0)) seen.push(ws.id);
      seenTicks.current[ws.id] = tick;
    }
    if (seen.length === 0) return;
    setFinishedStatus((prev) => {
      if (!seen.some((id) => id in prev)) return prev;
      const next = { ...prev };
      for (const id of seen) delete next[id];
      return next;
    });
  }, [workspaces]);
  const prevRunning = useRef<Record<string, boolean>>({});
  useEffect(() => {
    const updates: Record<string, "done" | "failed"> = {};
    for (const ws of workspaces) {
      const running = ws.agents.some((agent) => agent.busy);
      if (prevRunning.current[ws.id] && !running && ws.id !== activeWsId && (ws.unread ?? 0) > 0) {
        const lastAgent = [...ws.messages].reverse().find((message) => message.kind === "agent");
        updates[ws.id] = lastAgent?.status === "error" ? "failed" : "done";
      }
      prevRunning.current[ws.id] = running;
    }
    if (Object.keys(updates).length) setFinishedStatus((prev) => ({ ...prev, ...updates }));
  }, [activeWsId, workspaces]);

  // Each visible pane checks in, including unfocused splits. Preserve the old
  // page while the latest one is in flight and coalesce remounts in this generation.
  const pages = useRef(
    new Map<
      string,
      { generation: number; libraryHost?: string; reconnects: number; loaded: boolean }
    >(),
  );
  const ensureLatest = useCallback(
    (ws: Workspace) => {
      if (!connected) return;
      const libraryHost = workspaceLibraryHost(ws);
      const reconnects = server.hosts.find((host) => host.id === libraryHost)?.reconnects ?? 0;
      const previous = pages.current.get(ws.id);
      const loaded = !!ws.messagesLoaded;
      pages.current.set(ws.id, {
        generation: connectionGeneration,
        libraryHost,
        reconnects,
        loaded,
      });
      if (
        !previous ||
        previous.generation !== connectionGeneration ||
        previous.libraryHost !== libraryHost ||
        previous.reconnects !== reconnects ||
        (previous.loaded && !loaded)
      ) {
        loadMessages(ws.id);
      }
    },
    [connected, connectionGeneration, loadMessages, server.hosts],
  );

  const loadEarlier = useCallback(() => {
    const oldest = activeWs?.messages[0];
    if (!connected || !activeWs?.hasMore || activeWs.loadingOlder || !oldest) return false;
    loadMessages(activeWs.id, oldest.timestamp);
    return true;
  }, [activeWs, connected, loadMessages]);

  const [pendingJump, setPendingJump] = useState<{
    wsId: string;
    msgId: string;
    pages: number;
    waitForPage?: number;
  } | null>(null);
  const [jumpTarget, setJumpTarget] = useState<{ wsId: string; msgId: string } | null>(null);
  const [highlight, setHighlight] = useState<{ wsId: string; msgId: string } | null>(null);
  const highlightMsgId = highlight?.wsId === activeWsId ? highlight.msgId : null;
  const cancelJump = useCallback(() => setPendingJump(null), []);
  const finishJump = useCallback(() => setJumpTarget(null), []);
  const linkedMessage = nav.route.message;
  const jumpWorkspace = useRef<string | null>(null);
  useLayoutEffect(() => {
    setJumpTarget(null);
    const switched = jumpWorkspace.current !== activeWsId;
    jumpWorkspace.current = activeWsId;
    if (switched) setHighlight(null);
    const cached = activeWsRef.current;
    setPendingJump(
      activeWsId && linkedMessage
        ? {
            wsId: activeWsId,
            msgId: linkedMessage,
            pages: 0,
            waitForPage:
              switched &&
              cached?.messagesLoaded &&
              pages.current.get(activeWsId)?.generation !== connectionGeneration
                ? (cached.latestPageTick ?? 0)
                : undefined,
          }
        : null,
    );
  }, [activeWsId, linkedMessage, connectionGeneration]);
  const requestMessage = useCallback(
    (msgId: string) => {
      if (activeWsId) setPendingJump({ wsId: activeWsId, msgId, pages: 0 });
    },
    [activeWsId],
  );
  const jumpToMessage = useCallback(
    (wsId: string, msgId: string) => {
      if (nav.route.message === msgId && nav.route.workspace === wsId)
        setPendingJump({ wsId, msgId, pages: 0 });
      nav.patch(
        {
          workspace: wsId,
          drawer: undefined,
          sent: undefined,
          agents: undefined,
          message: msgId,
          panel: undefined,
          file: undefined,
          maximized: undefined,
        },
        nav.route.drawer ? "replace" : "push",
      );
    },
    [nav],
  );
  useEffect(() => {
    const jump = pendingJump;
    if (!jump) return;
    if (activeWsId !== jump.wsId) {
      setPendingJump(null);
      return;
    }
    if (!activeWs?.messagesLoaded || jump.waitForPage === (activeWs.latestPageTick ?? 0)) return;
    if (activeWs.messages.some((message) => message.id === jump.msgId)) {
      if (memberId && !thread?.messages.some((message) => message.id === jump.msgId)) {
        selectMember(null);
        return;
      }
      setPendingJump(null);
      setJumpTarget({ wsId: jump.wsId, msgId: jump.msgId });
      setHighlight({ wsId: jump.wsId, msgId: jump.msgId });
      return;
    }
    if (!connected || portableOffline || activeWs.loadingOlder) return;
    const oldest = activeWs.messages[0];
    if (activeWs.hasMore && oldest && jump.pages < JUMP_MAX_PAGES) {
      loadMessages(activeWs.id, oldest.timestamp, JUMP_PAGE);
      setPendingJump({ ...jump, pages: jump.pages + 1 });
    } else {
      setPendingJump(null);
      notify(uiText("thatMessageIsNoLongerInThe"));
    }
  }, [
    pendingJump,
    activeWsId,
    activeWs,
    connected,
    portableOffline,
    loadMessages,
    memberId,
    thread,
    selectMember,
    notify,
  ]);
  useEffect(() => {
    if (!highlight) return;
    const timer = setTimeout(() => setHighlight(null), 2100);
    return () => clearTimeout(timer);
  }, [highlight]);

  const onLoadDetails = useCallback(
    (messageId: string) => {
      if (activeWsRef.current) loadMessageDetails(activeWsRef.current.id, messageId);
    },
    [loadMessageDetails],
  );
  const onLoadSubagentEvents = useCallback(
    (messageId: string, taskId: string) => {
      if (activeWsRef.current) loadSubagentEvents(activeWsRef.current.id, messageId, taskId);
    },
    [loadSubagentEvents],
  );
  const onCancelSubagent = useCallback(
    (agentId: string, taskId: string) => {
      if (activeWsRef.current) cancelSubagent(activeWsRef.current.id, agentId, taskId);
    },
    [cancelSubagent],
  );
  const onCancelQueued = useCallback(
    (messageId: string) => {
      if (activeWsRef.current) cancelQueued(activeWsRef.current.id, messageId);
    },
    [cancelQueued],
  );
  const settledAgents = useStableRows(
    activeWs?.agents ?? [],
    (a, b) =>
      a.id === b.id &&
      a.name === b.name &&
      a.avatar === b.avatar &&
      a.color === b.color &&
      a.model === b.model,
  );

  return {
    activeWsId,
    activeWs,
    activeProject,
    conversation,
    deviceModels,
    conversationModels,
    refreshDeviceModels,
    refreshingModels,
    isTaskWs: !!activeWs?.task,
    device,
    deviceName,
    missingDevice,
    portableOffline,
    sortedWorkspaces,
    sessionLinks,
    onSelectWorkspace,
    openWorkspace,
    requestedChat,
    markVisibleConversation,
    onDeleteWorkspace,
    member,
    thread,
    memberId,
    selectMember,
    isAnyRunning,
    canArchive: !!activeWs && activeWs.archivedAt == null && conversation?.role !== "leader",
    archiveWorkspace: server.archiveWorkspace,
    unarchiveWorkspace: server.unarchiveWorkspace,
    setReporting: server.setReporting,
    archiveAfterDays: server.archiveAfterDays,
    agentsOpen: tasks.open,
    selectedAgentId: tasks.agentId,
    openAgents: tasks.show,
    selectAgent: tasks.selectAgent,
    closeAgents: tasks.close,
    addAgentFor,
    setAddAgentFor,
    addAgent: server.addAgent,
    agentAccounts,
    agentActions,
    finishedStatus,
    showingSent,
    setShowingSent,
    linkedMessage,
    jumpToMessage,
    pendingJump,
    requestMessage,
    cancelJump,
    finishJump,
    jumpTarget: jumpTarget?.wsId === activeWsId ? jumpTarget : null,
    highlightMsgId,
    loadEarlier,
    ensureLatest,
    onLoadDetails,
    onLoadSubagentEvents,
    onCancelSubagent,
    onCancelQueued,
    settledAgents,
  };
}

function memberThread(ws: Workspace, member: AgentInfo) {
  return {
    ...ws,
    agents: [member],
    messages: ws.messages.filter((m) => {
      if (m.kind === "agent") return m.agentId === member.id;
      if (m.kind !== "user" || m.from) return false;
      return m.recipientId === member.id;
    }),
  };
}

const IDLE_MS = 5 * 60_000;
const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

function usePageAttended(): boolean {
  const [present, setPresent] = useState(
    () => document.visibilityState === "visible" && document.hasFocus(),
  );
  const [reloaded] = useState(() => {
    try {
      return sessionStorage.getItem(AUTO_RELOAD) !== null;
    } catch {
      return false;
    }
  });
  const [active, setActive] = useState(!reloaded);
  useEffect(() => {
    if (reloaded) {
      try {
        sessionStorage.removeItem(AUTO_RELOAD);
      } catch {}
    }
    let idle: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    const touched = () => {
      if (Date.now() - last < 10_000 && idle) return;
      last = Date.now();
      setActive(true);
      clearTimeout(idle);
      idle = setTimeout(() => setActive(false), IDLE_MS);
    };
    const update = () => {
      const now = document.visibilityState === "visible" && document.hasFocus();
      setPresent(now);
      if (now) touched();
    };
    if (!reloaded) touched();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    for (const event of INPUT_EVENTS) window.addEventListener(event, touched, { passive: true });
    return () => {
      clearTimeout(idle);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      for (const event of INPUT_EVENTS) window.removeEventListener(event, touched);
    };
  }, [reloaded]);
  return present && active;
}
