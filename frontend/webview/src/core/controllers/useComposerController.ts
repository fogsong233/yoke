import { t as uiText } from "../../i18n/runtime";
import { pluginCompletions, pluginCommandText } from "yoke-wire/protocol/plugin";
import { formatPdfAskSnippet } from "yoke-wire/protocol/pdf-study";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { extractImageFiles, installMacCtrlClipboard } from "../../chat/clipboard";
import { isImeKeyEvent, type ImeKeyEventLike } from "../../chat/ime";
import { installMacTextKeys } from "../../chat/textKeys";
import type { CodeQuote } from "../../panels/FilesPanel";
import type { PdfAskPayload } from "../../panels/PdfReader";
import {
  bindPendingPdfMarkers,
  clearPendingPdfAsks,
  commitPendingPdfAsks,
  queuePendingPdfAsk,
} from "../../panels/pdfStudyStore";
import { imageCandidate, uploadImage } from "../../state/uploadImage";
import type { AgentInfo, Message, MessageDelivery } from "../../state/useServer";
import { agentQueues } from "../../workspace/agents";
import { useHideAgentCommands } from "../../ui/commandPreference";
import type { Drafts } from "./useDrafts";
import type { InspectorController } from "./useInspectorController";
import type { SessionController } from "./useSessionController";
import type { WorkspaceContext } from "./useWorkspaceControllers";

type ComposerKey = ImeKeyEventLike & { shiftKey: boolean; preventDefault(): void };
type Completion = { query: string; index: number } | null;
export type ComposerController = ReturnType<typeof useComposerController>;

