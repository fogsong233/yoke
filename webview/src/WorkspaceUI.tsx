import { TaskSearchDialog } from "./workspace/TaskSearchDialog";
import "./ui/navigation/classic.css";
import { useFlag } from "./core/navigation";
import { taskModels, workerDevices, workspaceConversation } from "./core/conversation";
import { deviceLabel } from "./core/device-label";
import { readSetting, writeSetting } from "./core/settings";
import { Surface } from "./ui/Surface";
import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useSyncExternalStore,
} from "react";
import {
  getAppearance,
  expressiveLayout,
  measureAppearanceChange,
  subscribeAppearance,
  type ThemeProps,
} from "./appearance";
import {
  AUTO_RELOAD,
  type Message,
  type AgentInfo,
  type IssueModules,
  type Project,
  type Workspace,
} from "./state/useServer";
import { groupWorkspaces } from "./sidebar/groups";
import { agentQueues, agentState, isAgentActive, pillLabel } from "./workspace/agents";
import { SidePanel, useViewportWidth } from "./panels/SidePanel";
import { Rail, type RailItem } from "./panels/Rail";
import { AgentPopover, type AgentPopoverActions } from "./workspace/AgentPopover";
import { workCount } from "./panels/SessionTasks";
import { TaskSearchPanel } from "./workspace/TaskSearchPanel";
import { DeviceBrowser } from "./panels/DeviceBrowser";
import { FilesPanel, type CodeQuote } from "./panels/FilesPanel";
import {
  fileRoots,
  primaryObjectiveId,
  scopeSessions,
  sessionState,
  stateSummary,
} from "./panels/scope";
import { FileOpenContext, fileTarget, type FileRef } from "./chat/fileRef";
import { extractImageFiles, installMacCtrlClipboard } from "./chat/clipboard";
import { installMacTextKeys } from "./chat/textKeys";
import { isImeKeyEvent } from "./chat/ime";
import { AgentAvatar } from "./workspace/avatar";
import { formatRelative, shortModel } from "./format";
import {
  MessageItem as BaseMessage,
  MessageBoundary,
  originLabel,
  SessionLinkContext,
} from "./chat/messages";
import { FolderActivity } from "./workspace/FolderActivity";
import { AddAgentDialog, CreateWorkspaceDialog, ConfirmDialog } from "./workspace/dialogs";
import { StartDialog, StartPage } from "./workspace/StartPage";
import { TaskDialog } from "./workspace/TaskDialog";
import { UpgradeTaskDialog } from "./workspace/TaskUpgrade";
import { Sidebar as BaseSidebar } from "./sidebar/Sidebar";
import { useEdgeStretch } from "./ui/stretch";
import { ThemeIcon } from "./ui/widgets";

import { LookSheet } from "./ui/Sheet";
import { FloatingButton } from "./ui/FloatingButton";
import type { SentPull } from "./ui/navigation/pull";
import { useDrawerSwipe } from "./ui/navigation/useDrawerSwipe";
import {
  dismissSent,
  hasLandingSpace,
  sentDestination,
  trimLanding,
} from "./ui/navigation/landing";
import { GitBar } from "./workspace/GitBar";
import { ReportSwitch } from "./workspace/ReportSwitch";
import { backendOfModel } from "./workspace/ModelPicker";
import { BoardPage, type SessionInfo } from "./project/BoardPage";
import { HistoryHint } from "./chat/HistoryHint";
import {
  viewportVars,
  PHONE,
  fullHeight,
  keyboardOpen,
  isStandalone,
  readSafeTop,
  type ViewportMetrics,
} from "./viewport/viewport";
import {
  ViewportTracker,
  healViewport,
  isAtBottom,
  isTextInput,
  settleScroller,
} from "./viewport/viewportHeal";
import { imageCandidate, uploadImage } from "./state/uploadImage";
import { uploadSnapshot } from "./dev/debugSnapshot";

// Re-exported for tests and for anyone importing the old single-file layout.
const loadSentMessages = () => import("./ui/navigation/SentMessages");
const warmSentMessages = () => void loadSentMessages().catch(() => {});

// Paging back to a search hit: the server's maximum page, and how far back
// to go before giving up.
const JUMP_PAGE = 200;
const NO_ISSUES: IssueModules = [];
const JUMP_MAX_PAGES = 10;

function addressedTo(text: string) {
  return text.match(/(?:^|\s)@(\S+)/)?.[1] ?? null;
}

function resolveMention(agents: AgentInfo[], token: string) {
  return agents.find((a) => a.name === token || a.id === token);
}

function mentionToken(agents: AgentInfo[], agent: AgentInfo) {
  const { name, id } = agent;
  return name &&
    !/\s/.test(name) &&
    !agents.some((a) => a.id !== id && (a.name === name || a.id === name))
    ? name
    : id;
}

const messageRecipients = new WeakMap<Message, string | null>();

function memberThread(ws: Workspace, member: AgentInfo) {
  const recipients = new Map<string, string | undefined>();
  return {
    ...ws,
    agents: [member],
    messages: ws.messages.filter((m) => {
      if (m.kind === "agent") return m.agentId === member.id;
      if (m.kind !== "user" || m.from) return false;
      let to = messageRecipients.get(m);
      if (to === undefined) {
        to = addressedTo(m.content);
        if (m.status === "done") messageRecipients.set(m, to);
      }
      if (to === null) return false;
      if (!recipients.has(to)) recipients.set(to, resolveMention(ws.agents, to)?.id);
      return recipients.get(to) === member.id;
    }),
  };
}

function resizeComposer(el: HTMLTextAreaElement) {
  el.style.height = "36px";
  el.style.height = Math.min(el.scrollHeight, 120) + "px";
}

