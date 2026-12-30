import { t as uiText, useLocale } from "../i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { StudioProps } from "../studio/types";
import { FileOpenContext } from "../chat/fileRef";
import { MessageBoundary, SessionLinkContext } from "../chat/messages";
import { shortModel } from "../format";
import type { Message, Workspace } from "../state/useServer";
import { SentMessages } from "../ui/navigation/SentMessages";
import { toggleAgentPopover } from "./AgentPopover";
import { ComposerStops } from "./Composer";
import { MessageTurn } from "./MessageTurn";
import { TurnRail } from "./TurnRail";

const NO_MESSAGES: Message[] = [];

export function StreamView(props: StudioProps & { workspace?: Workspace }) {
  const workspace = props.workspace ?? props.controllers.session.activeWs;
  if (!workspace) return null;
  return <ConversationStream key={workspace.id} {...props} workspace={workspace} />;
}

function ConversationStream({
  controllers,
  drafts,
  nav,
  server,
  workspace,
}: StudioProps & { workspace: Workspace }) {
  useLocale();
  const { session, composer, inspector } = controllers;
  const { quoteMessage, textareaRef } = composer;
  const active = session.activeWs?.id === workspace.id;
  const { member, memberId, showingSent, pendingJump, jumpTarget } = active ? session : {};
  const { loadEarlier, finishJump, markVisibleConversation } = session;
  useLayoutEffect(() => {
    if (!active) return;
    // Routing and pane measurements can hide the initial chat before the first paint.
    let visible = true;
    queueMicrotask(() => {
      if (visible) markVisibleConversation();
    });
    return () => {
      visible = false;
    };
  }, [active, markVisibleConversation]);
  const messages = active ? (session.thread?.messages ?? NO_MESSAGES) : workspace.messages;
  const turns = useMemo(() => messages.filter((message) => message.kind === "user"), [messages]);
  const models = session.conversationModels;
  const names = useMemo(() => new Map(models.map((model) => [model.id, model.label])), [models]);
  const modelLabel = useCallback((model: string) => names.get(model) ?? shortModel(model), [names]);
  const actions = useMemo(
    () => ({
      openWorkspace: session.openWorkspace,
      requestMessage: session.requestMessage,
      onLoadDetails: session.onLoadDetails,
      onLoadSubagentEvents: session.onLoadSubagentEvents,
      onCancelSubagent: session.onCancelSubagent,
      onCancelQueued: session.onCancelQueued,
      openAgent: (id: string) => toggleAgentPopover(nav, id),
      quote: (message: Message) => {
        quoteMessage(message);
        textareaRef.current?.focus({ preventScroll: true });
      },
    }),
    [
      session.openWorkspace,
      session.requestMessage,
      session.onLoadDetails,
      session.onLoadSubagentEvents,
      session.onCancelSubagent,
      session.onCancelQueued,
      nav,
      quoteMessage,
      textareaRef,
    ],
  );
  const links = useMemo(
    () => ({ ...session.sessionLinks, open: session.openWorkspace }),
    [session.sessionLinks, session.openWorkspace],
  );
  const scroller = useRef<HTMLDivElement>(null);
  const first = workspace.messages[0]?.id;
  const loaded = !!workspace.messagesLoaded || workspace.messages.length > 0;
  const streaming = messages.some((message) => message.status === "streaming");
  const [activeTurn, setActiveTurn] = useState<string | null>(null);
  const scroll = useRef({
    filter: memberId,
    pinned: true,
    lastTop: 0,
    count: 0,
    wasStreaming: false,
    fill: !!memberId,
    anchor: null as {
      first: string;
      top: number;
      height: number;
      offset: number | undefined;
    } | null,
  });

  const earlier = useCallback(() => {
    const el = scroller.current;
    if (!active || !el || !first || !loadEarlier()) return;
    const message = document.getElementById(`msg-${first}`);
    scroll.current.anchor = {
      first,
      top: el.scrollTop,
      height: el.scrollHeight,
      offset: message && el.contains(message) ? message.offsetTop : undefined,
    };
  }, [active, first, loadEarlier]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || showingSent) return;
    const state = scroll.current;
    if (state.filter !== memberId) {
      state.filter = memberId;
      state.anchor = null;
      state.count = 0;
      state.pinned = true;
      state.fill = !!memberId;
      setActiveTurn(null);
    }
    if (pendingJump) state.pinned = false;
    const saved = memberId ? undefined : nav.positions.get(workspace.id);
    const anchor = state.anchor;
    if (anchor && anchor.first !== first) {
      state.anchor = null;
      const previous = document.getElementById(`msg-${anchor.first}`);
      el.scrollTop =
        anchor.top +
        (previous && el.contains(previous) && anchor.offset != null
          ? previous.offsetTop - anchor.offset
          : el.scrollHeight - anchor.height);
      state.pinned = false;
    } else if (!state.count && messages.length && saved != null && !pendingJump && !memberId) {
      el.scrollTop = saved;
      state.pinned = false;
    } else if (state.pinned && (messages.length > state.count || streaming || state.wasStreaming)) {
      el.scrollTop = el.scrollHeight;
    }
    state.count = messages.length;
    state.wasStreaming = streaming;
    state.lastTop = el.scrollTop;
  }, [first, memberId, messages, nav, pendingJump, showingSent, streaming, workspace.id]);

  useEffect(() => {
    if (workspace.loadingOlder || !server.connected) {
      if (!server.connected) scroll.current.anchor = null;
      return;
    }
    const el = scroller.current;
    if (!scroll.current.fill || !el?.clientHeight || !loaded || pendingJump || showingSent) return;
    scroll.current.fill = false;
    if (el.scrollHeight <= el.clientHeight + 1) earlier();
  }, [earlier, loaded, pendingJump, server.connected, showingSent, workspace.loadingOlder]);

  useEffect(() => {
    const el = scroller.current;
    if (!el || showingSent || typeof ResizeObserver === "undefined") return;
    let height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      if (el.clientHeight !== height && scroll.current.pinned) el.scrollTop = el.scrollHeight;
      height = el.clientHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [showingSent]);

  useLayoutEffect(() => {
    if (!jumpTarget || showingSent) return;
    const message = document.getElementById(`msg-${jumpTarget.msgId}`);
    if (!message || !scroller.current?.contains(message)) return;
    scroll.current.pinned = false;
    message.scrollIntoView?.({ block: "center" });
    if (message.classList.contains("yoke-user-turn")) setActiveTurn(jumpTarget.msgId);
    finishJump();
  }, [jumpTarget, showingSent, finishJump]);

  const trackScroll = () => {
    const el = scroller.current;
    if (!el || showingSent || !el.clientHeight) return;
    const state = scroll.current;
    const top = el.scrollTop;
    const atEnd = el.scrollHeight - top - el.clientHeight <= 8;
    const readingBack = top < state.lastTop;
    if (atEnd) state.pinned = true;
    else if (readingBack || el.scrollHeight - top - el.clientHeight > 150) state.pinned = false;
    state.lastTop = top;
    if (!memberId) {
      if (atEnd) nav.positions.delete(workspace.id);
      else nav.positions.set(workspace.id, top);
    }
    if (atEnd) setActiveTurn(null);
    else {
      const focus = el.getBoundingClientRect().top + el.clientHeight / 2;
      let current = turns[0]?.id ?? null;
      for (let index = turns.length - 1; index > 0; index--) {
        const turn = turns[index];
        const node = document.getElementById(`msg-${turn.id}`);
        if (node && node.getBoundingClientRect().top <= focus) {
          current = turn.id;
          break;
        }
      }
      setActiveTurn(current);
    }
    if (top < 80 && readingBack && !pendingJump) earlier();
  };

  return (
    <div className="yoke-stream-frame">
      <div
        className="yoke-stream-scroll"
        ref={scroller}
        role="region"
        aria-label={uiText("conversationTranscript")}
        inert={showingSent || !active}
        tabIndex={0}
        onScroll={trackScroll}
        onLoadCapture={() => {
          if (scroll.current.pinned && !showingSent && scroller.current)
            scroller.current.scrollTop = scroller.current.scrollHeight;
        }}
      >
        <div className="yoke-stream-column">
          {member && (
            <div className="yoke-member-filter">
              <span>
                {uiText("showingThreadFor") + " "}
                <strong>@{member.name}</strong>
              </span>
              <button
                type="button"
                className="yoke-head-action"
                onClick={() => session.selectMember(null)}
              >
                {uiText("showAll")}
              </button>
            </div>
          )}
          {!loaded || workspace.loadingOlder ? (
            <div className="yoke-history-hint" role="status">
              {loaded ? uiText("loadingOlderMessages") : uiText("loadingConversation")}
            </div>
          ) : active && workspace.hasMore ? (
            <div className="yoke-history-hint">
              <button
                type="button"
                className="yoke-head-action"
                disabled={!server.connected}
                onClick={earlier}
              >
                {uiText("loadEarlierMessages")}
                {member && uiText("forParameter", { arg1: member.name })}
              </button>
            </div>
          ) : null}
          {loaded && messages.length === 0 && !workspace.loadingOlder && (
            <p className="yoke-empty-stream">
              {member
                ? uiText("noMessagesForParameterInLoadedHistory", { arg1: member.name })
                : workspace.agents.length
                  ? uiText("sendAMessageToStartWorking")
                  : uiText("addAnAgentToGetStarted")}
            </p>
          )}
          <div className="yoke-transcript-list" data-transcript-list="">
            <SessionLinkContext.Provider value={links}>
              {messages.map((message, index) => {
                const previous = messages[index - 1];
                const compact =
                  message.kind === "agent" &&
                  previous?.kind === "agent" &&
                  !!message.turnId &&
                  message.turnId === previous.turnId;
                const from = message.from?.workspaceId;
                const owner = from && drafts.workspaceIds.has(from) ? from : workspace.id;
                return (
                  <MessageBoundary key={message.id} messageId={message.id}>
                    <FileOpenContext.Provider value={inspector.fileOpener(owner)}>
                      <MessageTurn
                        message={message}
                        agents={
                          !active || message.status === "streaming"
                            ? workspace.agents
                            : session.settledAgents
                        }
                        compact={compact}
                        highlight={active && session.highlightMsgId === message.id}
                        actions={actions}
                        modelLabel={modelLabel}
                      />
                    </FileOpenContext.Provider>
                  </MessageBoundary>
                );
              })}
            </SessionLinkContext.Provider>
          </div>
        </div>
      </div>
      {active && !showingSent && (
        <TurnRail
          turns={turns}
          current={activeTurn ?? turns.at(-1)?.id ?? null}
          onJump={session.requestMessage}
        />
      )}
      {active && showingSent && (
        <SentMessages
          workspace={workspace}
          messages={messages}
          memberName={member?.name}
          connected={server.connected}
          onEarlier={earlier}
          onClose={() => session.setShowingSent(false)}
          onJump={(id) => {
            session.requestMessage(id);
            session.setShowingSent(false);
          }}
          stopActions={<ComposerStops composer={composer} />}
        />
      )}
    </div>
  );
}