export function useComposerController(
  { server, nav, activeWs, device, missingDevice }: WorkspaceContext,
  drafts: Drafts,
  { member, openWorkspace, agentActions }: SessionController,
  { boardLead, closeBoard, revealDraft }: InspectorController,
) {
  const hideAgentCommands = useHideAgentCommands();
  const {
    activeWsId,
    activeWsIdRef,
    textareaRef,
    inputMapRef,
    pendingImages,
    restoringImages,
    quotedMsg,
    recipientId,
    setHasInput,
    updateExtras,
    confirmSend,
    markSending,
    sending,
    sendingRef,
  } = drafts;
  const { sendMessage, interrupt } = server;
  const activeWsRef = useRef(activeWs);
  activeWsRef.current = activeWs;
  const composing = useRef(false);
  const compositionEndedAt = useRef(0);
  const [mention, setMention] = useState<Completion>(null);
  const [command, setCommand] = useState<Completion>(null);
  const [, refreshText] = useState(0);
  const text = activeWsId ? inputMapRef.current.get(activeWsId) : "";
  const hasInput = !!text.trim();
  const recipient = activeWs?.agents.find((agent) => agent.id === recipientId);
  const selectRecipient = useCallback(
    (recipientId?: string) => updateExtras((prev) => ({ ...prev, recipientId })),
    [updateExtras],
  );
  const targetAgent = activeWs
    ? (recipient ??
      member ??
      activeWs.agents.find((agent) => agent.isDefault) ??
      activeWs.agents[0])
    : undefined;
  const targetBusy = !!targetAgent && agentQueues(targetAgent);
  const othersRunning = activeWs?.agents.some((a) => a.busy && a.id !== targetAgent?.id) ?? false;
  const pluginSummary = activeWsId ? server.pluginStates?.[activeWsId]?.summary : undefined;
  const pluginCommands = pluginSummary ? pluginCompletions(pluginSummary) : [];
  const isPluginCommand = useCallback(
    (content: string) =>
      pluginSummary?.plugin?.commands.some(
        (entry) => entry.id === pluginCommandText.exec(content)?.[1],
      ) === true,
    [pluginSummary],
  );
  const hasAgents = !!activeWs?.agents.length || pluginCommands.length > 0;
  const sendingLabel = activeWsId ? sending.get(activeWsId) : undefined;
  const canSend =
    (!recipientId || !!recipient) &&
    (hasInput || pendingImages.length > 0) &&
    (!!activeWs?.agents.length || isPluginCommand(text.trim())) &&
    !sendingLabel &&
    !restoringImages;
  const clearCompletions = useCallback(() => {
    setMention(null);
    setCommand(null);
  }, []);
  useLayoutEffect(() => {
    composing.current = false;
    clearCompletions();
    const restored = activeWsId ? inputMapRef.current.get(activeWsId) : "";
    setHasInput(!!restored.trim());
  }, [activeWsId, clearCompletions, inputMapRef, setHasInput]);

  const focusNext = useRef<string | null>(null);
  const focusAfterReveal = useRef(false);
  const showingSent = !!nav.route.sent;
  useLayoutEffect(() => {
    if (!showingSent && focusAfterReveal.current) {
      focusAfterReveal.current = false;
      textareaRef.current?.focus();
    }
  }, [showingSent, textareaRef]);
  const attachTextarea = useCallback(
    (el: HTMLTextAreaElement | null) => {
      if (!el) return;
      textareaRef.current = el;
      const storage = inputMapRef.current;
      el.value = activeWsId ? storage.get(activeWsId) : "";
      if (activeWsId && focusNext.current === activeWsId) {
        focusNext.current = null;
        el.focus();
        el.selectionStart = el.selectionEnd = el.value.length;
      }
      // Some IMEs replace the value without dispatching the final input.
      const flush = () => {
        if (activeWsId && el.value !== storage.get(activeWsId)) {
          storage.set(activeWsId, el.value);
          refreshText((value) => value + 1);
        }
      };
      window.addEventListener("pagehide", flush);
      return () => {
        window.removeEventListener("pagehide", flush);
        flush();
        if (textareaRef.current === el) textareaRef.current = null;
      };
    },
    [activeWsId, inputMapRef, textareaRef],
  );

  const saveText = useCallback(
    (value: string) => {
      if (!activeWsId) return;
      if (!value.trim()) clearPendingPdfAsks(activeWsId);
      if (inputMapRef.current.get(activeWsId) !== value) {
        inputMapRef.current.set(activeWsId, value);
        refreshText((version) => version + 1);
      }
      setHasInput(!!value.trim());
    },
    [activeWsId, inputMapRef, setHasInput],
  );
  const changeText = useCallback(
    (value: string, cursor = value.length) => {
      saveText(value);
      const at = value.slice(0, cursor).match(/(?:^|\s)@([^\s@]*)$/);
      setMention(at ? { query: at[1], index: 0 } : null);
      const slash = value.match(/^\/([\w-]*)$/);
      setCommand(slash ? { query: slash[1], index: 0 } : null);
    },
    [saveText],
  );
  const setText = useCallback(
    (value: string, cursor = value.length) => {
      if (nav.route.sent) nav.patch({ sent: undefined }, "close");
      saveText(value);
      const el = textareaRef.current;
      if (!el) {
        focusNext.current = activeWsId;
        return;
      }
      el.value = value;
      if (showingSent) focusAfterReveal.current = true;
      else el.focus();
      el.setSelectionRange(cursor, cursor);
    },
    [activeWsId, nav, saveText, showingSent, textareaRef],
  );
  const currentText = useCallback(
    () => textareaRef.current?.value ?? (activeWsId ? inputMapRef.current.get(activeWsId) : ""),
    [activeWsId, inputMapRef, textareaRef],
  );

  const quoteMessage = useCallback(
    (msg: Message) => {
      const { id, agentId, content, from } = msg;
      updateExtras((prev) => ({ ...prev, quote: { id, agentId, content, from } }));
    },
    [updateExtras],
  );
  const removeQuote = useCallback(
    () => updateExtras((prev) => ({ ...prev, quote: null })),
    [updateExtras],
  );
  const addImages = useCallback(
    (files: File[]) => {
      if (!activeWsId || activeWsRef.current?.id !== activeWsId) return;
      const images = files
        .filter(imageCandidate)
        .map((file) => ({ file, preview: URL.createObjectURL(file) }));
      if (images.length) updateExtras((prev) => ({ ...prev, images: [...prev.images, ...images] }));
    },
    [updateExtras, activeWsId],
  );
  useEffect(
    () => installMacCtrlClipboard(() => textareaRef.current, addImages),
    [addImages, textareaRef],
  );
  useEffect(() => installMacTextKeys(), []);
  const pasteImages = useCallback(
    (data: DataTransfer | null) => {
      const files = extractImageFiles(data);
      if (!files.length) return false;
      addImages(files);
      return true;
    },
    [addImages],
  );
  const removePendingImage = useCallback(
    (index: number) =>
      updateExtras((prev) => ({ ...prev, images: prev.images.filter((_, i) => i !== index) })),
    [updateExtras],
  );

  const askAbout = useCallback(
    (q: CodeQuote, closeDock = false) => {
      const cwd = activeWsRef.current?.cwd;
      const path = cwd && q.path.startsWith(`${cwd}/`) ? q.path.slice(cwd.length + 1) : q.path;
      const location = q.source ? `${q.source} · ${q.path}`.replace(/[`\r\n]/g, " ") : path;
      const where = `\`${location}:${q.to > q.from ? `${q.from}-${q.to}` : q.from}\``;
      let longest = 0;
      for (const match of q.text.matchAll(/`{3,}/g)) longest = Math.max(longest, match[0].length);
      const fence = "`".repeat(Math.max(3, longest + 1));
      const quote = `${where}\n${fence}${q.lang ?? ""}\n${q.text}\n${fence}\n`;
      const draft = currentText();
      setText(draft.trim() ? `${draft.trimEnd()}\n\n${quote}` : quote);
      revealDraft(!!q.source, closeDock);
    },
    [currentText, setText, revealDraft],
  );
  const askPdf = useCallback(
    (payload: PdfAskPayload, closeDock = false) => {
      const ws = activeWsRef.current;
      if (!ws) return;
      const cwd = ws.cwd;
      const rel =
        cwd && payload.path.startsWith(`${cwd}/`)
          ? payload.path.slice(cwd.length + 1)
          : payload.path;
      const snippet = formatPdfAskSnippet(rel, payload.page, undefined, payload.quote);
      queuePendingPdfAsk(ws.id, {
        id: crypto.randomUUID(),
        docKey: payload.docKey,
        page: payload.page,
        yRatio: payload.yRatio,
        quote: payload.quote,
        snippet,
        createdAt: Date.now(),
      });
      const draft = currentText();
      setText(draft.trim() ? `${draft.trimEnd()}\n\n${snippet}` : snippet);
      revealDraft(false, closeDock);
    },
    [currentText, setText, revealDraft],
  );
  useEffect(() => {
    if (!activeWs?.id || !activeWs.messages.length) return;
    bindPendingPdfMarkers(activeWs.id, activeWs.messages);
  }, [activeWs?.id, activeWs?.messages]);
  const askLead = useCallback(
    (objectiveId: string, lead = boardLead) => {
      if (!lead) return;
      const onLead = activeWsIdRef.current === lead;
      const draft = onLead ? currentText() : inputMapRef.current.get(lead);
      const value = draft.trim()
        ? `${draft.trimEnd()}\nAbout ${objectiveId}: `
        : `About ${objectiveId}: `;
      closeBoard();
      if (onLead) setText(value);
      else {
        inputMapRef.current.set(lead, value);
        focusNext.current = lead;
        openWorkspace(lead);
      }
    },
    [boardLead, closeBoard, setText, currentText, openWorkspace, activeWsIdRef, inputMapRef],
  );

  const mentionAgents =
    activeWs?.agents.filter((agent) =>
      mention ? agent.name.toLowerCase().startsWith(mention.query.toLowerCase()) : false,
    ) ?? [];
  const availableCommands = new Map(
    (missingDevice || pluginSummary?.plugin?.hideAgentCommands || hideAgentCommands
      ? []
      : (device?.commands ?? server.commands)
    ).map((cmd) => [cmd.name, cmd]),
  );
  for (const cmd of pluginCommands) availableCommands.set(cmd.name, cmd);
  const filteredCmds = [...availableCommands.values()].filter((cmd) =>
    command ? cmd.name.toLowerCase().startsWith(command.query.toLowerCase()) : false,
  );
  const mentionIdx = Math.min(mention?.index ?? 0, Math.max(0, mentionAgents.length - 1));
  const cmdIdx = Math.min(command?.index ?? 0, Math.max(0, filteredCmds.length - 1));
  const applyCommand = useCallback(
    (name: string) => {
      setText(`/${name} `);
      setCommand(null);
    },
    [setText],
  );
  const applyMention = useCallback(
    (agent: AgentInfo, start?: number, end?: number) => {
      const ws = activeWsRef.current;
      if (!ws) return;
      const value = currentText();
      const el = textareaRef.current;
      const before = value.slice(0, start ?? el?.selectionStart ?? value.length);
      const at = before.lastIndexOf("@");
      if (at !== -1) {
        const prefix = before.slice(0, at);
        const tail = value.slice(end ?? el?.selectionEnd ?? value.length);
        selectRecipient(agent.id);
        const join = !prefix || prefix.endsWith(" ") ? tail.replace(/^ /, "") : tail;
        setText(prefix + join, prefix.length);
      }
      setMention(null);
      el?.focus();
    },
    [currentText, setText, textareaRef, selectRecipient],
  );
  const messageAgent = useCallback(
    (agent: AgentInfo) => {
      const ws = activeWsRef.current;
      if (!ws) return;
      clearCompletions();
      selectRecipient(agent.id);
      textareaRef.current?.focus();
    },
    [clearCompletions, selectRecipient, textareaRef],
  );
  const startComposition = () => {
    composing.current = true;
  };
  const endComposition = (value: string, cursor: number, timestamp: number) => {
    composing.current = false;
    compositionEndedAt.current = timestamp;
    changeText(value, cursor);
  };

  const send = useCallback(
    async (delivery?: MessageDelivery) => {
      const raw = currentText();
      const text = raw.trim();
      const ws = activeWsRef.current;
      if (
        (!text && pendingImages.length === 0) ||
        !ws ||
        sendingRef.current.has(ws.id) ||
        restoringImages
      )
        return false;
      if (recipientId && !ws.agents.some((agent) => agent.id === recipientId)) return false;
      const target = recipientId ?? (!isPluginCommand(text) ? member?.id : undefined);
      if (inputMapRef.current.get(ws.id) !== raw) inputMapRef.current.set(ws.id, raw);
      const draft = inputMapRef.current.snapshot(ws.id);
      markSending(ws.id, pendingImages.length ? uiText("uploading") : uiText("sending"));
      let sent: boolean;
      try {
        sent = await sendMessage(
          ws.id,
          text,
          target,
          pendingImages.length
            ? {
                files: pendingImages.map(({ file }) => file),
                upload: async () => {
                  try {
                    const uploaded = await Promise.all(
                      pendingImages.map(({ file }) => uploadImage(file)),
                    );
                    markSending(ws.id, uiText("sending"));
                    return uploaded;
                  } catch (e) {
                    console.error(uiText("imageUploadFailed"), e);
                    alert(
                      uiText("imageUploadError", {
                        reason: e instanceof Error ? e.message : String(e),
                      }),
                    );
                    return null;
                  }
                },
              }
            : undefined,
          quotedMsg
            ? { messageId: quotedMsg.id, agentId: quotedMsg.agentId, content: quotedMsg.content }
            : undefined,
          delivery,
        );
      } finally {
        markSending(ws.id);
      }
      if (!sent) return false;
      commitPendingPdfAsks(ws.id, text);
      const el = textareaRef.current;
      const active = activeWsIdRef.current === ws.id;
      if (active && el && el.value !== raw && inputMapRef.current.snapshot(ws.id) === draft)
        inputMapRef.current.set(ws.id, el.value);
      if (!confirmSend({ images: pendingImages, quote: quotedMsg, recipientId }, draft) || !active)
        return false;
      clearCompletions();
      if (el) el.value = "";
      setHasInput(false);
      refreshText((version) => version + 1);
      return true;
    },
    [
      currentText,
      isPluginCommand,
      sendMessage,
      recipientId,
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
      clearCompletions,
    ],
  );

  const handleKeyDown = (event: ComposerKey, submit = () => void send()) => {
    if (isImeKeyEvent(event, composing.current, compositionEndedAt.current)) return;
    if (
      command &&
      complete(event, { ...command, index: cmdIdx }, filteredCmds, setCommand, ({ name }) =>
        applyCommand(name),
      )
    )
      return;
    if (
      mention &&
      complete(event, { ...mention, index: mentionIdx }, mentionAgents, setMention, applyMention)
    )
      return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  return {
    text,
    hasInput,
    hasAgents,
    attachTextarea,
    textareaRef,
    currentText,
    changeText,
    setText,
    sendingLabel,
    canSend,
    send,
    quoteMessage,
    quotedMsg,
    removeQuote,
    pendingImages,
    restoringImages,
    canAttach: !!activeWs && hasAgents,
    addImages,
    pasteImages,
    removePendingImage,
    askAbout,
    askPdf,
    askLead,
    mentionQuery: mention?.query ?? null,
    mentionIdx,
    mentionAgents,
    applyMention,
    recipientId,
    recipient,
    removeRecipient: () => {
      selectRecipient();
      textareaRef.current?.focus();
    },
    cmdQuery: command?.query ?? null,
    cmdIdx,
    filteredCmds,
    applyCommand,
    messageAgent,
    startComposition,
    endComposition,
    handleKeyDown,
    targetAgent,
    targetBusy,
    othersRunning,
    stopTarget: () => activeWs && targetAgent && interrupt(activeWs.id, targetAgent.id),
    stopAll: () => activeWs && interrupt(activeWs.id),
    setModel: (model: string) =>
      activeWs && targetAgent && agentActions.onSetModel(activeWs.id, targetAgent.id, model),
    setEffort: (effort: string) =>
      activeWs && targetAgent && agentActions.onSetEffort(activeWs.id, targetAgent.id, effort),
  };
}

function complete<T>(
  event: ComposerKey,
  completion: NonNullable<Completion>,
  matches: T[],
  update: (completion: Completion) => void,
  apply: (candidate: T) => void,
) {
  if (matches.length === 0) return false;
  switch (event.key) {
    case "ArrowDown":
    case "ArrowUp": {
      const direction = event.key === "ArrowDown" ? 1 : -1;
      update({
        ...completion,
        index: (completion.index + direction + matches.length) % matches.length,
      });
      break;
    }
    case "Enter":
    case "Tab": {
      const candidate = matches[completion.index];
      if (candidate) apply(candidate);
      break;
    }
    case "Escape":
      update(null);
      break;
    default:
      return false;
  }
  event.preventDefault();
  return true;
}
