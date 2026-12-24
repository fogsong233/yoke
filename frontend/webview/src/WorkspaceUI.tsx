import {
  PluginApprovals,
  PluginTriggers,
  PluginProbes,
  PluginPageHeader,
  PluginWorkspace,
  pluginViewTitle,
  usePluginPresentation,
  ViewToggle,
} from "./plugin/PluginView";
import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  useSyncExternalStore,
} from "react";
import {
  getAppearance,
  expressiveLayout,
  measureAppearanceChange,
  subscribeAppearance,
  type ThemeProps,
} from "./appearance";
import { useFlag } from "./core/navigation";
import { BRAND_NAME } from "./core/brand";
import type { MessageDelivery, Workspace } from "./state/useServer";
import { agentState, pillLabel } from "./workspace/agents";
import { SidePanel, useViewportWidth } from "./panels/SidePanel";
import { Rail, type RailItem } from "./panels/Rail";
import { AgentPopover } from "./workspace/AgentPopover";
import { workCount } from "./panels/SessionTasks";
import { TaskSearchDialog } from "./workspace/TaskSearchDialog";
import { TaskSearchPanel } from "./workspace/TaskSearchPanel";
import { DeviceBrowser } from "./panels/DeviceBrowser";
import { FilesPanel, type CodeQuote } from "./panels/FilesPanel";
import { sessionState, stateSummary } from "./panels/scope";
import { FileOpenContext } from "./chat/fileRef";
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
import { Surface } from "./ui/Surface";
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
import { BoardPage } from "./project/BoardPage";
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

const loadSentMessages = () => import("./ui/navigation/SentMessages");
const warmSentMessages = () => void loadSentMessages().catch(() => {});

function resizeComposer(el: HTMLTextAreaElement) {
  el.style.height = "36px";
  el.style.height = Math.min(el.scrollHeight, 120) + "px";
}