export function WorkspaceUI({ nav, server, openSettings, drafts }: ThemeProps) {
  const { theme, device: viewport } = useSyncExternalStore(subscribeAppearance, getAppearance);
  const expressive = theme.layout === "expressive";
  const docked = expressive && viewport === "desktop";
  const Sidebar = theme.Sidebar ?? BaseSidebar;
  const MessageItem = theme.Message ?? BaseMessage;
  const themePanelIcon = theme.widgets?.PanelIcon;
  const {
    workspaceIds,
    activeWsId,
    setActiveWsId,
    activeWsIdRef,
    inputMapRef,
    textareaRef,
    hasInput,
    setHasInput,
    sendingRef,
    sending,
    markSending,
    pendingImages,
    restoringImages,
    quotedMsg,
    confirmSend,
    updateExtras,
  } = drafts;
  const {
    workspaces,
    projects,
    issues,
    connected,
    presets,
    models,
    commands,
    hosts,
    systemStatus,
    createWorkspace,
    createTask,
    promoteTask,
    renameProject,
    deleteProject,
    deleteWorkspace,
    addAgent,
    removeAgent,
    sendMessage,
    abort,
    interrupt,
    cancelWakeup,
    markSeen,
    clearContext,
    loadMessages,
    loadMessageDetails,
    loadSubagentEvents,
    cancelSubagent,
    cancelQueued,
    accounts,
    defaultAccount,
    setDefaultAccount,
    startReplayDemo,
    lastError,
    clearError,
    searchServer,
    searchResults,
    listDirs,
    dirSuggestions,
    archiveWorkspace,
    unarchiveWorkspace,
    setReporting,
    purgeArchived,
    archiveProject,
    archiveAfterDays,
  } = server;
  // Sessions and projects named in the chat, by their names as they are now;
  // recomputed only when one of those names changes.
  const namesKey = [...workspaces, ...projects].map((x) => `${x.id}\t${x.name}`).join("\n");
  const sessionLinks = useMemo(() => {
    const names = new Map(namesKey.split("\n").map((l) => l.split("\t") as [string, string]));
    return { nameOf: (id: string) => names.get(id) };
  }, [namesKey]);
  // The archived sessions a Clear asked to delete: a project's, or (null)
  // those in no project.
  const [purgeScope, setPurgeScope] = useState<{ projectId: string | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (drafts.failed)
      setNotice("Browser storage unavailable. Your latest draft may not survive a reload.");
  }, [drafts.failed]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(t);
  }, [notice]);
  const takeSnapshot = useCallback(() => {
    uploadSnapshot().then(
      (p) => setNotice(`Snapshot saved: ${p}`),
      (e) => setNotice(`Snapshot failed: ${e instanceof Error ? e.message : e}`),
    );
  }, []);

  // Server errors (busy agent, cancel failures...) were previously only
  // logged to the console; surface them as a dismissible toast.
  useEffect(() => {
    if (!lastError) return;
    const t = setTimeout(clearError, 6000);
    return () => clearTimeout(t);
  }, [lastError, clearError]);

  // iOS Safari overlays the keyboard on top of a 100vh layout instead of
  // resizing it, hiding the input row and the newest messages. Track the
  // visual viewport and size the app to it; keep the bottom in view while
  // the composer is focused. In a standalone home-screen app the layout
  // viewport can also stay stuck ~60px short of the screen, which is why the
  // facts below carry the screen height and the top safe-area inset.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    // Safe-area insets only change on rotation, so probe them there rather
    // than on every visual-viewport scroll event.
    let safeTop = readSafeTop();
    const facts = (): ViewportMetrics => ({
      vvHeight: vv.height,
      vvOffsetTop: vv.offsetTop,
      innerHeight: window.innerHeight,
      screenHeight: window.screen.height,
      safeTop,
      standalone: isStandalone(),
    });
    const tracker = new ViewportTracker(Math.max(window.innerHeight, fullHeight(facts()) ?? 0));
    let healTimer: ReturnType<typeof setTimeout> | undefined;
    const heal = () => {
      const f = facts();
      // A focused field means the keyboard is up or animating in, whatever
      // the viewport numbers say at this instant; the focusout heal follows.
      const keyboard = keyboardOpen(f) || isTextInput(document.activeElement);
      if (!tracker.needsHeal(window.innerHeight, keyboard)) return;
      healViewport(appRef.current, messagesContainerRef.current);
    };
    const scheduleHeal = () => {
      clearTimeout(healTimer);
      healTimer = setTimeout(heal, 140);
    };
    const onFocusOut = (e: FocusEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT")) scheduleHeal();
    };
    document.addEventListener("focusout", onFocusOut);
    const onWindowResize = () => {
      safeTop = readSafeTop();
      tracker.observe(window.innerHeight);
      scheduleHeal();
    };
    window.addEventListener("resize", onWindowResize);
    let keyboardWasOpen = keyboardOpen(facts());
    const apply = () => {
      // Pin the app to the keyboard-free visible strip: size it to the
      // visual viewport AND follow its pan offset. (Never call scrollTo here
      // — that fights the browser's own scroll-into-view and pushes the
      // composer back under the keyboard.)
      const el = document.documentElement;
      const f = facts();
      const keyboard = keyboardOpen(f);
      const scroller = messagesContainerRef.current;
      const focused = document.activeElement === textareaRef.current;
      // Measured before the box changes: whether to stay glued to the end.
      const inExpressiveLayout = expressiveLayout(el);
      const atBottom =
        !!scroller &&
        scroller.clientHeight > 0 &&
        !hasLandingSpace(scroller) &&
        isAtBottom(scroller, inExpressiveLayout ? 8 : 4);
      appRef.current?.toggleAttribute("data-keyboard-open", keyboard);
      const vars = viewportVars(f);
      if (vars.height) el.style.setProperty("--app-height", vars.height);
      else el.style.removeProperty("--app-height");
      if (vars.offset) el.style.setProperty("--app-offset", vars.offset);
      else el.style.removeProperty("--app-offset");
      if ((inExpressiveLayout ? atBottom : focused) && scroller)
        scroller.scrollTop = scroller.scrollHeight;
      if (keyboard !== keyboardWasOpen) {
        // The scroller's box just changed height: see settleScroller.
        keyboardWasOpen = keyboard;
        if (
          focused &&
          keyboard &&
          inExpressiveLayout &&
          !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
        ) {
          textareaRef.current
            ?.closest(".input-row")
            ?.animate?.(
              [
                { transform: "translateY(15px) scale(.97,1.07)" },
                { transform: "translateY(-5px) scale(1.01,.965)", offset: 0.52 },
                { transform: "translateY(1px) scale(.998,1.01)", offset: 0.8 },
                { transform: "none" },
              ],
              { duration: 420, easing: "cubic-bezier(.22,.65,.3,1)" },
            );
        }
        requestAnimationFrame(() =>
          settleScroller(scroller, atBottom || (focused && !inExpressiveLayout)),
        );
      }
    };
    apply();
    vv.addEventListener("resize", apply);
    vv.addEventListener("scroll", apply);
    return () => {
      vv.removeEventListener("resize", apply);
      vv.removeEventListener("scroll", apply);
      window.removeEventListener("resize", onWindowResize);
      document.removeEventListener("focusout", onFocusOut);
      clearTimeout(healTimer);
    };
  }, [textareaRef]);
  const appRef = useRef<HTMLDivElement>(null);
  // The side panels' heads are as tall as the chat header (styles.css).
  const headerRef = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() =>
      appRef.current?.style.setProperty("--chat-header-height", `${el.offsetHeight}px`),
    );
    observer.observe(el, { box: "border-box" });
    return () => observer.disconnect();
  }, []);

  // Set when switching to a workspace whose draft should be typed on at once.
  const focusComposerRef = useRef(false);
  const setDevices = useFlag(nav, "devices");
  const showCreate = nav.route.create;
  const setShowCreate = useFlag(nav, "create");
  const [createHost, setCreateHost] = useState<string>();
  const [createInPath, setCreateInPath] = useState<string | undefined>(undefined);
  // The workspace the Add Agent dialog is open for.
  const addAgentFor = nav.route.add;
  const setAddAgentFor = useCallback(
    (id: string | null) => nav.patch({ add: id ?? undefined }, id ? "push" : "close"),
    [nav],
  );
  // The side panel open beside the chat: pinned (the chat makes room),
  // floating over it, or maximised over the chat area until it closes.
  // Pinning persists, and so does a width once dragged; code needs more
  // room than the lists, so the Files panel has its own.
  const openPanel = nav.route.panel;
  // Pinned unless chosen otherwise: floating over the chat, a panel cuts its
  // lines mid-word and covers Send (its width always leaves the chat room).
  const [panelPinned, setPanelPinned] = useState(() => readSetting("panelDock") !== "0");
  // Maximised for the workspace it was maximised in: opening another one
  // shows its chat.
  const panelMax = !!nav.route.maximized;
  const [filesWidth, setFilesWidth] = useSavedWidth("filesPanelWidth");
  const agentsChipRef = useRef<HTMLButtonElement>(null);
  const agentAnchor = useRef<HTMLElement | null>(null);
  const agentPopover =
    nav.route.agents === undefined
      ? null
      : {
          agentId: nav.route.agents || null,
          anchor: agentAnchor.current?.isConnected ? agentAnchor.current : agentsChipRef.current,
          align: nav.route.agents ? ("left" as const) : ("right" as const),
        };
  const closeAgentPopover = useCallback(() => {
    agentAnchor.current = null;
    nav.patch({ agents: undefined }, "close");
  }, [nav]);
  const toggleAgentsPopover = useCallback(() => {
    if (nav.route.agents !== undefined && agentAnchor.current === agentsChipRef.current)
      return closeAgentPopover();
    agentAnchor.current = agentsChipRef.current;
    nav.patch({ agents: "" });
  }, [nav, closeAgentPopover]);
  const openAgentFromChat = useCallback(
    (agentId: string, anchor: HTMLElement) => {
      if (nav.route.agents === agentId && agentAnchor.current === anchor)
        return closeAgentPopover();
      agentAnchor.current = anchor;
      nav.patch({ agents: agentId });
    },
    [nav, closeAgentPopover],
  );
  const fileTargets = useRef(new Map<string, FileRef & { owner?: string }>());
  const workspacesRef = useRef(workspaces);
  workspacesRef.current = workspaces;
  const closePanel = useCallback(
    () => nav.patch({ panel: undefined, file: undefined, maximized: undefined }, "close"),
    [nav],
  );
  const togglePanel = useCallback(
    (panel: PanelId) => {
      if (nav.route.panel === panel) return closePanel();
      nav.patch({
        panel,
        file: panel === "files" ? fileTargets.current.get(nav.route.workspace ?? "") : undefined,
        maximized: undefined,
      });
    },
    [nav, closePanel],
  );
  const toggleMax = useCallback(
    () =>
      nav.patch(
        { maximized: nav.route.maximized ? undefined : true },
        nav.route.maximized ? "close" : "push",
      ),
    [nav],
  );
  const fileSeq = useRef(0);
  const showFile = useCallback(
    (wsId: string, ref: FileRef, session: string) => {
      if (nav.route.workspace !== session) return;
      if (workspacesRef.current.find((w) => w.id === wsId)?.task) {
        setNotice("Temporary conversations have no files.");
        return;
      }
      fileSeq.current++;
      const file = { ...ref, owner: wsId };
      fileTargets.current.set(session, file);
      nav.patch({ panel: "files", file });
    },
    [nav, setNotice],
  );
  const togglePin = useCallback(() => {
    writeSetting("panelDock", panelPinned ? "0" : "1");
    setPanelPinned(!panelPinned);
  }, [panelPinned]);
  // The project whose board page is open, whichever workspace is.
  const boardProjectId = nav.route.board;
  const closeBoard = useCallback(() => nav.patch({ board: undefined }, "close"), [nav]);
  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);
  const closeDeleteProject = useCallback(() => setDeletingProjectId(null), []);
  const [upgradeTask, setUpgradeTask] = useState<string>();
  const [searchFor, setSearchFor] = useState<string>();
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  // A lead whose project has not arrived yet has nothing to delete.
  const askDeleteProject = useCallback((id: string) => {
    if (projectsRef.current.some((p) => p.id === id)) setDeletingProjectId(id);
  }, []);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [cmdQuery, setCmdQuery] = useState<string | null>(null);
  const [cmdIdx, setCmdIdx] = useState(0);
  const [normalWidth, setNormalWidth] = useState(260);
  const [drawerWidth, setDrawerWidth] = useState(304);
  const [collapsed, setCollapsed] = useState(false);
  const viewportWidth = useViewportWidth();
  const drawerLimit = Math.max(260, viewportWidth - 410);
  const sidebarWidth = docked ? (collapsed ? 0 : Math.min(drawerWidth, drawerLimit)) : normalWidth;
  const sidebarOpen = !!nav.route.drawer;
  const setSidebarOpen = useFlag(nav, "drawer");
  const showLook = nav.route.look;
  const setShowLook = useFlag(nav, "look");
  const openLook = useCallback(() => setShowLook(true), [setShowLook]);
  const closeDrawer = useCallback(() => {
    if (docked) setCollapsed(true);
    else setSidebarOpen(false);
  }, [docked, setSidebarOpen]);
  const openDrawer = () => {
    if (docked) setCollapsed(false);
    else setSidebarOpen(true);
  };
  useLayoutEffect(() => {
    if (docked && sidebarOpen) nav.patch({ drawer: undefined }, "replace");
  }, [docked, nav, sidebarOpen]);
  useEffect(() => {
    if (!expressive && showLook) nav.patch({ look: undefined, settings: "Appearance" }, "replace");
  }, [expressive, showLook, nav]);
  const [sent, setSent] = useState<{
    wsId: string;
    pull?: SentPull;
    View: Awaited<ReturnType<typeof loadSentMessages>>["SentMessages"];
  } | null>(null);
  const sentRequest = useRef({ version: 0 });
  useLayoutEffect(() => {
    setSent(null);
    const requests = sentRequest.current;
    return () => {
      requests.version++;
    };
  }, [activeWsId]);
  const revealChat = useCallback(() => {
    sentRequest.current.version++;
    setSent(null);
  }, []);
  const showingSent = sent !== null && sent.wsId === activeWsId;
  // The drawer's overlay outlives it a moment: the second tap of a double
  // tap on a session lands on it, not on whatever the closing drawer uncovers.
  const [sidebarShield, setSidebarShield] = useState(false);
  useEffect(() => {
    if (sidebarOpen) {
      setSidebarShield(true);
      return;
    }
    const t = setTimeout(() => setSidebarShield(false), 400);
    return () => clearTimeout(t);
  }, [sidebarOpen]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const compositionEndTsRef = useRef(0);

  const handleQuote = useCallback(
    (msg: Message) => {
      const { id, agentId, content, from } = msg;
      updateExtras((prev) => ({ ...prev, quote: { id, agentId, content, from } }));
    },
    [updateExtras],
  );

  const [searchQuery, setSearchQuery] = useState("");
  const historyKey = nav.getSnapshot().key;
  useLayoutEffect(() => {
    const query = nav.searches.get(historyKey);
    if (query !== undefined) setSearchQuery(query);
  }, [historyKey, nav]);
  const [highlightMsgId, setHighlightMsgId] = useState<string | null>(null);
  const prevRunningRef = useRef<Record<string, boolean>>({});
  const [finishedStatus, setFinishedStatus] = useState<Record<string, "done" | "failed">>({});
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(
    () =>
      measureAppearanceChange(() => {
        const box = messagesContainerRef.current;
        const pinned = box && !hasLandingSpace(box) && isAtBottom(box, 8);
        return () => {
          if (textareaRef.current) resizeComposer(textareaRef.current);
          if (pinned) box.scrollTop = box.scrollHeight;
        };
      }),
    [textareaRef],
  );

  const addImages = useCallback(
    (files: File[]) => {
      if (workspacesRef.current.find((w) => w.id === activeWsId)?.task) return;
      const images = files.map((file) => ({ file, preview: URL.createObjectURL(file) }));
      updateExtras((prev) => ({ ...prev, images: [...prev.images, ...images] }));
    },
    [updateExtras, activeWsId],
  );

  useEffect(
    () => installMacCtrlClipboard(() => textareaRef.current, addImages),
    [addImages, textareaRef],
  );
  useEffect(() => installMacTextKeys(), []);
  const projectFolders = useMemo(
    () => [
      ...projects.filter((p) => p.root).map((p) => ({ hostId: p.hostId ?? "local", cwd: p.root })),
      ...workspaces
        .filter((w) => w.projectLink && w.cwd)
        .map((w) => ({ hostId: w.hostId, cwd: w.cwd })),
    ],
    [projects, workspaces],
  );
  const draggingRef = useRef(false);

  const sortedWorkspaces = useMemo(
    () =>
      [...workspaces].sort((a, b) => {
        const aTime = a.lastMessageAt ?? a.createdAt;
        const bTime = b.lastMessageAt ?? b.createdAt;
        return bTime - aTime;
      }),
    [workspaces],
  );
  const activeWs = workspaces.find((w) => w.id === activeWsId);
  const conversation = useMemo(() => activeWs && workspaceConversation(activeWs), [activeWs]);
  const isTaskWs = !!activeWs?.task;
  useEffect(() => {
    if (isTaskWs && openPanel) closePanel();
  }, [isTaskWs, openPanel, closePanel]);
  const { taskSearch, grantTaskSearch, cancelTaskSearch } = server;
  useEffect(() => {
    if (taskSearch && taskSearch.workspaceId !== activeWsId) cancelTaskSearch();
    if (searchFor && searchFor !== activeWsId) setSearchFor(undefined);
    if (upgradeTask && (upgradeTask !== activeWsId || activeWs?.projectLink))
      setUpgradeTask(undefined);
  }, [activeWsId, activeWs?.projectLink, taskSearch, searchFor, upgradeTask, cancelTaskSearch]);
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
  const filterId = activeWs && expressive ? filters.get(activeWs.id) : undefined;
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
  useEdgeStretch(appRef, expressive && !docked ? (activeWs?.id ?? "empty") : undefined);
  const device = conversation
    ? hosts.find((h) => h.id === conversation.execution.hostId)
    : hosts[0];
  const deviceName = device ? deviceLabel(device, hosts) : activeWs?.hostId;
  const conversationModels = useMemo(
    () => taskModels(models, !!device?.taskChat),
    [models, device?.taskChat],
  );
  const nodeOwned = conversation?.record.kind === "node";
  const portableOffline = nodeOwned && !device?.connected;
  const missingDevice =
    !!conversation && !device && (conversation.execution.hostId !== "local" || hosts.length > 0);
  const agentHost = addAgentFor ? workspaces.find((w) => w.id === addAgentFor)?.hostId : undefined;
  const agentDevice = hosts.find((h) => h.id === agentHost);
  const deviceQuota = device?.quota;
  const remoteDevice = device?.type === "remote";
  const metrics =
    activeWs && remoteDevice && connected && device.connected ? device.metrics : undefined;
  const hasDeviceUsage =
    (remoteDevice || server.managedCenter) &&
    !!(device?.accounts?.length || deviceQuota?.some((q) => q.fiveHour || q.sevenDay || q.credits));
  const sidebarStatus = useMemo(() => {
    if (missingDevice) return null;
    if (remoteDevice || !systemStatus)
      return metrics || hasDeviceUsage ? { metrics, quota: deviceQuota ?? [] } : null;
    return deviceQuota ? { ...systemStatus, quota: deviceQuota } : systemStatus;
  }, [systemStatus, missingDevice, deviceQuota, hasDeviceUsage, remoteDevice, metrics]);
  const selectAccount = useCallback(
    (account: string | null) => {
      if (!missingDevice) setDefaultAccount(account, device?.id);
    },
    [device?.id, missingDevice, setDefaultAccount],
  );
  const projectId = conversation?.projectLink?.projectId;
  const activeProject =
    projectId === undefined ? undefined : projects.find((p) => p.id === projectId);
  const boardProject = projects.find((p) => p.id === boardProjectId);
  useEffect(() => {
    if (server.initialized && boardProjectId && !boardProject)
      nav.patch({ board: undefined }, "replace");
  }, [server.initialized, boardProjectId, boardProject, nav]);
  const onRenameProject = useCallback(
    (name: string) => {
      if (boardProjectId) renameProject(boardProjectId, name);
    },
    [boardProjectId, renameProject],
  );
  const onDeleteBoardProject = useCallback(() => {
    if (boardProjectId) setDeletingProjectId(boardProjectId);
  }, [boardProjectId]);
  // Sessions as the board shows them, stable across stream frames.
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
          .map((e) => {
            const [id, name, state] = e.split("\u0000");
            return [id, { name, state } as SessionInfo];
          }),
      ),
    [sessionsKey],
  );

  // What the side panels cover: the project's sessions, or this workspace.
  const scope = useMemo(
    () => scopeSessions(activeWs, workspaces, activeProject),
    [activeWs, workspaces, activeProject],
  );
  const activeWorkCount = thread ? workCount([thread]) : 0;
  const searchable =
    activeWs?.task &&
    !activeWs.archivedAt &&
    activeWs.agents.length &&
    connected &&
    device?.connected;
  const railItems: RailItem[] = [
    ...(searchable
      ? [
          {
            id: "search",
            label:
              taskSearch?.state === "done"
                ? "Dismiss search results"
                : taskSearch
                  ? "Revoke file search"
                  : "Allow file search",
            icon: "search" as const,
            active: !!taskSearch || searchFor === activeWs.id,
            onClick: () => (taskSearch ? cancelTaskSearch() : setSearchFor(activeWs.id)),
          },
        ]
      : []),
    ...(activeProject
      ? [
          {
            id: "board",
            label: `Objectives of ${activeProject.name}`,
            icon: "board" as const,
            page: true,
            active: boardProjectId === activeProject.id,
            onClick: () => {
              nav.patch({ agents: undefined, board: activeProject.id });
            },
          },
        ]
      : []),
    ...(isTaskWs
      ? []
      : [
          {
            id: "files",
            label: "Files",
            icon: "files" as const,
            active: openPanel === "files",
            onClick: () => togglePanel("files"),
          },
          {
            id: "changes",
            label: "Changes",
            icon: "changes" as const,
            active: openPanel === "changes",
            onClick: () => togglePanel("changes"),
          },
        ]),
  ];
  const fileScope = activeWsId ?? "";
  const targetFile = nav.route.file;
  const files = activeWs && {
    wsId: targetFile?.owner ?? activeWs.id,
    ref: targetFile ?? WORKSPACE_ROOT,
    seq: fileSeq.current + ":" + nav.revision,
  };
  const keepFile = (ref: FileRef, wsId: string) => {
    const file = { ...ref, owner: wsId };
    fileTargets.current.set(fileScope, file);
    nav.patch({ file });
  };
  const fileHost = workspaces.find((w) => w.id === files?.wsId)?.hostId;
  const roots = useMemo(() => fileRoots(scope), [scope]);
  // Opens a file named in the chat, relative to a workspace's folder: a
  // message delivered from another session names paths in that session's.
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
  // Sidebar folder groups; explicit expand/collapse choices persist.
  const wsGroups = useMemo(() => groupWorkspaces(workspaces, projects), [workspaces, projects]);
  const [groupOverrides, setGroupOverrides] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem("wsGroupOverrides") ?? "{}") as Record<
        string,
        boolean
      >;
    } catch {
      return {};
    }
  });
  const toggleGroup = useCallback((key: string, expanded: boolean) => {
    setGroupOverrides((prev) => {
      const next = { ...prev, [key]: expanded };
      try {
        localStorage.setItem("wsGroupOverrides", JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  // Switching into a workspace whose group was explicitly collapsed clears
  // that override once (e.g. jumping there from search), after which the
  // group can be collapsed again freely.
  useEffect(() => {
    if (!activeWsId) return;
    const g = wsGroups.find((grp) => grp.workspaces.some((w) => w.id === activeWsId));
    if (!g) return;
    setGroupOverrides((prev) => {
      if (prev[g.key] !== false) return prev;
      const next = { ...prev, [g.key]: true };
      try {
        localStorage.setItem("wsGroupOverrides", JSON.stringify(next));
      } catch {}
      return next;
    });
    // Deliberately keyed on the active workspace only: re-running on every
    // wsGroups identity change would instantly undo a manual collapse.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWsId]);
  const activeWsRef = useRef(activeWs);
  activeWsRef.current = activeWs;

  // Message props must keep their identity across stream frames, or every
  // memoized MessageItem re-renders on each one. Handlers read the active
  // workspace at call time; settled messages get an agents list that only
  // changes when an agent's name, look or model does, not with its
  // activity, which ticks every second while a tool runs.
  const onLoadSubagentEvents = useCallback(
    (messageId: string, taskId: string) => {
      const ws = activeWsRef.current;
      if (ws) loadSubagentEvents(ws.id, messageId, taskId);
    },
    [loadSubagentEvents],
  );
  const onCancelSubagent = useCallback(
    (agentId: string, taskId: string) => {
      const ws = activeWsRef.current;
      if (ws) cancelSubagent(ws.id, agentId, taskId);
    },
    [cancelSubagent],
  );
  const onCancelQueued = useCallback(
    (messageId: string) => {
      const ws = activeWsRef.current;
      if (ws) cancelQueued(ws.id, messageId);
    },
    [cancelQueued],
  );
  const onLoadDetails = useCallback(
    (messageId: string) => {
      const ws = activeWsRef.current;
      if (ws) loadMessageDetails(ws.id, messageId);
    },
    [loadMessageDetails],
  );
  const agentsLook = (activeWs?.agents ?? [])
    .map((a) => [a.id, a.name, a.avatar, a.color, a.model].join("\u0000"))
    .join("\n");
  const settledAgents = useMemo<AgentInfo[]>(
    () => activeWs?.agents ?? [],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on how the agents look; see above
    [agentsLook],
  );

  const onSelectWorkspace = useCallback(
    (id: string) => {
      revealChat();
      nav.patch(
        {
          workspace: id,
          drawer: undefined,
          devices: undefined,
          board: undefined,
          agents: undefined,
          sent: undefined,
          message: undefined,
          file: nav.route.panel === "files" ? fileTargets.current.get(id) : undefined,
          maximized: undefined,
        },
        nav.route.drawer || nav.route.devices ? "replace" : "push",
      );
    },
    [nav, revealChat],
  );
  // Links to other sessions (message senders, the board, the lead) can
  // outlive the session they point at.
  const openWorkspace = useCallback(
    (id: string) => {
      if (workspacesRef.current.some((w) => w.id === id)) onSelectWorkspace(id);
      else setNotice("That session no longer exists.");
    },
    [onSelectWorkspace],
  );
  const agentActions = useMemo<AgentPopoverActions>(
    () => ({
      onStop: (id) => void interrupt(id),
      onAddAgent: (id) => setAddAgentFor(id),
      onClearContext: (id, agentId) => clearContext(id, agentId),
      onRemoveAgent: (id, agentId) => removeAgent(id, agentId),
      // Through the chat, so the switch shows where it happened.
      onSetModel: (id, agentId, model) => void sendMessage(id, `/model ${model}`, agentId),
      onSetEffort: (id, agentId, effort) => void sendMessage(id, `/effort ${effort}`, agentId),
      onStopTask: (id, agentId, taskId) => cancelSubagent(id, agentId, taskId),
      onCancelWake: (id, agentId) => cancelWakeup(id, agentId),
      onStopAll: (id) => abort(id),
    }),
    [
      setAddAgentFor,
      interrupt,
      clearContext,
      removeAgent,
      sendMessage,
      cancelSubagent,
      cancelWakeup,
      abort,
    ],
  );

  const onDeleteWorkspace = useCallback(
    (id: string) => {
      deleteWorkspace(id);
      setActiveWsId((cur) => (cur === id ? null : cur));
    },
    [deleteWorkspace, setActiveWsId],
  );
  const onCreateWorkspace = useCallback(
    () => nav.patch({ start: "choose", workerProject: undefined }),
    [nav],
  );
  const closeStart = () =>
    nav.patch({ start: undefined, workerProject: undefined, startHost: undefined }, "close");
  const start = nav.route.start;
  const workerProject = nav.route.workerProject;
  const startupStatus = !server.initialized && (
    <div className="empty-state workspace-loading" role="status">
      <span className="spinner" aria-hidden="true" />
      {connected ? "Loading workspaces…" : "Connecting to center…"}
    </div>
  );
  const startPage = (
    <StartPage
      expressive={expressive}
      disabled={!connected}
      onTask={() =>
        nav.patch(
          { start: "conversation", workerProject: undefined },
          start === "choose" ? "replace" : "push",
        )
      }
      onProject={() => nav.patch({ start: "project" }, start === "choose" ? "replace" : "push")}
    />
  );
  const onCreateWorkspaceIn = useCallback(
    (cwd: string, hostId?: string, taskProjectId?: string) => {
      if (cwd === "") {
        nav.patch({ start: "conversation", workerProject: taskProjectId }, "push");
        return;
      }
      setCreateHost(hostId);
      setCreateInPath(cwd);
      setShowCreate(true);
    },
    [setShowCreate, nav],
  );
  const onReplayDemo = useCallback(() => {
    startReplayDemo(onSelectWorkspace);
  }, [startReplayDemo, onSelectWorkspace]);
  const onPurgeArchived = useCallback(
    (projectId: string | null) => setPurgeScope({ projectId }),
    [],
  );
  const closePurge = useCallback(() => setPurgeScope(null), []);
  const onArchiveProject = useCallback(
    (projectId: string) => archiveProject(projectId, true),
    [archiveProject],
  );
  const onRestoreProject = useCallback(
    (projectId: string) => archiveProject(projectId, false),
    [archiveProject],
  );
  const onArchiveBoardProject = useCallback(
    (archived: boolean) => {
      if (boardProjectId) archiveProject(boardProjectId, archived);
    },
    [boardProjectId, archiveProject],
  );

  // The session on screen is read on every device, also when a turn of it
  // ends; a page in the background or out of focus reads nothing.
  const attended = usePageAttended();
  const hasActive = !!activeWs;
  const fullConversation = hasActive && !memberId && !showingSent && !boardProjectId;
  const activeBusy = activeWs?.agents.some((a) => a.busy) ?? false;
  const needsMark = (activeWs?.unread ?? 0) > 0;
  // What was last marked: the session and whether it ran. Marked again when
  // it has unread messages (a mark lost with a dead socket comes back after
  // the reconnect), when a turn of it starts or ends, and on coming back.
  const marked = useRef("");
  useEffect(() => {
    // mark_seen acknowledges the entire workspace, including any hidden replies.
    if (!activeWsId || !fullConversation || !attended || !connected || portableOffline) {
      marked.current = "";
      return;
    }
    const key = `${activeWsId} ${activeBusy}`;
    if (!needsMark && key === marked.current) return;
    marked.current = key;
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
    portableOffline,
    markSeen,
  ]);

  // A session another device showed is no longer "finished" here either.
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

  const runningSnapshot = useMemo(
    () =>
      Object.fromEntries(workspaces.map((ws) => [ws.id, ws.agents.some((a) => a.busy)] as const)),
    [workspaces],
  );

  useEffect(() => {
    const updates: Record<string, "done" | "failed"> = {};
    for (const ws of workspaces) {
      const isRunning = runningSnapshot[ws.id];
      const wasRunning = prevRunningRef.current[ws.id];
      // Nothing unread: another device was showing it.
      if (wasRunning && !isRunning && ws.id !== activeWsId && (ws.unread ?? 0) > 0) {
        const lastAgent = [...ws.messages].reverse().find((m) => m.kind === "agent");
        updates[ws.id] = lastAgent?.status === "error" ? "failed" : "done";
      }
      prevRunningRef.current[ws.id] = isRunning;
    }
    if (Object.keys(updates).length > 0) {
      setFinishedStatus((prev) => ({ ...prev, ...updates }));
    }
  }, [runningSnapshot, activeWsId, workspaces]);

  // Search runs server-side over the full message history — the client only
  // holds lazily-loaded windows, so local filtering missed almost everything.
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) return;
    const t = setTimeout(() => searchServer(q), 200);
    return () => clearTimeout(t);
  }, [searchQuery, searchServer]);
  // null = query in flight (debounce or awaiting the server echo).
  const searchHits = searchResults.query === searchQuery.trim() ? searchResults.hits : null;

  // A search hit to scroll to once its message is loaded; older pages are
  // fetched until it is (the loaded window must stay contiguous).
  const [pendingJump, setPendingJump] = useState<{
    wsId: string;
    msgId: string;
    pages: number;
  } | null>(null);
  const linkedMessage = nav.route.message;
  useLayoutEffect(() => {
    if (activeWsId && linkedMessage)
      setPendingJump({ wsId: activeWsId, msgId: linkedMessage, pages: 0 });
    else setPendingJump(null);
  }, [activeWsId, linkedMessage]);
  const closeSent = useCallback(
    (id?: string, card?: HTMLElement) => {
      sentRequest.current.version++;
      const view = appRef.current?.querySelector<HTMLElement>(".sent-view");
      if (view?.dataset.leaving) return;
      const chat = messagesContainerRef.current;
      const target = id && card && chat ? sentDestination(chat, id, card, docked) : undefined;
      dismissSent(
        view,
        () => {
          if (target) {
            const anchor = anchorRef.current;
            if (anchor && chat && anchor.wsId === activeWsId) {
              anchor.top = chat.scrollTop;
              anchor.height = chat.scrollHeight;
            }
            stuckToBottomRef.current = false;
            userScrolledUpRef.current = true;
            setPendingJump(null);
          } else if (id && activeWsId) setPendingJump({ wsId: activeWsId, msgId: id, pages: 0 });
          setSent(null);
          if (nav.route.sent) nav.patch({ sent: undefined }, "close");
        },
        target,
      );
    },
    [activeWsId, docked, nav],
  );
  const pullRef = useRef<SentPull | undefined>(undefined);
  const showSent = useCallback(
    (open: boolean, pull?: SentPull) => {
      if (!open) {
        closeSent();
        return;
      }
      if (!activeWsId) return;
      if (!nav.route.sent) {
        pullRef.current = pull;
        nav.patch({ sent: true });
        return;
      }
      const request = ++sentRequest.current.version;
      void loadSentMessages().then(
        ({ SentMessages }) => {
          if (sentRequest.current.version === request)
            setSent({ wsId: activeWsId, pull, View: SentMessages });
        },
        () => {
          if (sentRequest.current.version === request) {
            nav.patch({ sent: undefined }, "close");
            setNotice("Could not load My messages.");
          }
        },
      );
    },
    [activeWsId, closeSent, nav],
  );
  const sentRoute = nav.route.sent;
  useLayoutEffect(() => {
    if (sentRoute && activeWsId && !showingSent) {
      showSent(true, pullRef.current);
      pullRef.current = undefined;
    }
    if (!sentRoute) {
      sentRequest.current.version++;
      if (showingSent) closeSent();
    }
  }, [sentRoute, activeWsId, showingSent, showSent, closeSent]);
  useDrawerSwipe(appRef, expressive, setSidebarOpen, showSent, warmSentMessages, docked);
  const jumpToMessage = useCallback(
    (wsId: string, msgId: string) => {
      revealChat();
      nav.searches.set(nav.getSnapshot().key, searchQuery);
      setSearchQuery("");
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
    [nav, revealChat, searchQuery],
  );

  useEffect(() => {
    if (activeWsId) {
      try {
        localStorage.setItem("activeWsId", activeWsId);
      } catch {}
    }
  }, [activeWsId]);

  useEffect(() => {
    if (!activeWsId && sortedWorkspaces.length > 0) setActiveWsId(sortedWorkspaces[0].id);
    if (activeWsId && server.initialized && !workspaces.find((w) => w.id === activeWsId)) {
      setActiveWsId(sortedWorkspaces[0]?.id ?? null);
    }
  }, [sortedWorkspaces, activeWsId, workspaces, setActiveWsId, server.initialized]);

  useLayoutEffect(() => {
    if (!hasActive) return;
    composingRef.current = false;
    if (!focusComposerRef.current && textareaRef.current?.closest(".input-area:has(.ui-write)")) {
      textareaRef.current.blur();
      setEditing(false);
    }
    setMentionQuery(null);
    setCmdQuery(null);
    const restored = activeWsId ? (inputMapRef.current.get(activeWsId) ?? "") : "";
    const el = textareaRef.current;
    if (el) {
      el.value = restored;
      resizeComposer(el);
      if (focusComposerRef.current) {
        focusComposerRef.current = false;
        el.focus();
        el.selectionStart = el.selectionEnd = restored.length;
      }
    }
    setHasInput(restored.trim().length > 0);
    setMentionTarget(addressedTo(restored));
    userScrolledUpRef.current = false;
    stuckToBottomRef.current = true;
    prevMsgCountRef.current = 0;
    const frame = requestAnimationFrame(() => {
      if (nav.route.message || (activeWsId && nav.positions.has(activeWsId))) return;
      messagesEndRef.current?.scrollIntoView();
    });
    // Some mobile IMEs replace the value without sending a final input event.
    const drafts = inputMapRef.current;
    const flush = () => {
      if (activeWsId && el && el.value !== (drafts.get(activeWsId) ?? ""))
        drafts.set(activeWsId, el.value);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [activeWsId, hasActive, inputMapRef, setHasInput, textareaRef, nav]);

  // A device can reconnect while the browser stays connected to its center.
  const pageId = connected && hasActive ? activeWsId : null;
  const activeLoaded = activeWs?.messagesLoaded ?? true;
  const reconnects = nodeOwned ? (device?.reconnects ?? 0) : 0;
  const loadedRef = useRef({ id: null as string | null, loaded: false, reconnects: 0 });
  useEffect(() => {
    const prev = loadedRef.current;
    loadedRef.current = { id: pageId, loaded: activeLoaded, reconnects };
    if (
      pageId &&
      (pageId !== prev.id || (prev.loaded && !activeLoaded) || reconnects > prev.reconnects)
    ) {
      loadMessages(pageId);
    }
  }, [pageId, activeLoaded, reconnects, loadMessages]);

  // Prepending a page changes scrollHeight; Safari has no overflow-anchor,
  // so remember where we were and restore it once the page is in the DOM.
  const anchorRef = useRef<{ wsId: string; firstId: string; height: number; top: number } | null>(
    null,
  );
  const loadEarlier = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!connected || !el || !activeWs || activeWs.loadingOlder) return;
    if (activeWs.hasMore) {
      const oldest = activeWs.messages[0];
      if (oldest) {
        anchorRef.current = {
          wsId: activeWs.id,
          firstId: oldest.id,
          height: el.scrollHeight,
          top: el.scrollTop,
        };
        loadMessages(activeWs.id, oldest.timestamp);
      }
    }
  }, [activeWs, connected, loadMessages]);

  const prevMsgCountRef = useRef(0);
  const userScrolledUpRef = useRef(false);
  // Whether a growing reply keeps the view pinned to its end. Any upward
  // scroll lets go (a finger dragging back to reread moves a few pixels per
  // frame, far less than "scrolled up"); the very bottom takes hold again.
  const stuckToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const wasStreamingRef = useRef(false);

  useLayoutEffect(() => {
    const chat = messagesContainerRef.current;
    if (docked && chat) return () => trimLanding(chat, true);
  }, [docked, activeWsId, memberId]);
  const fillMemberPage = useRef(false);
  useLayoutEffect(() => {
    anchorRef.current = null;
    fillMemberPage.current = !!memberId;
    prevMsgCountRef.current = 0;
    userScrolledUpRef.current = false;
    stuckToBottomRef.current = true;
    lastScrollTopRef.current = 0;
  }, [activeWsId, memberId]);

  useEffect(() => {
    const el = messagesContainerRef.current;
    if (
      !fillMemberPage.current ||
      !connected ||
      !activeWs?.messagesLoaded ||
      activeWs.loadingOlder ||
      pendingJump ||
      showingSent ||
      !el?.clientHeight
    )
      return;
    // One automatic page per selection. Sparse history can span thousands of unrelated turns.
    fillMemberPage.current = false;
    if (el.scrollHeight <= el.clientHeight + 1) loadEarlier();
  }, [activeWs, memberId, connected, pendingJump, showingSent, loadEarlier]);

  const firstMsgId = conversation?.messages[0]?.id;
  useLayoutEffect(() => {
    const a = anchorRef.current;
    const el = messagesContainerRef.current;
    if (!a || !el || !activeWs || a.wsId !== activeWs.id) return;
    if (firstMsgId === a.firstId) return;
    anchorRef.current = null;
    el.scrollTop = a.top + (el.scrollHeight - a.height);
    if (memberId && prevMsgCountRef.current && el.scrollHeight > el.clientHeight) {
      userScrolledUpRef.current = true;
      stuckToBottomRef.current = false;
    }
  }, [firstMsgId, activeWs, memberId]);

  const onMessagesScrollTrack = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    if (docked && !showingSent) trimLanding(el);
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (activeWsId && !showingSent && el.clientHeight) {
      if (distFromBottom <= 8) nav.positions.delete(activeWsId);
      else nav.positions.set(activeWsId, el.scrollTop);
    }
    const landing = docked && hasLandingSpace(el);
    userScrolledUpRef.current = landing || distFromBottom > 150;
    if (landing) stuckToBottomRef.current = false;
    else if (distFromBottom <= 8) stuckToBottomRef.current = true;
    else if (el.scrollTop < lastScrollTopRef.current || userScrolledUpRef.current) {
      stuckToBottomRef.current = false;
    }
    const readingBack = el.scrollTop < lastScrollTopRef.current;
    lastScrollTopRef.current = el.scrollTop;
    if (el.scrollTop < 80 && !showingSent && (!memberId || readingBack)) loadEarlier();
  }, [loadEarlier, showingSent, memberId, docked, activeWsId, nav]);

  // The composer growing (a long draft, the command list) takes the
  // transcript's room from below: a reader at the end stays there. Keyed on
  // the open workspace's id, not the one asked for: the transcript exists
  // once the workspace does.
  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const available = () => el.clientHeight - (messagesEndRef.current?.offsetHeight ?? 0);
    let height = available();
    const ro = new ResizeObserver(() => {
      // At the end in the old box (content that grew meanwhile, a box the
      // reader opened, says not); a pixel short is settleScroller's nudge.
      const next = available();
      const wasAtEnd =
        Math.abs(el.scrollHeight - el.scrollTop - el.clientHeight + next - height) <= 8;
      const shrank = next < height;
      height = next;
      if (
        shrank &&
        wasAtEnd &&
        !hasLandingSpace(el) &&
        el.scrollHeight - el.scrollTop - el.clientHeight > 1
      ) {
        el.scrollTop = el.scrollHeight;
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeWs?.id]);

  // Follow the conversation while the reader is at the bottom: a new
  // message scrolls into view, a streaming one keeps the end pinned. Only
  // while something streams (or just finished): a reply growing because the
  // reader opened a box must stay where they tapped.
  useLayoutEffect(() => {
    if (showingSent) return;
    if (docked && messagesContainerRef.current) trimLanding(messagesContainerRef.current);
    const msgs = thread?.messages ?? [];
    const prevCount = prevMsgCountRef.current;
    prevMsgCountRef.current = msgs.length;
    const streaming = msgs.some((m) => m.status === "streaming");
    const wasStreaming = wasStreamingRef.current;
    wasStreamingRef.current = streaming;
    const saved = activeWsId ? nav.positions.get(activeWsId) : undefined;
    if (
      prevCount === 0 &&
      msgs.length &&
      saved !== undefined &&
      messagesContainerRef.current &&
      !linkedMessage
    ) {
      messagesContainerRef.current.scrollTop = saved;
      userScrolledUpRef.current = true;
      stuckToBottomRef.current = false;
    } else if (prevCount === 0 && msgs.length > 0 && !userScrolledUpRef.current) {
      messagesEndRef.current?.scrollIntoView();
    } else if (msgs.length > prevCount) {
      if (!userScrolledUpRef.current) {
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
      }
    } else if (stuckToBottomRef.current && (streaming || wasStreaming)) {
      const el = messagesContainerRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }
  }, [thread?.messages, showingSent, docked, nav, activeWsId, linkedMessage]);

  useEffect(() => {
    const jump = pendingJump;
    if (!jump) return;
    if (activeWsId !== jump.wsId) {
      // The reader went elsewhere: coming back later must not resume it.
      setPendingJump(null);
      return;
    }
    if (!activeWs || !activeWs.messagesLoaded) return;
    if (activeWs.messages.some((m) => m.id === jump.msgId)) {
      if (memberId && !thread?.messages.some((m) => m.id === jump.msgId)) {
        selectMember(null);
        return;
      }
      setPendingJump(null);
      setHighlightMsgId(jump.msgId);
      setTimeout(() => {
        document.getElementById(`msg-${jump.msgId}`)?.scrollIntoView({
          behavior:
            expressive && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
              ? "instant"
              : "smooth",
          block: "center",
        });
        setTimeout(() => setHighlightMsgId(null), 2000);
      }, 100);
      return;
    }
    if (activeWs.loadingOlder) return;
    const oldest = activeWs.messages[0];
    if (activeWs.hasMore && oldest && jump.pages < JUMP_MAX_PAGES) {
      // Prepended pages must not pull the view back to the bottom.
      userScrolledUpRef.current = true;
      stuckToBottomRef.current = false;
      loadMessages(activeWs.id, oldest.timestamp, JUMP_PAGE);
      setPendingJump({ ...jump, pages: jump.pages + 1 });
    } else {
      setPendingJump(null);
      setNotice("That message is no longer in the history.");
    }
  }, [pendingJump, activeWsId, activeWs, loadMessages, expressive, memberId, thread, selectMember]);

  const isAnyRunning = activeWs?.agents.some(isAgentActive) ?? false;
  const hasAgents = (activeWs?.agents.length ?? 0) > 0;

  // The agent a Send would go to: first @mention in the draft, else the
  // default agent.
  const [mentionTarget, setMentionTarget] = useState<string | null>(null);
  const targetAgent = useMemo(() => {
    if (!activeWs || activeWs.agents.length === 0) return null;
    if (mentionTarget) {
      const hit = resolveMention(activeWs.agents, mentionTarget);
      if (hit) return hit;
    }
    return member ?? activeWs.agents.find((a) => a.isDefault) ?? activeWs.agents[0];
  }, [activeWs, mentionTarget, member]);
  const [editing, setEditing] = useState(false);
  const sendingLabel = activeWsId ? sending.get(activeWsId) : undefined;
  const emptyComposer = !hasInput && !pendingImages.length && !quotedMsg;
  const floatingLayout = expressive && !docked;
  const floating = floatingLayout && !editing && emptyComposer;
  const focusEditor = () => {
    const box = messagesContainerRef.current;
    if (box) stuckToBottomRef.current = !hasLandingSpace(box) && isAtBottom(box, 8);
    setEditing(true);
  };
  useLayoutEffect(() => {
    // Opening swaps the floating clearance for an in-flow composer before
    // visualViewport sees the first keyboard frame.
    const box = messagesContainerRef.current;
    if (floatingLayout && editing && box && stuckToBottomRef.current)
      box.scrollTop = box.scrollHeight;
  }, [floatingLayout, editing]);
  useEffect(() => {
    if (!floatingLayout || !editing || !emptyComposer) return;
    const collapse = () => {
      textareaRef.current?.blur();
      setEditing(false);
    };
    const onPage = () => {
      if (document.visibilityState === "hidden") collapse();
    };
    const outside = (e: PointerEvent) => {
      if (
        e.target instanceof Element &&
        !e.target.closest(".input-area,.ui-interrupts,button,a,[role=button]")
      )
        collapse();
    };
    window.addEventListener("blur", collapse);
    document.addEventListener("visibilitychange", onPage);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("blur", collapse);
      document.removeEventListener("visibilitychange", onPage);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [floatingLayout, editing, emptyComposer, textareaRef]);
  const targetBusy = !!targetAgent && agentQueues(targetAgent);
  const othersRunning = activeWs?.agents.some((a) => a.busy && a.id !== targetAgent?.id) ?? false;

  const onResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      draggingRef.current = true;
      const startX = e.clientX;
      const startW = sidebarWidth;

      const onMove = (ev: MouseEvent) => {
        if (!draggingRef.current) return;
        const w = Math.min(500, startW + ev.clientX - startX);
        if (docked) setDrawerWidth(Math.max(260, Math.min(w, drawerLimit)));
        else setNormalWidth(Math.max(150, w));
      };

      const onUp = () => {
        draggingRef.current = false;
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      };

      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    },
    [sidebarWidth, docked, drawerLimit],
  );

  const mentionAgents =
    activeWs?.agents.filter((a) => {
      if (mentionQuery === null) return false;
      if (mentionQuery === "") return true;
      return a.name.toLowerCase().startsWith(mentionQuery.toLowerCase());
    }) ?? [];

  const filteredCmds = (missingDevice ? [] : (device?.commands ?? commands)).filter((c) => {
    if (cmdQuery === null) return false;
    if (cmdQuery === "") return true;
    return c.name.toLowerCase().startsWith(cmdQuery.toLowerCase());
  });

  const focusAfterReveal = useRef(false);
  useLayoutEffect(() => {
    if (!showingSent && focusAfterReveal.current) {
      focusAfterReveal.current = false;
      textareaRef.current?.focus();
    }
  }, [showingSent, textareaRef]);

  const setDivText = useCallback(
    (text: string) => {
      revealChat();
      if (nav.route.sent) nav.patch({ sent: undefined }, "close");
      if (activeWsId) inputMapRef.current.set(activeWsId, text);
      const el = textareaRef.current;
      if (el) {
        el.value = text;
        if (showingSent) focusAfterReveal.current = true;
        else el.focus();
        el.selectionStart = el.selectionEnd = text.length;
        resizeComposer(el);
      }
      setHasInput(text.trim().length > 0);
      setMentionTarget(addressedTo(text));
    },
    [
      activeWsId,
      inputMapRef,
      setHasInput,
      setMentionTarget,
      textareaRef,
      showingSent,
      revealChat,
      nav,
    ],
  );

  // Lines picked in the Files panel, quoted into the composer under their
  // path (relative to the session's folder when inside it; in backticks, so
  // an absolute one does not open the message as a slash command), ready for
  // the question. A panel covering the composer (a phone's, a maximised
  // one) steps aside.
  const askAbout = useCallback(
    (q: CodeQuote) => {
      const cwd = activeWsRef.current?.cwd;
      const path = cwd && q.path.startsWith(`${cwd}/`) ? q.path.slice(cwd.length + 1) : q.path;
      const location = q.source ? `${q.source} · ${q.path}`.replace(/[`\r\n]/g, " ") : path;
      const where = `\`${location}:${q.to > q.from ? `${q.from}-${q.to}` : q.from}\``;
      let longest = 0;
      for (const m of q.text.matchAll(/`{3,}/g)) longest = Math.max(longest, m[0].length);
      const fence = "`".repeat(Math.max(3, longest + 1));
      const quote = `${where}\n${fence}${q.lang ?? ""}\n${q.text}\n${fence}\n`;
      const draft = textareaRef.current?.value ?? "";
      setDivText(draft.trim() ? `${draft.trimEnd()}\n\n${quote}` : quote);
      if (q.source && nav.route.drawer) nav.patch({ drawer: undefined }, "close");
      if (window.matchMedia?.(PHONE).matches && nav.route.panel) closePanel();
      else if (nav.route.maximized) nav.patch({ maximized: undefined }, "close");
    },
    [setDivText, textareaRef, closePanel, nav],
  );

  // From the board: open the project's lead with the objective named in the
  // composer, ready for the question.
  const askLead = useCallback(
    (objectiveId: string) => {
      const leadId = projectsRef.current.find((p) => p.id === boardProjectId)?.leadWorkspaceId;
      if (!leadId) return;
      // Added to whatever was being written to the lead, not in its place.
      const onLead = activeWsIdRef.current === leadId;
      const draft = onLead
        ? (textareaRef.current?.value ?? "")
        : (inputMapRef.current.get(leadId) ?? "");
      const text = draft.trim()
        ? `${draft.trimEnd()}\nAbout ${objectiveId}: `
        : `About ${objectiveId}: `;
      closeBoard();
      if (onLead) {
        setDivText(text);
        return;
      }
      inputMapRef.current.set(leadId, text);
      focusComposerRef.current = true;
      openWorkspace(leadId);
    },
    [
      boardProjectId,
      closeBoard,
      setDivText,
      openWorkspace,
      activeWsIdRef,
      inputMapRef,
      textareaRef,
    ],
  );
  const openSessionFromBoard = useCallback(
    (id: string) => {
      openWorkspace(id);
    },
    [openWorkspace],
  );

  const applyCommand = useCallback(
    (cmdName: string) => {
      setDivText(`/${cmdName} `);
      setCmdQuery(null);
      textareaRef.current?.focus();
    },
    [setDivText, textareaRef],
  );

  const applyMention = useCallback(
    (agent: AgentInfo) => {
      const el = textareaRef.current;
      const ws = activeWsRef.current;
      if (!el || !ws) return;
      const before = el.value.slice(0, el.selectionStart);
      const atIdx = before.lastIndexOf("@");
      if (atIdx !== -1) {
        const prefix = before.slice(0, atIdx) + "@" + mentionToken(ws.agents, agent);
        const tail = el.value.slice(el.selectionEnd);
        const space = tail.startsWith(" ") ? "" : " ";
        setDivText(prefix + space + tail);
        const cursor = prefix.length + 1;
        el.setSelectionRange(cursor, cursor);
      }
      setMentionQuery(null);
      textareaRef.current?.focus();
    },
    [setDivText, textareaRef],
  );

  const handleFileSelect = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files || []);
      addImages(files.filter(imageCandidate));
      e.target.value = "";
    },
    [addImages],
  );

  const removePendingImage = useCallback(
    (index: number) => {
      updateExtras((prev) => ({ ...prev, images: prev.images.filter((_, i) => i !== index) }));
    },
    [updateExtras],
  );

  // Set while a send is in flight (uploading, or waiting on a liveness probe)
  // so a second tap cannot send the same draft twice.
  const handleSend = useCallback(async () => {
    let raw = textareaRef.current?.value ?? "";
    const text = raw.trim();
    const ws = activeWsRef.current;
    if (
      (!text && pendingImages.length === 0) ||
      !ws ||
      sendingRef.current.has(ws.id) ||
      restoringImages
    )
      return;
    if (ws.task && pendingImages.length) {
      setNotice("Remove attachments before sending in a conversation without file access.");
      return;
    }
    const recipient = member && !addressedTo(text) ? mentionToken(ws.agents, member) : null;
    const content = recipient ? ("@" + recipient + " " + text).trim() : text;
    if (recipient && (server.managedCenter || ws.portable) && textareaRef.current) {
      inputMapRef.current.set(ws.id, content, raw);
      raw = content;
      textareaRef.current.value = content;
      setMentionTarget(recipient);
    }
    if (inputMapRef.current.get(ws.id) !== raw) inputMapRef.current.set(ws.id, raw);
    const draft = inputMapRef.current.snapshot(ws.id);
    markSending(ws.id, pendingImages.length ? "Uploading..." : "Sending...");
    let sent = false;
    try {
      sent = await sendMessage(
        ws.id,
        content,
        undefined,
        pendingImages.length
          ? {
              files: pendingImages.map(({ file }) => file),
              upload: async () => {
                try {
                  const uploaded = await Promise.all(
                    pendingImages.map(({ file }) => uploadImage(file)),
                  );
                  markSending(ws.id, "Sending...");
                  return uploaded;
                } catch (e) {
                  console.error("Image upload failed:", e);
                  alert(`Image upload failed: ${e instanceof Error ? e.message : String(e)}`);
                  return null;
                }
              },
            }
          : undefined,
        quotedMsg
          ? { messageId: quotedMsg.id, agentId: quotedMsg.agentId, content: quotedMsg.content }
          : undefined,
      );
    } finally {
      markSending(ws.id);
    }
    // Not sent: the draft, images and quote stay for another try.
    if (!sent) return;
    const el = textareaRef.current;
    const active = activeWsIdRef.current === ws.id;
    if (active && el && el.value !== raw && inputMapRef.current.snapshot(ws.id) === draft)
      inputMapRef.current.set(ws.id, el.value);
    if (!confirmSend({ images: pendingImages, quote: quotedMsg }, draft) || !active) return;
    if (expressive && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      textareaRef.current
        ?.closest(".input-row")
        ?.animate?.(
          [
            { transform: "scale(1)" },
            { transform: "scale(.97,1.04)" },
            { transform: "translateY(-5px) scale(1.01,.96)" },
            { transform: "none" },
          ],
          { duration: 410, easing: "cubic-bezier(.2,.8,.24,1)" },
        );
    }
    setMentionQuery(null);
    setCmdQuery(null);
    if (el) {
      el.value = "";
      el.style.height = "36px";
    }
    if (expressive) setMentionTarget(null);
    if (floatingLayout) {
      setEditing(false);
      el?.blur();
    }
    setHasInput(false);
  }, [
    sendMessage,
    server.managedCenter,
    expressive,
    floatingLayout,
    member,
    pendingImages,
    restoringImages,
    quotedMsg,
    activeWsIdRef,
    inputMapRef,
    sendingRef,
    setHasInput,
    markSending,
    textareaRef,
    confirmSend,
  ]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (isImeKeyEvent(e, composingRef.current, compositionEndTsRef.current)) return;
    if (cmdQuery !== null && filteredCmds.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setCmdIdx((i) => (i + 1) % filteredCmds.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setCmdIdx((i) => (i - 1 + filteredCmds.length) % filteredCmds.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        applyCommand(filteredCmds[cmdIdx].name);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setCmdQuery(null);
        return;
      }
    }
    if (mentionQuery !== null && mentionAgents.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionIdx((i) => (i + 1) % mentionAgents.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionIdx((i) => (i - 1 + mentionAgents.length) % mentionAgents.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        if (mentionAgents[mentionIdx]) applyMention(mentionAgents[mentionIdx]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMentionQuery(null);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleTextareaChange = (el: HTMLTextAreaElement) => {
    const val = el.value;
    const has = val.trim().length > 0;
    if (has !== hasInput) setHasInput(has);
    if (activeWsId) inputMapRef.current.set(activeWsId, val);
    setMentionTarget(addressedTo(val));

    resizeComposer(el);

    const before = val.slice(0, el.selectionStart);

    const atMatch = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (atMatch) {
      setMentionQuery(atMatch[1]);
      setMentionIdx(0);
    } else {
      setMentionQuery(null);
    }

    const cmdMatch = val.match(/^\/([\w-]*)$/);
    if (cmdMatch) {
      setCmdQuery(cmdMatch[1]);
      setCmdIdx(0);
    } else {
      setCmdQuery(null);
    }
  };

  const avatars = thread && (
    <span className="agents-chip-avatars">
      {thread.agents.slice(0, 3).map((a) => (
        <AgentAvatar
          expressive={expressive}
          key={a.id}
          agent={a}
          size={expressive ? 18 : 20}
          workspace={activeWs}
        />
      ))}
    </span>
  );
  const stopActions =
    activeWs && (othersRunning || targetBusy) ? (
      <>
        {othersRunning && (
          <button
            className="btn-abort btn-abort-others"
            aria-label={expressive ? "Stop all" : undefined}
            title="Stop what every agent is doing now; background tasks keep going"
            onClick={() => interrupt(activeWs.id)}
          >
            <span className="btn-text">Stop all</span>
            <span className="btn-icon" aria-hidden="true">
              {expressive ? <ThemeIcon name="stop_all" /> : "⏹"}
            </span>
          </button>
        )}
        {targetBusy && (
          <button
            className="btn-abort"
            aria-label={expressive ? `Stop ${targetAgent.name}` : undefined}
            title={`Stop ${targetAgent.name}'s turn; background tasks keep going`}
            onClick={() => interrupt(activeWs.id, targetAgent.id)}
          >
            {expressive ? <ThemeIcon name="stop" /> : "◼"}
          </button>
        )}
      </>
    ) : null;
  const headerRail = (
    <Rail
      className="header-rail"
      items={railItems}
      renderIcon={expressive ? themePanelIcon : undefined}
    />
  );
  const sessionLabel = thread ? chipLabel(thread, connected) : "";
  const stateLabel = thread && expressive ? sessionStatus(thread, connected) : "";
  const compactLabel = member
    ? ["@" + member.name, stateLabel].filter(Boolean).join(" · ")
    : stateLabel;
  const connectionLabel = connected ? "online" : "offline";
  const sessionButton = activeWs && thread && (
    <button
      ref={agentsChipRef}
      aria-label={expressive ? "Session agents & background tasks" : undefined}
      aria-describedby={expressive ? "ui-session-state" : undefined}
      className={expressive ? "agents-chip ui-presence" : "agents-chip"}
      data-connected={expressive ? connected : undefined}
      aria-expanded={!!agentPopover}
      aria-pressed={!!agentPopover}
      title="Session agents & background tasks"
      onClick={toggleAgentsPopover}
    >
      {expressive && !activeWs.agents.length ? <ThemeIcon name="group" /> : avatars}
      {expressive ? (
        <>
          <span hidden id="ui-session-state">
            {member && "@" + member.name + " · "}
            {sessionLabel.includes(connectionLabel)
              ? sessionLabel
              : connectionLabel + " · " + sessionLabel}
            {activeWorkCount > 0 && ` · ${activeWorkCount} background item(s)`}
          </span>
          {thread.agents.length > 3 && (
            <span className="agents-more">+{thread.agents.length - 3}</span>
          )}
          {!compactLabel && headerTitle(activeWs) !== activeWs.name && (
            <span className="ui-project">{activeWs.project}</span>
          )}
          {compactLabel && (
            <span className="agents-chip-label" title={compactLabel}>
              {compactLabel}
            </span>
          )}
        </>
      ) : (
        <>
          <span className={`agent-status-dot agent-status-${chipDot(activeWs, connected)}`} />
          <span className="agents-chip-label">{sessionLabel}</span>
        </>
      )}
      {activeWorkCount > 0 && (
        <span className="agents-chip-count" title={`${activeWorkCount} background item(s)`}>
          {activeWorkCount}
        </span>
      )}
    </button>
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
  return (
    <SessionLinkContext.Provider value={sessionLinks}>
      <div className="app" ref={appRef}>
        {notice && (
          <div className="info-toast" onClick={() => setNotice(null)} title="Dismiss">
            {notice}
          </div>
        )}
        {lastError && (
          <div className="error-toast" onClick={clearError} title="Dismiss">
            ⚠ {lastError}
          </div>
        )}
        {expressive && !docked && <div className="ui-drawer-scrim" aria-hidden="true" />}
        {!docked && (sidebarOpen || sidebarShield) && (
          <div
            className={`sidebar-overlay${sidebarOpen ? "" : " closing"}`}
            onClick={() => setSidebarOpen(false)}
          />
        )}
        <div
          className={`sidebar${sidebarOpen ? " sidebar-open" : ""}`}
          hidden={docked && collapsed}
          inert={expressive && (docked ? collapsed : !sidebarOpen)}
          style={{ width: sidebarWidth }}
        >
          <Sidebar
            fixedUsage={docked}
            onAppearance={expressive ? openLook : undefined}
            onCloseDrawer={expressive ? closeDrawer : undefined}
            workspaces={workspaces}
            projects={projects}
            activeWsId={activeWsId}
            connected={connected}
            groupOverrides={groupOverrides}
            finishedStatus={finishedStatus}
            searchQuery={searchQuery}
            searchHits={searchHits}
            hosts={hosts}
            systemStatus={sidebarStatus}
            accounts={missingDevice ? [] : (device?.accounts ?? accounts)}
            defaultAccount={
              device?.type === "remote" ? (device.defaultAccount ?? null) : defaultAccount
            }
            onSelect={onSelectWorkspace}
            onDelete={onDeleteWorkspace}
            onDeleteProject={askDeleteProject}
            onToggleGroup={toggleGroup}
            onSearchChange={setSearchQuery}
            onJump={jumpToMessage}
            onCreate={onCreateWorkspace}
            onCreateIn={onCreateWorkspaceIn}
            onReplayDemo={onReplayDemo}
            onPurgeArchived={onPurgeArchived}
            onArchiveProject={onArchiveProject}
            onRenameProject={renameProject}
            onSetReporting={setReporting}
            onArchiveWorkspace={archiveWorkspace}
            onRestoreWorkspace={unarchiveWorkspace}
            onRestoreProject={onRestoreProject}
            onDebugSnapshot={takeSnapshot}
            onSettings={openSettings}
            onDevices={() => setDevices(true)}
            onSetDefaultAccount={selectAccount}
          />
        </div>

        {(!docked || !collapsed) && <div className="resize-handle" onMouseDown={onResizeStart} />}

        <div className="main-panel">
          {activeWs ? (
            <>
              <div className="panel-header" ref={headerRef} inert={showingSent}>
                <div className="panel-header-top">
                  {(!docked || collapsed) && (
                    <button
                      className="mobile-menu-btn"
                      aria-label="Open workspaces"
                      onClick={openDrawer}
                    >
                      {expressive ? <ThemeIcon name="menu" /> : "☰"}
                    </button>
                  )}
                  {expressive ? (
                    <span key={activeWs.id} className="panel-title" title={headerTitle(activeWs)}>
                      {activeWs.name}
                      {compactLabel && headerTitle(activeWs) !== activeWs.name && (
                        <span className="ui-project"> · {activeWs.project}</span>
                      )}
                    </span>
                  ) : (
                    <span className="panel-title" title={headerTitle(activeWs)}>
                      {headerTitle(activeWs)}
                    </span>
                  )}
                  {expressive ? !docked && headerRail : sessionButton}
                </div>
                <div
                  className="workspace-info-bar"
                  data-short-branch={
                    expressive && activeWs.git?.branch && activeWs.git.branch.length <= 10
                      ? ""
                      : undefined
                  }
                >
                  {!isTaskWs && (
                    <span className="ws-info-item" title={activeWs.cwd}>
                      <span className="ws-info-icon">&#128193;</span>
                      <span className="ws-info-path">
                        <bdi>{activeWs.cwd}</bdi>
                      </span>
                    </span>
                  )}
                  {expressive && sessionButton}
                  {isTaskWs && (
                    <button
                      className="conversation-device"
                      aria-label={`Devices · ${deviceName}`}
                      aria-haspopup="dialog"
                      title={`Devices · ${deviceName}`}
                      data-offline={!connected || !device?.connected}
                      onClick={() => setDevices(true)}
                    >
                      {expressive ? <ThemeIcon name="devices" /> : <span className="device-dot" />}
                      <span className="clip">{deviceName}</span>
                      {(!connected || !device?.connected) && <span>offline</span>}
                    </button>
                  )}
                  {!isTaskWs && <GitBar git={activeWs.git ?? null} pr={activeWs.pr ?? null} />}
                  <span className="ws-info-spacer" />
                  {!expressive && headerRail}
                  <ReportSwitch
                    link={activeWs.projectLink}
                    onSet={(reports) => setReporting(activeWs.id, reports)}
                  />
                  {activeWs.task && !activeWs.projectLink && activeWs.archivedAt == null && (
                    <button
                      className="btn-ghost ws-upgrade-btn"
                      title="Turn this conversation into a project"
                      disabled={!connected || isAnyRunning || !device?.connected}
                      onClick={() => setUpgradeTask(activeWs.id)}
                    >
                      Upgrade<span className="upgrade-detail"> to project</span>
                    </button>
                  )}
                  {/* A lead goes with its project. */}
                  {activeWs.archivedAt == null && conversation?.role !== "leader" ? (
                    <button
                      className="btn-ghost ws-archive-btn"
                      title="Archive: unload history from memory and stop idle sessions"
                      disabled={isAnyRunning}
                      onClick={() => archiveWorkspace(activeWs.id)}
                    >
                      Archive
                    </button>
                  ) : null}
                </div>
                {connected &&
                  !missingDevice &&
                  device?.connected !== false &&
                  !isTaskWs &&
                  activeWs.archivedAt == null && (
                    <FolderActivity
                      workspaces={workspaces}
                      hostId={activeWs.hostId}
                      cwd={activeWs.cwd}
                      currentId={activeWs.id}
                    />
                  )}
                {taskSearch?.workspaceId === activeWs.id && (
                  <TaskSearchPanel
                    key={taskSearch.requestId}
                    search={taskSearch}
                    hosts={hosts}
                    agent={activeWs.agents.find((a) => a.id === taskSearch.agentId)?.name}
                    connected={connected}
                    onExtract={server.extractImages}
                    onQuote={activeWs.archivedAt == null ? askAbout : undefined}
                    onClose={cancelTaskSearch}
                    onRetry={(targets) =>
                      grantTaskSearch(activeWs.id, taskSearch.agentId, targets, true)
                    }
                  />
                )}
                {activeWs.archivedAt != null && (
                  <div className="archived-banner">
                    <span>
                      Archived {formatRelative(activeWs.archivedAt)}
                      {archiveAfterDays > 0 ? ` · idle for over ${archiveAfterDays} days` : ""}.
                      Sending a message restores it.
                    </span>
                    <button className="btn-inline" onClick={() => unarchiveWorkspace(activeWs.id)}>
                      Restore
                    </button>
                  </div>
                )}
              </div>

              <div className="ui-stretch">
                <div
                  className="messages"
                  ref={messagesContainerRef}
                  onScroll={onMessagesScrollTrack}
                  inert={showingSent}
                >
                  <FileOpenContext.Provider value={fileOpener(activeWs.id)}>
                    {(() => {
                      const msgs = thread?.messages ?? [];
                      const total = msgs.length;
                      if (!activeWs.messagesLoaded) {
                        return (
                          <HistoryHint hasMore={false} loading={false} loaded={false} count={0} />
                        );
                      }
                      if (total === 0 && !member) {
                        return (
                          <div className="empty-state">
                            {activeWs.agents.length === 0
                              ? "Add an agent to get started."
                              : "Send a message to start working."}
                          </div>
                        );
                      }
                      return (
                        <>
                          {member && activeWs.hasMore && !activeWs.loadingOlder ? (
                            <div className="history-hint">
                              <button
                                className="btn-inline"
                                disabled={!connected}
                                onClick={loadEarlier}
                              >
                                Load earlier messages for @{member.name}
                              </button>
                            </div>
                          ) : (
                            <HistoryHint
                              hasMore={!!activeWs.hasMore}
                              loading={!!activeWs.loadingOlder}
                              loaded
                              count={total}
                            />
                          )}
                          {member && total === 0 && !activeWs.loadingOlder && (
                            <div className="empty-state">
                              No messages for @{member.name} in loaded history.
                            </div>
                          )}
                          {msgs.map((msg, i) => {
                            const prev = i > 0 ? msgs[i - 1] : null;
                            const compact =
                              !!prev &&
                              msg.kind === "agent" &&
                              prev.kind === "agent" &&
                              !!msg.turnId &&
                              msg.turnId === prev.turnId;
                            const item = (
                              <MessageItem
                                expressive={expressive}
                                msg={msg}
                                agents={
                                  msg.status === "streaming" ? activeWs.agents : settledAgents
                                }
                                compact={compact}
                                highlight={msg.id === highlightMsgId}
                                onQuote={handleQuote}
                                onLoadSubagentEvents={onLoadSubagentEvents}
                                onCancelSubagent={onCancelSubagent}
                                onCancelQueued={onCancelQueued}
                                onLoadDetails={onLoadDetails}
                                onOpenWorkspace={openWorkspace}
                                onOpenAgent={openAgentFromChat}
                              />
                            );
                            const from = msg.from?.workspaceId;
                            return (
                              <MessageBoundary key={msg.id} messageId={msg.id}>
                                {from && from !== activeWs.id && workspaceIds.has(from) ? (
                                  <FileOpenContext.Provider value={fileOpener(from)}>
                                    {item}
                                  </FileOpenContext.Provider>
                                ) : (
                                  item
                                )}
                              </MessageBoundary>
                            );
                          })}
                        </>
                      );
                    })()}
                  </FileOpenContext.Provider>
                  <div ref={messagesEndRef} className={floating ? "ui-clearance" : undefined} />
                </div>
              </div>

              {!showingSent && (
                <button
                  className="sent-entry"
                  onFocus={warmSentMessages}
                  onClick={() => showSent(true)}
                >
                  My messages
                </button>
              )}
              {showingSent && (
                <sent.View
                  key={activeWs.id}
                  workspace={activeWs}
                  messages={thread?.messages}
                  memberName={member?.name}
                  transcript={messagesContainerRef}
                  connected={connected}
                  onEarlier={loadEarlier}
                  pull={sent.pull}
                  onClose={() => closeSent()}
                  onJump={closeSent}
                  stopActions={stopActions}
                />
              )}
              <div className={floating ? "input-area ui-idle" : "input-area"} inert={showingSent}>
                {quotedMsg &&
                  (() => {
                    const qa = activeWs.agents.find((a) => a.id === quotedMsg.agentId);
                    return (
                      <div className="quote-bar">
                        <div className="quote-bar-content">
                          <span className="quote-bar-agent">
                            {qa ? (
                              <AgentAvatar
                                expressive={expressive}
                                agent={qa}
                                size={16}
                                workspace={activeWs}
                              />
                            ) : quotedMsg.from ? (
                              "◆"
                            ) : (
                              "👤"
                            )}{" "}
                            {qa?.name ?? (quotedMsg.from ? originLabel(quotedMsg.from) : "User")}
                          </span>
                          <span className="quote-bar-preview">
                            {quotedMsg.content.slice(0, 100)}
                            {quotedMsg.content.length > 100 ? "..." : ""}
                          </span>
                        </div>
                        <button
                          className="quote-bar-close"
                          onClick={() => updateExtras((prev) => ({ ...prev, quote: null }))}
                        >
                          ✕
                        </button>
                      </div>
                    );
                  })()}
                {cmdQuery !== null && filteredCmds.length > 0 && (
                  <div className="command-popup">
                    {filteredCmds.map((cmd, i) => (
                      <div
                        key={cmd.name}
                        className={`command-item ${i === cmdIdx ? "active" : ""}`}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          applyCommand(cmd.name);
                        }}
                      >
                        <span className="command-name">/{cmd.name}</span>
                        {cmd.argumentHint && (
                          <span className="command-hint">{cmd.argumentHint}</span>
                        )}
                        <span className="command-desc">{cmd.description}</span>
                      </div>
                    ))}
                  </div>
                )}
                {mentionQuery !== null && mentionAgents.length > 0 && (
                  <div className="mention-popup">
                    {mentionAgents.map((a, i) => (
                      <div
                        key={a.id}
                        className={`mention-item ${i === mentionIdx ? "active" : ""}`}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          applyMention(a);
                        }}
                      >
                        <AgentAvatar
                          expressive={expressive}
                          agent={a}
                          size={20}
                          workspace={activeWs}
                        />
                        <span className="mention-name">{a.name}</span>
                        <span
                          className={`mention-model mb-${backendOfModel(a.model, models)}`}
                          title={a.model}
                        >
                          {shortModel(a.model)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                {pendingImages.length > 0 && (
                  <div className="image-preview-strip">
                    {pendingImages.map((img, i) => (
                      <div key={i} className="image-preview-item">
                        <img src={img.preview} alt={img.file.name} />
                        <button
                          className="image-preview-remove"
                          onClick={() => removePendingImage(i)}
                        >
                          &times;
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {expressive && !floating && stopActions && (
                  <div
                    className="ui-interrupts"
                    onPointerDown={(e) => {
                      if (e.button === 0) e.preventDefault();
                    }}
                  >
                    {stopActions}
                  </div>
                )}
                <Surface className="input-row">
                  {floatingLayout && (
                    <FloatingButton
                      icon="edit"
                      className="ui-write"
                      aria-label="Write message"
                      aria-expanded={!floating}
                      aria-hidden={!floating}
                      disabled={!hasAgents || !floating}
                      onClick={() => textareaRef.current?.focus({ preventScroll: true })}
                    />
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    hidden
                    onChange={handleFileSelect}
                  />
                  {!isTaskWs && (
                    <button
                      className="btn-attach"
                      onPointerDown={
                        expressive
                          ? (e) => {
                              if (e.button === 0 && document.activeElement === textareaRef.current)
                                e.preventDefault();
                            }
                          : undefined
                      }
                      onClick={() => fileInputRef.current?.click()}
                      disabled={!hasAgents || floating}
                      aria-hidden={floating || undefined}
                      title="Attach image"
                    >
                      {expressive ? <ThemeIcon name="attach" /> : "+"}
                    </button>
                  )}
                  {member && !mentionTarget && !floating && (
                    <span className="ui-auto-mention" title={"@" + member.name}>
                      @{member.name}
                    </span>
                  )}
                  <textarea
                    ref={textareaRef}
                    onFocus={expressive ? focusEditor : undefined}
                    onBlur={expressive ? () => setEditing(false) : undefined}
                    tabIndex={floating ? -1 : undefined}
                    aria-hidden={floating || undefined}
                    className="chat-input"
                    name="chat-message"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    onChange={(e) => handleTextareaChange(e.currentTarget)}
                    onKeyDown={handleKeyDown}
                    onCompositionStart={() => {
                      composingRef.current = true;
                    }}
                    onCompositionEnd={(e) => {
                      composingRef.current = false;
                      compositionEndTsRef.current = e.timeStamp;
                      handleTextareaChange(e.currentTarget);
                    }}
                    onDragOver={isTaskWs ? (e) => e.preventDefault() : undefined}
                    onDrop={isTaskWs ? (e) => e.preventDefault() : undefined}
                    onPaste={(e) => {
                      if (isTaskWs) return;
                      const imgs = extractImageFiles(e.clipboardData);
                      if (imgs.length === 0) return;
                      e.preventDefault();
                      addImages(imgs);
                    }}
                    disabled={!hasAgents}
                    placeholder={
                      member && !mentionTarget
                        ? "Message"
                        : expressive && targetAgent
                          ? `${targetBusy || othersRunning ? "To" : "Message"} ${targetAgent.name}`
                          : window.matchMedia?.(PHONE).matches
                            ? activeWs.agents.length > 1
                              ? "Message, or @ an agent"
                              : "Message, or / for commands"
                            : activeWs.agents.length > 1
                              ? "Type / for commands, @ to mention an agent..."
                              : "Type / for commands, or send a message..."
                    }
                    rows={1}
                  />
                  {(!expressive || floating) && stopActions}
                  <button
                    className="btn-primary-slot"
                    onPointerDown={
                      docked
                        ? (e) => {
                            if (e.button === 0 && document.activeElement === textareaRef.current)
                              e.preventDefault();
                          }
                        : undefined
                    }
                    aria-hidden={floating || undefined}
                    onClick={() => {
                      void handleSend();
                    }}
                    aria-busy={!!sendingLabel}
                    disabled={
                      (!hasInput && pendingImages.length === 0) ||
                      !hasAgents ||
                      !!sendingLabel ||
                      restoringImages
                    }
                    title={
                      targetBusy
                        ? `${targetAgent.name} is busy — message will run next`
                        : targetAgent && activeWs.agents.length > 1
                          ? `Send to ${targetAgent.name}`
                          : "Send"
                    }
                  >
                    <span className="btn-text">
                      {sendingLabel ?? (targetBusy ? "Queue" : "Send")}
                    </span>
                    <span className="btn-icon" aria-hidden="true">
                      {sendingLabel ? (
                        "…"
                      ) : expressive ? (
                        <ThemeIcon name={targetBusy ? "queue" : "send"} />
                      ) : targetBusy ? (
                        "⇥"
                      ) : (
                        "↑"
                      )}
                    </span>
                  </button>
                </Surface>
              </div>
            </>
          ) : (
            <>
              <div
                className={
                  docked && collapsed ? "empty-header ui-reopen" : "empty-header mobile-only"
                }
              >
                <button
                  className="mobile-menu-btn"
                  aria-label="Open workspaces"
                  onClick={openDrawer}
                >
                  {expressive ? <ThemeIcon name="menu" /> : "☰"}
                </button>
                <span>Agent Team</span>
              </div>
              {start === "choose" ? null : startupStatus || startPage}
            </>
          )}
        </div>

        {!isTaskWs &&
          files &&
          !workspaces.find((w) => w.id === files.wsId)?.task &&
          openPanel === "files" && (
            <SidePanel
              title="Files"
              subtitle={activeProject?.name ?? activeWs?.name}
              kind="wide"
              pinned={panelPinned}
              maximized={panelMax}
              inset={sidebarWidth}
              width={filesWidth}
              onPin={togglePin}
              onMaximize={toggleMax}
              onClose={closePanel}
              onWidth={setFilesWidth}
              flush
            >
              <FilesPanel
                key={`${files.wsId}:${files.seq}`}
                wsId={files.wsId}
                hostId={fileHost}
                target={files.ref}
                roots={roots}
                onAsk={askAbout}
                onOpen={keepFile}
              />
            </SidePanel>
          )}
        {!isTaskWs && activeWs && openPanel === "changes" && (
          <SidePanel
            title="Changes"
            subtitle={activeWs.name}
            kind="wide"
            pinned={panelPinned}
            maximized={panelMax}
            inset={sidebarWidth}
            width={filesWidth}
            onPin={togglePin}
            onMaximize={toggleMax}
            onClose={closePanel}
            onWidth={setFilesWidth}
            flush
          >
            <FilesPanel
              key={activeWs.id}
              wsId={activeWs.id}
              hostId={activeWs.hostId}
              target={{ path: activeWs.cwd }}
              roots={roots}
              onAsk={askAbout}
              changesOnly
              openFile={(path) => showFile(activeWs.id, { path }, fileScope)}
            />
          </SidePanel>
        )}
        {activeWs && (
          <Rail
            className="side-rail"
            items={railItems}
            renderIcon={docked ? themePanelIcon : undefined}
          />
        )}

        {nav.route.devices && (
          <DeviceBrowser
            key={activeWsId}
            hosts={hosts}
            connected={connected}
            onQuote={activeWs && activeWs.archivedAt == null ? askAbout : undefined}
            onClose={() => setDevices(false)}
            actions={{
              current: activeWs?.hostId,
              chats: sortedWorkspaces.filter((w) => w.id !== activeWsId && w.archivedAt == null),
              worker:
                activeProject && !activeWs?.archivedAt
                  ? { project: activeProject.name, devices: workerTargets.devices }
                  : undefined,
              open: openWorkspace,
              start: (startHost, worker) =>
                nav.patch(
                  {
                    start: "conversation",
                    startHost,
                    workerProject: worker ? activeProject?.id : undefined,
                    devices: undefined,
                  },
                  "replace",
                ),
              search:
                searchable && !taskSearch
                  ? () => {
                      nav.patch({ devices: undefined, drawer: undefined }, "close");
                      setSearchFor(activeWs.id);
                    }
                  : undefined,
            }}
          />
        )}
        {start === "choose" && (
          <StartDialog expressive={expressive} onClose={closeStart}>
            {startupStatus || startPage}
          </StartDialog>
        )}
        {server.initialized && start === "conversation" && (
          <TaskDialog
            key={JSON.stringify([workerProject, nav.route.startHost])}
            worker={!!workerProject}
            hosts={workerProject ? workerTargets.devices : hosts}
            preferredHostId={nav.route.startHost ?? workerTargets.preferred}
            connected={connected}
            models={models}
            onClose={closeStart}
            onCreate={
              hosts.some((h) => h.taskChat)
                ? (name, hostId, model, effort) =>
                    createTask(name, hostId, model, workerProject, effort)
                : undefined
            }
          />
        )}
        {activeWs?.task && searchFor === activeWs.id && connected && (
          <TaskSearchDialog
            agents={activeWs.agents}
            hosts={hosts}
            onGrant={(agentId, targets) => {
              grantTaskSearch(activeWs.id, agentId, targets);
              setSearchFor(undefined);
            }}
            onClose={() => setSearchFor(undefined)}
          />
        )}
        {activeWs?.task && upgradeTask === activeWs.id && !activeWs.projectLink && (
          <UpgradeTaskDialog
            currentName={activeWs.name}
            onUpgrade={(name) => {
              promoteTask(activeWs.id, name);
              setUpgradeTask(undefined);
            }}
            onClose={() => setUpgradeTask(undefined)}
          />
        )}
        {server.initialized && start === "project" && (
          <CreateWorkspaceDialog
            workspaces={workspaces}
            projectOnly
            hosts={connected ? hosts : hosts.map((h) => ({ ...h, connected: false }))}
            onClose={closeStart}
            onCreate={server.createProject}
            onListDirs={listDirs}
            dirSuggestions={dirSuggestions}
          />
        )}
        {showCreate && (
          <CreateWorkspaceDialog
            workspaces={workspaces}
            hosts={connected ? hosts : hosts.map((h) => ({ ...h, connected: false }))}
            onClose={() => setShowCreate(false)}
            onCreate={createWorkspace}
            onListDirs={listDirs}
            dirSuggestions={dirSuggestions}
            initialPath={createInPath}
            initialHost={createHost}
            projectFolders={projectFolders}
          />
        )}

        {purgeScope && (
          <ConfirmDialog
            title="Delete archived sessions"
            body={purgeBody(workspaces, projects, purgeScope.projectId)}
            confirmLabel="Delete all"
            danger
            onConfirm={() => purgeArchived(purgeScope.projectId)}
            onClose={closePurge}
          />
        )}

        {expressive && showLook && <LookSheet close={() => setShowLook(false)} />}
        {activeWs && agentPopover && (
          <AgentPopover
            expressive={expressive}
            session={activeWs}
            connected={connected}
            models={isTaskWs ? conversationModels : models}
            actions={agentActions}
            anchor={agentPopover.anchor}
            align={agentPopover.align}
            onSelectAgent={(agent) => nav.patch({ agents: agent ?? "" }, "replace")}
            initialAgentId={agentPopover.agentId ?? memberId}
            onFilterAgent={expressive ? selectMember : undefined}
            onMessageAgent={
              expressive
                ? (agent) => {
                    const current = textareaRef.current?.value ?? "";
                    const prev = current.match(/^@(\S+)(?:\s|$)/);
                    const body =
                      prev && resolveMention(activeWs.agents, prev[1])
                        ? current.slice(prev[0].length)
                        : current;
                    setMentionQuery(null);
                    setCmdQuery(null);
                    setDivText("@" + mentionToken(activeWs.agents, agent) + " " + body);
                  }
                : undefined
            }
            onClose={closeAgentPopover}
          />
        )}

        {boardProject && (
          <BoardPage
            key={boardProject.id}
            allowEditor={
              !boardProject.taskProject &&
              (!server.managedCenter ||
                hosts.some((h) => h.id === boardProject.hostId && h.connected))
            }
            project={boardProject}
            issues={issues[boardProject.id] ?? NO_ISSUES}
            sessions={boardSessions}
            initialObjectiveId={
              activeWs && activeWs.projectLink?.projectId === boardProject.id
                ? primaryObjectiveId(activeWs.id, boardProject.objectives)
                : null
            }
            onClose={closeBoard}
            onOpenSession={openSessionFromBoard}
            onAskLead={
              boardProject.leadWorkspaceId &&
              workspaces.some((w) => w.id === boardProject.leadWorkspaceId)
                ? askLead
                : null
            }
            onRename={onRenameProject}
            onArchive={onArchiveBoardProject}
            onDelete={onDeleteBoardProject}
          />
        )}

        {deletingProjectId &&
          (() => {
            const project = projects.find((p) => p.id === deletingProjectId);
            if (!project) return null;
            const sessions = workspaces.filter(
              (w) => w.projectLink?.projectId === project.id && w.projectLink.role === "worker",
            ).length;
            const kept =
              sessions === 0
                ? ""
                : sessions === 1
                  ? " The session it started stays as a plain workspace."
                  : ` The ${sessions} sessions it started stay as plain workspaces.`;
            return (
              <ConfirmDialog
                title={`Delete project ${project.name}`}
                body={
                  project.taskProject
                    ? "Deletes the project board and notes. The leader and workers stay as separate conversations."
                    : `Deletes its lead session, objectives and notes.${kept}`
                }
                confirmLabel="Delete project"
                danger
                onConfirm={() => deleteProject(project.id)}
                onClose={closeDeleteProject}
              />
            );
          })()}

        {addAgentFor && addAgentFor === activeWs?.id && (
          <AddAgentDialog
            expressive={expressive}
            presets={presets}
            models={isTaskWs ? conversationModels : models}
            accounts={agentDevice?.accounts ?? (agentHost === "local" ? accounts : [])}
            onClose={() => setAddAgentFor(null)}
            onAdd={(name, model, avatar, color, account, effort) =>
              addAgent(addAgentFor, name, model, avatar, color, account, effort)
            }
          />
        )}
      </div>
    </SessionLinkContext.Provider>
  );
}

// Project leads survive a purge (server: purge_archived).
// "name — folder", unless the name already starts with the folder's
// ("clice · lead" of the project clice).
function headerTitle(ws: Workspace): string {
  return !ws.project || ws.name === ws.project || ws.name.startsWith(`${ws.project} `)
    ? ws.name
    : `${ws.name} — ${ws.project}`;
}

function purgeBody(workspaces: Workspace[], projects: Project[], projectId: string | null): string {
  const known = new Set(projects.map((p) => p.id));
  const project = projects.find((p) => p.id === projectId);
  // A project's lead is never purged: the project goes with it.
  const doomed = workspaces.filter((w) => {
    const link = w.projectLink && known.has(w.projectLink.projectId) ? w.projectLink : null;
    if (w.archivedAt == null || link?.role === "lead") return false;
    return projectId === null ? !link : link?.projectId === projectId;
  });
  const whose = project ? ` of ${project.name}` : " that belong to no project";
  return `Permanently delete the ${doomed.length} archived session(s)${whose}, with their message history and logs.`;
}

type PanelId = "files" | "changes";
const WORKSPACE_ROOT: FileRef = { path: "." };

// The page is in front of the user: visible, focused, and touched in the
// last few minutes (a desktop left on reads nothing for the phone).
const IDLE_MS = 5 * 60_000;
const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
function usePageAttended(): boolean {
  const [present, setPresent] = useState(
    () => document.visibilityState === "visible" && document.hasFocus(),
  );
  // A page that reloaded itself waits for a touch.
  const [reloaded] = useState(() => {
    try {
      const yes = sessionStorage.getItem(AUTO_RELOAD) !== null;
      sessionStorage.removeItem(AUTO_RELOAD);
      return yes;
    } catch {
      return false;
    }
  });
  const [active, setActive] = useState(!reloaded);
  useEffect(() => {
    let idle: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    const touched = () => {
      // Pointer moves come many a second; the timer restarts at most every 10s.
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
    for (const e of INPUT_EVENTS) window.addEventListener(e, touched, { passive: true });
    return () => {
      clearTimeout(idle);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      for (const e of INPUT_EVENTS) window.removeEventListener(e, touched);
    };
  }, [reloaded]);
  return present && active;
}

// A panel width the user dragged to, saved; null for the automatic one.
function useSavedWidth(key: string): [number | null, (width: number | null) => void] {
  const [width, setWidth] = useState(() => Number(readSetting(key)) || null);
  const save = useCallback(
    (w: number | null) => {
      setWidth(w);
      writeSetting(key, w === null ? null : String(w));
    },
    [key],
  );
  return [width, save];
}

// The header chip for the open workspace's agents: one agent's own state, or
// the counts for several.
function chipLabel(ws: Workspace, connected: boolean): string {
  if (ws.agents.length === 0) return "No agents";
  if (ws.agents.length === 1) return pillLabel(ws.agents[0], connected);
  if (!connected) return `${ws.agents.length} agents · offline`;
  const busy = stateSummary(
    ws.agents.map((a) => {
      const s = agentState(a);
      return s === "working" || s === "waiting" || s === "sleeping" ? s : "idle";
    }),
  );
  return `${ws.agents.length} agents · ${busy}`;
}

function sessionStatus(ws: Workspace, connected: boolean) {
  if (!ws.agents.length) return "No agents";
  if (!connected || !ws.agents.some((a) => agentState(a) !== "idle")) return "";
  return ws.agents.length === 1
    ? pillLabel(ws.agents[0], connected)
    : stateSummary(ws.agents.map(agentState));
}

function chipDot(ws: Workspace, connected: boolean): string {
  const s = sessionState(ws);
  if (s === "working") return "busy";
  if (s === "waiting" || s === "sleeping") return s;
  return connected ? "online" : "offline";
}