export function WorkspaceUI({ nav, server, openSettings, drafts, controllers }: ThemeProps) {
  const { theme, device: viewport } = useSyncExternalStore(subscribeAppearance, getAppearance);
  const expressive = theme.layout === "expressive";
  const Sidebar = theme.Sidebar ?? BaseSidebar;
  const MessageItem = theme.Message ?? BaseMessage;
  const themePanelIcon = theme.widgets?.PanelIcon;
  const { workspaceIds } = drafts;
  const { session, tree, composer, inspector, notice, notify, takeSnapshot } = controllers;
  const { workspaces, connected, presets, models, hosts, lastError, clearError } = server;
  const {
    activeWsId,
    activeWs,
    activeProject,
    device,
    deviceName,
    missingDevice,
    isTaskWs,
    conversation,
    conversationModels,
    refreshDeviceModels,
    refreshingModels,
    sessionLinks,
    member,
    memberId,
    thread,
    isAnyRunning,
    canArchive,
    agentsOpen,
    selectedAgentId,
    openAgents,
    closeAgents,
    agentActions,
    addAgent,
    addAgentFor,
    agentAccounts,
    setAddAgentFor,
    finishedStatus,
    linkedMessage,
    pendingJump,
    jumpTarget,
    finishJump,
    highlightMsgId,
    requestMessage,
    cancelJump,
    setShowingSent,
    loadEarlier: requestEarlier,
    onLoadDetails,
    onLoadSubagentEvents,
    onCancelSubagent,
    onCancelQueued,
    settledAgents,
    onDeleteWorkspace,
    onSelectWorkspace: sessionSelect,
    openWorkspace: sessionOpen,
    setReporting,
    archiveWorkspace,
    unarchiveWorkspace,
    archiveAfterDays,
  } = session;
  const {
    projects,
    groupOverrides,
    toggleGroup,
    searchQuery,
    searchHits,
    setSearchQuery,
    openSearchHit,
    sidebarStatus,
    selectAccount,
    onArchiveProject,
    onRestoreProject,
    renameProject,
    askDeleteProject,
    deleteProjectBody,
    deletingProject,
    closeDeleteProject,
    confirmDeleteProject,
    onPurgeArchived,
    closePurge,
    confirmPurge,
    purgeBody,
    start,
    workerProject,
    workerTargets,
    onCreateWorkspace,
    onCreateWorkspaceIn,
    closeStart,
    showCreate,
    setShowCreate,
    createHost,
    createInPath,
    projectFolders,
    createWorkspace,
    listDirs,
    dirSuggestions,
    onReplayDemo,
  } = tree;
  const {
    openPanel,
    togglePanel,
    closePanel,
    panelPinned,
    togglePin,
    panelMax,
    toggleMax,
    filesWidth,
    setFilesWidth,
    files,
    fileOwner,
    roots,
    fileOpener,
    keepFile,
    showFile,
    boardProject,
    boardProjectId,
    boardSessions,
    closeBoard,
    setDevices,
    taskSearch,
    searchable,
    searchPromptOpen,
    toggleSearch,
    cancelTaskSearch,
  } = inspector;
  const {
    textareaRef,
    attachTextarea,
    text,
    hasInput,
    hasAgents,
    sendingLabel,
    quotedMsg,
    targetAgent,
    targetBusy,
    othersRunning,
    mentionTarget,
    mentionQuery,
    mentionIdx,
    mentionAgents,
    cmdQuery,
    cmdIdx,
    filteredCmds,
    pendingImages,
    removePendingImage,
    askAbout: draftAskAbout,
    askLead: draftAskLead,
  } = composer;
  const pluginState = activeWsId ? server.pluginStates?.[activeWsId] : undefined;
  const plugin = usePluginPresentation(activeWs);
  const pluginPanelOpen =
    !plugin.fullPage &&
    !!activeWs &&
    plugin.launcher &&
    plugin.mode === "launcher" &&
    !openPanel &&
    !inspector.devicesOpen;
  useEffect(() => {
    if ((openPanel || inspector.devicesOpen) && plugin.mode === "launcher") plugin.toggle(true);
  }, [openPanel, inspector.devicesOpen, plugin.mode, plugin.toggle]);
  const docked = expressive && viewport === "desktop" && !plugin.fullPage;
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);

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
    let frame = 0;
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
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() =>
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
      cancelAnimationFrame(frame);
      document.documentElement.style.removeProperty("--app-height");
      document.documentElement.style.removeProperty("--app-offset");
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

  const agentsChipRef = useRef<HTMLButtonElement>(null);
  const agentAnchor = useRef<HTMLElement | null>(null);
  const agentPopover = agentsOpen
    ? {
        agentId: selectedAgentId,
        anchor: agentAnchor.current?.isConnected ? agentAnchor.current : agentsChipRef.current,
        align: selectedAgentId ? ("left" as const) : ("right" as const),
      }
    : null;
  const closeAgentPopover = useCallback(() => {
    agentAnchor.current = null;
    closeAgents();
  }, [closeAgents]);
  const toggleAgentsPopover = useCallback(() => {
    if (nav.route.agents !== undefined && agentAnchor.current === agentsChipRef.current)
      return closeAgentPopover();
    agentAnchor.current = agentsChipRef.current;
    openAgents();
  }, [nav, openAgents, closeAgentPopover]);
  const openAgentFromChat = useCallback(
    (agentId: string, anchor: HTMLElement) => {
      if (nav.route.agents === agentId && agentAnchor.current === anchor)
        return closeAgentPopover();
      agentAnchor.current = anchor;
      openAgents(agentId);
    },
    [nav, openAgents, closeAgentPopover],
  );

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

  useEdgeStretch(
    appRef,
    expressive && !docked && !plugin.fullPage ? (activeWs?.id ?? "empty") : undefined,
  );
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
            active: !!taskSearch || searchPromptOpen,
            onClick: toggleSearch,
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
            onClick: () => inspector.openBoard(activeProject.id),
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
  if (plugin.launcher)
    railItems.push({
      id: "view",
      label: "Open view",
      icon: "view",
      active: pluginPanelOpen,
      onClick: () => {
        if (pluginPanelOpen) {
          plugin.toggle(true);
        } else {
          if (openPanel) closePanel();
          if (inspector.devicesOpen) setDevices(false);
          plugin.toggle(false);
        }
      },
    });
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
      onTask={tree.startConversation}
      onProject={tree.startProject}
    />
  );
  const onSelectWorkspace = useCallback(
    (id: string) => {
      revealChat();
      sessionSelect(id);
    },
    [revealChat, sessionSelect],
  );
  const openWorkspace = useCallback(
    (id: string) => {
      if (workspaceIds.has(id)) revealChat();
      sessionOpen(id);
    },
    [revealChat, sessionOpen, workspaceIds],
  );
  const jumpToMessage = useCallback(
    (wsId: string, msgId: string) => {
      revealChat();
      openSearchHit(wsId, msgId);
    },
    [revealChat, openSearchHit],
  );
  const askAbout = useCallback(
    (quote: CodeQuote) => {
      revealChat();
      draftAskAbout(quote, !!window.matchMedia?.(PHONE).matches);
    },
    [revealChat, draftAskAbout],
  );
  const askLead = useCallback(
    (id: string) => {
      revealChat();
      draftAskLead(id);
    },
    [revealChat, draftAskLead],
  );
  // Prepending a page changes scrollHeight; Safari has no overflow-anchor,
  // so remember where we were and restore it once the page is in the DOM.
  const anchorRef = useRef<{ wsId: string; firstId: string; height: number; top: number } | null>(
    null,
  );
  const loadEarlier = useCallback(() => {
    const el = messagesContainerRef.current;
    const oldest = activeWs?.messages[0];
    if (!el || !activeWs || !oldest || !requestEarlier()) return;
    anchorRef.current = {
      wsId: activeWs.id,
      firstId: oldest.id,
      height: el.scrollHeight,
      top: el.scrollTop,
    };
  }, [activeWs, requestEarlier]);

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

  useLayoutEffect(() => {
    if (pendingJump) {
      userScrolledUpRef.current = true;
      stuckToBottomRef.current = false;
    }
  }, [pendingJump]);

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
            cancelJump();
          } else if (id && activeWsId) requestMessage(id);
          setSent(null);
          if (nav.route.sent) setShowingSent(false);
        },
        target,
      );
    },
    [activeWsId, docked, nav, cancelJump, requestMessage, setShowingSent],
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
        setShowingSent(true);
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
            setShowingSent(false);
            notify("Could not load My messages.");
          }
        },
      );
    },
    [activeWsId, closeSent, nav, notify, setShowingSent],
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
  useEffect(() => {
    if (!jumpTarget) return;
    const timer = setTimeout(() => {
      const message = document.getElementById(`msg-${jumpTarget.msgId}`);
      if (!message) return;
      message.scrollIntoView({
        behavior:
          expressive && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
            ? "instant"
            : "smooth",
        block: "center",
      });
      finishJump();
    }, 100);
    return () => clearTimeout(timer);
  }, [jumpTarget, expressive, finishJump]);

  const [editing, setEditing] = useState(false);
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
  const attachComposer = useCallback(
    (el: HTMLTextAreaElement | null) => {
      if (el && floatingLayout && document.activeElement === el) {
        el.blur();
        setEditing(false);
      }
      const release = attachTextarea(el);
      if (el) resizeComposer(el);
      return release;
    },
    [attachTextarea, floatingLayout],
  );
  useLayoutEffect(() => {
    if (textareaRef.current) resizeComposer(textareaRef.current);
  }, [text, textareaRef]);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    composer.addImages(Array.from(e.target.files ?? []));
    e.target.value = "";
  };
  const handleTextareaChange = (el: HTMLTextAreaElement) => {
    composer.changeText(el.value, el.selectionStart);
    resizeComposer(el);
  };
  const handleSend = async (delivery?: MessageDelivery) => {
    const el = textareaRef.current;
    if (!(await composer.send(delivery)) || !el?.isConnected || el !== textareaRef.current) return;
    if (expressive && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      el.closest(".input-row")?.animate?.(
        [
          { transform: "scale(1)" },
          { transform: "scale(.97,1.04)" },
          { transform: "translateY(-5px) scale(1.01,.96)" },
          { transform: "none" },
        ],
        { duration: 410, easing: "cubic-bezier(.2,.8,.24,1)" },
      );
    }
    el.style.height = "36px";
    if (floatingLayout) {
      setEditing(false);
      el.blur();
    }
  };
  const endDrag = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => endDrag.current?.(), []);
  const onResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      endDrag.current?.();
      const startX = e.clientX;
      const startW = sidebarWidth;

      const onMove = (ev: MouseEvent) => {
        const w = Math.min(500, startW + ev.clientX - startX);
        if (docked) setDrawerWidth(Math.max(260, Math.min(w, drawerLimit)));
        else setNormalWidth(Math.max(150, w));
      };

      const onUp = () => {
        endDrag.current = undefined;
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      };

      endDrag.current = onUp;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    },
    [sidebarWidth, docked, drawerLimit],
  );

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
            onClick={composer.stopAll}
          >
            <span className="btn-text">Stop all</span>
            <span className="btn-icon" aria-hidden="true">
              {expressive ? <ThemeIcon name="stop_all" /> : "⏹"}
            </span>
          </button>
        )}
        {targetAgent && targetBusy && (
          <button
            className="btn-abort"
            aria-label={expressive ? `Stop ${targetAgent.name}` : undefined}
            title={`Stop ${targetAgent.name}'s turn; background tasks keep going`}
            onClick={composer.stopTarget}
          >
            {expressive ? <ThemeIcon name="stop" /> : "◼"}
          </button>
        )}
      </>
    ) : null;
  const activeWorkCount = thread ? workCount([thread]) : 0;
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
  return (
    <SessionLinkContext.Provider value={sessionLinks}>
      <div className="app" ref={appRef} data-plugin-page={plugin.fullPage || undefined}>
        {notice && (
          <div className="info-toast" onClick={() => notify(null)} title="Dismiss">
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
            accounts={tree.accounts}
            defaultAccount={tree.defaultAccount}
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

        {!plugin.fullPage && (!docked || !collapsed) && (
          <div className="resize-handle" onMouseDown={onResizeStart} />
        )}

        <div className="main-panel" data-plugin-layout={activeWs?.view && plugin.mode}>
          {activeWs && plugin.fullPage ? (
            <>
              <PluginPageHeader
                title={activeWs.name}
                onBack={plugin.launcher ? () => plugin.toggle(true) : undefined}
                onOpenDrawer={plugin.standalone ? openDrawer : undefined}
              />
              <PluginWorkspace
                workspaceId={activeWs.id}
                state={pluginState}
                onChat={plugin.launcher ? () => plugin.toggle(true) : undefined}
                messages={plugin.launcher ? activeWs.messages : undefined}
              />
            </>
          ) : activeWs ? (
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
                  {plugin.switchable && (
                    <ViewToggle chat={plugin.mode === "chat"} toggle={plugin.toggle} />
                  )}
                  {plugin.mode === "chat" && (expressive ? !docked && headerRail : sessionButton)}
                </div>
                <div
                  hidden={plugin.mode === "fullscreen"}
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
                  {tree.canUpgrade && (
                    <button
                      className="btn-ghost ws-upgrade-btn"
                      title="Turn this conversation into a project"
                      disabled={!tree.upgradeEnabled}
                      onClick={tree.openUpgrade}
                    >
                      Upgrade<span className="upgrade-detail"> to project</span>
                    </button>
                  )}
                  {/* A lead goes with its project. */}
                  {canArchive ? (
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
                <PluginProbes
                  state={pluginState}
                  send={server.sendPlugin}
                  online={connected && !missingDevice}
                />
                {plugin.mode !== "fullscreen" &&
                  connected &&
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
                    onExtract={inspector.extractImages}
                    onQuote={activeWs.archivedAt == null ? askAbout : undefined}
                    onClose={cancelTaskSearch}
                    onRetry={inspector.retrySearch}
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

              {activeWs.projectLink?.role === "lead" && (
                <>
                  <PluginApprovals
                    state={pluginState}
                    send={server.sendPlugin}
                    online={connected && !missingDevice}
                  />
                  <PluginTriggers
                    state={pluginState}
                    send={server.sendPlugin}
                    online={connected && !missingDevice}
                  />
                </>
              )}
              {plugin.mode !== "chat" && !plugin.launcher && (
                <PluginWorkspace
                  workspaceId={activeWs.id}
                  state={pluginState}
                  onChat={() => plugin.toggle(true)}
                  messages={activeWs?.messages}
                />
              )}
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
                                onQuote={composer.quoteMessage}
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
                        <button className="quote-bar-close" onClick={composer.removeQuote}>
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
                          composer.applyCommand(cmd.name);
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
                          composer.applyMention(a);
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
                  {member && !mentionTarget && !floating && (
                    <span className="ui-auto-mention" title={"@" + member.name}>
                      @{member.name}
                    </span>
                  )}
                  <textarea
                    ref={attachComposer}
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
                    onKeyDown={(e) => composer.handleKeyDown(e, () => void handleSend())}
                    onCompositionStart={composer.startComposition}
                    onCompositionEnd={(e) => {
                      const el = e.currentTarget;
                      composer.endComposition(el.value, el.selectionStart, e.timeStamp);
                      resizeComposer(el);
                    }}
                    onPaste={(e) => {
                      if (composer.pasteImages(e.clipboardData)) e.preventDefault();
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
                  {targetBusy && !floating && (
                    <button
                      type="button"
                      className="btn-queue-slot"
                      onPointerDown={
                        docked || expressive
                          ? (e) => {
                              if (e.button === 0 && document.activeElement === textareaRef.current)
                                e.preventDefault();
                            }
                          : undefined
                      }
                      onClick={() => {
                        void handleSend("queue");
                      }}
                      aria-label="Queue"
                      disabled={!composer.canSend}
                      title={`Queue for ${targetAgent?.name ?? "agent"} after current turn`}
                    >
                      <span className="btn-text">Queue</span>
                      <span className="btn-icon" aria-hidden="true">
                        {expressive ? <ThemeIcon name="queue" /> : "⇥"}
                      </span>
                    </button>
                  )}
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
                    aria-label={sendingLabel ?? (targetBusy ? "Steer" : "Send")}
                    onClick={() => {
                      void handleSend();
                    }}
                    aria-busy={!!sendingLabel}
                    disabled={!composer.canSend}
                    title={
                      targetAgent && targetBusy
                        ? `Steer ${targetAgent.name} now`
                        : targetAgent && activeWs.agents.length > 1
                          ? `Send to ${targetAgent.name}`
                          : "Send"
                    }
                  >
                    <span className="btn-text">
                      {sendingLabel ?? (targetBusy ? "Steer" : "Send")}
                    </span>
                    <span className="btn-icon" aria-hidden="true">
                      {sendingLabel ? "…" : expressive ? <ThemeIcon name="send" /> : "↑"}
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
                <span>{BRAND_NAME}</span>
              </div>
              {start === "choose" ? null : startupStatus || startPage}
            </>
          )}
        </div>

        {!plugin.fullPage && !isTaskWs && files && !fileOwner?.task && openPanel === "files" && (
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
              hostId={fileOwner?.hostId}
              target={files.ref}
              roots={roots}
              onAsk={askAbout}
              onOpen={keepFile}
            />
          </SidePanel>
        )}
        {!plugin.fullPage && !isTaskWs && activeWs && openPanel === "changes" && (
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
              openFile={(path) => showFile(activeWs.id, { path })}
            />
          </SidePanel>
        )}
        {pluginPanelOpen && activeWs && (
          <SidePanel
            title={pluginViewTitle(pluginState, activeWs)}
            subtitle={activeWs.name}
            kind="wide"
            pinned={panelPinned}
            maximized={panelMax}
            inset={sidebarWidth}
            width={filesWidth}
            onPin={togglePin}
            onMaximize={toggleMax}
            onClose={() => plugin.toggle(true)}
            onWidth={setFilesWidth}
            flush
          >
            <PluginWorkspace
              workspaceId={activeWs.id}
              state={pluginState}
              onChat={() => plugin.toggle(true)}
              messages={activeWs.messages}
            />
          </SidePanel>
        )}
        {activeWs && !plugin.fullPage && (
          <Rail
            className="side-rail"
            items={railItems}
            renderIcon={docked ? themePanelIcon : undefined}
          />
        )}

        {!plugin.fullPage && inspector.devicesOpen && (
          <DeviceBrowser
            key={activeWsId}
            hosts={hosts}
            connected={connected}
            onQuote={activeWs && activeWs.archivedAt == null ? askAbout : undefined}
            onClose={() => setDevices(false)}
            actions={{
              current: activeWs?.hostId,
              workspaceId: !activeWs?.archivedAt ? activeWs?.id : undefined,
              chats: tree.deviceChats,
              worker:
                activeProject && !activeWs?.archivedAt
                  ? { project: activeProject.name, devices: workerTargets.devices }
                  : undefined,
              open: openWorkspace,
              start: inspector.openDeviceConversation,
              search: searchable && !taskSearch ? inspector.searchFromDevices : undefined,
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
            key={JSON.stringify([workerProject, tree.startHost])}
            worker={!!workerProject}
            hosts={workerProject ? workerTargets.devices : hosts}
            preferredHostId={tree.startHost ?? workerTargets.preferred}
            connected={connected}
            models={models}
            onRefreshModels={server.refreshModels}
            refreshingModels={server.refreshingModels}
            onClose={closeStart}
            onCreate={tree.canCreateConversation ? tree.createConversation : undefined}
          />
        )}
        {activeWs?.task && searchPromptOpen && connected && (
          <TaskSearchDialog
            agents={activeWs.agents}
            hosts={hosts}
            onGrant={inspector.confirmSearch}
            onClose={inspector.closeSearch}
          />
        )}
        {activeWs && tree.upgradeOpen && (
          <UpgradeTaskDialog
            currentName={activeWs.name}
            onUpgrade={tree.confirmUpgrade}
            onClose={tree.closeUpgrade}
          />
        )}
        {server.initialized && start === "project" && (
          <CreateWorkspaceDialog
            workspaces={workspaces}
            projectOnly
            hosts={connected ? hosts : hosts.map((h) => ({ ...h, connected: false }))}
            onClose={closeStart}
            onCreate={tree.createProject}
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

        {purgeBody && (
          <ConfirmDialog
            title="Delete archived sessions"
            body={purgeBody}
            confirmLabel="Delete all"
            danger
            onConfirm={confirmPurge}
            onClose={closePurge}
          />
        )}

        {expressive && showLook && <LookSheet close={() => setShowLook(false)} />}
        {activeWs && !plugin.fullPage && agentPopover && (
          <AgentPopover
            expressive={expressive}
            session={activeWs}
            connected={connected}
            models={conversationModels}
            onRefreshModels={refreshDeviceModels}
            refreshingModels={refreshingModels}
            actions={agentActions}
            anchor={agentPopover.anchor}
            align={agentPopover.align}
            onSelectAgent={session.selectAgent}
            initialAgentId={agentPopover.agentId ?? memberId}
            onFilterAgent={expressive ? session.selectMember : undefined}
            onMessageAgent={expressive ? composer.messageAgent : undefined}
            onClose={closeAgentPopover}
          />
        )}

        {boardProject && (
          <BoardPage
            key={boardProject.id}
            allowEditor={inspector.boardAllowEditor}
            project={boardProject}
            issues={inspector.boardIssues}
            sessions={boardSessions}
            initialObjectiveId={inspector.boardObjective}
            onClose={closeBoard}
            onOpenSession={openWorkspace}
            onAskLead={inspector.boardLead ? askLead : null}
            onRename={tree.renameBoardProject}
            onArchive={tree.archiveBoardProject}
            onDelete={tree.deleteBoardProject}
          />
        )}

        {deletingProject && (
          <ConfirmDialog
            title={`Delete project ${deletingProject.name}`}
            body={deleteProjectBody ?? ""}
            confirmLabel="Delete project"
            danger
            onConfirm={confirmDeleteProject}
            onClose={closeDeleteProject}
          />
        )}

        {addAgentFor && addAgentFor === activeWs?.id && (
          <AddAgentDialog
            expressive={expressive}
            presets={presets}
            models={conversationModels}
            accounts={agentAccounts}
            onRefreshModels={connected ? refreshDeviceModels : undefined}
            refreshingModels={refreshingModels}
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

// "name — folder", unless the name already starts with the folder's
// ("clice · lead" of the project clice).
function headerTitle(ws: Workspace): string {
  return !ws.project || ws.name === ws.project || ws.name.startsWith(`${ws.project} `)
    ? ws.name
    : `${ws.name} — ${ws.project}`;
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
