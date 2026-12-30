import { t as uiText, useLocale } from "../i18n";
import { useCallback, useEffect, useId, useLayoutEffect, useRef } from "react";
import { subscribeColorMode } from "../ui/colorMode";
import type { StudioProps } from "../studio/types";
import { originLabel } from "../chat/messages";
import type { ComposerController } from "../core/controllers/useComposerController";
import { shortModel } from "../format";
import { AgentGlyph } from "../workspace/avatar";
import { toggleAgentPopover } from "./AgentPopover";
import { Icon } from "../ui/icons";

function sizeInput(input: HTMLTextAreaElement) {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}

export function Composer({ controllers, nav }: StudioProps) {
  useLocale();
  const { composer, session } = controllers;
  const { attachTextarea, textareaRef, text, targetAgent, pendingImages, quotedMsg } = composer;
  const ws = session.activeWs;
  const fileInput = useRef<HTMLInputElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const listId = useId();
  const attach = useCallback(
    (input: HTMLTextAreaElement | null) => {
      const release = attachTextarea(input);
      if (input) sizeInput(input);
      return release;
    },
    [attachTextarea],
  );
  useLayoutEffect(() => {
    if (!session.showingSent && textareaRef.current) sizeInput(textareaRef.current);
  }, [text, session.showingSent, textareaRef]);
  useEffect(() => {
    const input = textareaRef.current;
    if (!input || session.showingSent) return;
    const unsubscribe = subscribeColorMode(() => sizeInput(input));
    let width = input.clientWidth;
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if (width === input.clientWidth) return;
            width = input.clientWidth;
            sizeInput(input);
          });
    observer?.observe(input);
    return () => {
      unsubscribe();
      observer?.disconnect();
    };
  }, [attach, session.showingSent, textareaRef]);

  const commands = composer.cmdQuery != null ? composer.filteredCmds : [];
  const mentions = composer.mentionQuery != null ? composer.mentionAgents : [];
  const showCommands = commands.length > 0;
  const showList = showCommands || mentions.length > 0;
  const activeOption = showCommands ? composer.cmdIdx : composer.mentionIdx;
  useEffect(() => {
    if (showList)
      popup.current
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView?.({ block: "nearest" });
  }, [showList, activeOption]);
  if (!ws) return null;

  const models = session.conversationModels;
  const modelLabel = (id: string) =>
    models.find((model) => model.id === id)?.label ?? shortModel(id);
  const quoteAgent = quotedMsg && ws.agents.find((agent) => agent.id === quotedMsg.agentId);
  const context = targetAgent?.context;
  const contextPct =
    context && context.window > 0
      ? Math.min(100, Math.round((context.tokens / context.window) * 100))
      : null;
  const submit = () => void composer.send();
  const sendLabel = composer.targetBusy ? uiText("steer") : uiText("send");

  return (
    <div className="yoke-composer-dock" hidden={session.showingSent}>
      <form
        className="yoke-composer"
        onSubmit={(event) => {
          event.preventDefault();
          if (composer.canSend) submit();
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          if (composer.canAttach) composer.addImages(Array.from(event.dataTransfer.files));
        }}
      >
        {showList && (
          <div
            className="yoke-completions"
            id={listId}
            ref={popup}
            role="listbox"
            aria-label={showCommands ? uiText("commands") : uiText("agents")}
          >
            {showCommands
              ? commands.map((cmd, i) => (
                  <button
                    type="button"
                    role="option"
                    id={`${listId}-${i}`}
                    key={cmd.name}
                    aria-selected={i === activeOption}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => composer.applyCommand(cmd.name)}
                  >
                    <code>/{cmd.name}</code>
                    {cmd.argumentHint && (
                      <code className="yoke-completion-hint">{cmd.argumentHint}</code>
                    )}
                    <span className="yoke-stream-clip">{cmd.description}</span>
                  </button>
                ))
              : mentions.map((agent, i) => (
                  <button
                    type="button"
                    role="option"
                    id={`${listId}-${i}`}
                    key={agent.id}
                    aria-selected={i === activeOption}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => composer.applyMention(agent)}
                  >
                    <AgentGlyph agent={agent} size={14} />
                    <code>@{agent.name || agent.id}</code>
                    <span className="yoke-stream-clip">{modelLabel(agent.model)}</span>
                  </button>
                ))}
          </div>
        )}
        {quotedMsg && (
          <div className="yoke-composer-quote">
            {quoteAgent && <AgentGlyph agent={quoteAgent} size={14} />}
            <span className="yoke-stream-clip">
              {uiText("replyingTo")}{" "}
              <strong>
                {quoteAgent?.name ??
                  (quotedMsg.from ? originLabel(quotedMsg.from) : uiText("user"))}
              </strong>{" "}
              · {quotedMsg.content}
            </span>
            <button
              type="button"
              className="yoke-mini-action"
              aria-label={uiText("removeQuote")}
              onClick={composer.removeQuote}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        {pendingImages.length > 0 && (
          <div className="yoke-composer-images">
            {pendingImages.map(({ preview, file }, i) => (
              <div className="yoke-pending-image" key={preview}>
                <img src={preview} alt={file.name} />
                <button
                  type="button"
                  className="yoke-mini-action"
                  aria-label={uiText("removeParameter", { arg1: file.name })}
                  onClick={() => composer.removePendingImage(i)}
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        {composer.recipientId && (
          <button
            type="button"
            className="yoke-recipient"
            aria-label={uiText("removeRecipientParameter", {
              arg1: composer.recipient?.name ?? composer.recipientId,
            })}
            onClick={composer.removeRecipient}
          >
            {composer.recipient && <AgentGlyph agent={composer.recipient} size={15} />}
            <span>@{composer.recipient?.name ?? uiText("unavailableAgent")}</span>
            <Icon name="close" size={13} />
          </button>
        )}
        <textarea
          ref={attach}
          rows={1}
          name="chat-message"
          aria-label={uiText("message")}
          aria-autocomplete="list"
          aria-controls={showList ? listId : undefined}
          aria-activedescendant={showList ? `${listId}-${activeOption}` : undefined}
          disabled={!composer.hasAgents}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={
            targetAgent
              ? uiText("askParameterCommandsMention", { arg1: targetAgent.name })
              : uiText("addAnAgentToStartWriting")
          }
          onChange={(event) =>
            composer.changeText(event.currentTarget.value, event.currentTarget.selectionStart)
          }
          onKeyDown={(event) => composer.handleKeyDown(event, submit)}
          onCompositionStart={composer.startComposition}
          onCompositionEnd={(event) =>
            composer.endComposition(
              event.currentTarget.value,
              event.currentTarget.selectionStart,
              event.timeStamp,
            )
          }
          onPaste={(event) => {
            if (composer.pasteImages(event.clipboardData)) event.preventDefault();
          }}
        />
        <div className="yoke-composer-foot">
          <div className="yoke-composer-targets">
            <input
              type="file"
              hidden
              ref={fileInput}
              accept="image/*"
              multiple
              onChange={(event) => {
                composer.addImages(Array.from(event.currentTarget.files ?? []));
                event.currentTarget.value = "";
              }}
            />
            <button
              type="button"
              className="yoke-mini-action"
              aria-label={uiText("attachImage")}
              title={uiText("attachImage")}
              disabled={!composer.canAttach}
              onClick={() => fileInput.current?.click()}
            >
              <Icon name="plus" size={16} />
            </button>
            {targetAgent && (
              <button
                type="button"
                className="yoke-composer-target"
                data-yoke-agents-trigger=""
                aria-label={uiText("switchAgentModelOrReasoningEffort")}
                aria-haspopup="dialog"
                aria-expanded={session.agentsOpen && session.selectedAgentId === targetAgent.id}
                title={uiText("switchAgentModelOrReasoningEffort")}
                onClick={() => toggleAgentPopover(nav, targetAgent.id)}
              >
                <AgentGlyph agent={targetAgent} size={14} />
                <span className="yoke-stream-clip">{targetAgent.name}</span>
                <span className="yoke-composer-model yoke-stream-clip">
                  {modelLabel(targetAgent.model)}
                  {targetAgent.effort && uiText("parameter", { arg1: targetAgent.effort })}
                </span>
                <Icon name="chevronDown" size={13} />
              </button>
            )}
          </div>
          <div className="yoke-composer-actions">
            {composer.sendingLabel && (
              <span
                className="yoke-send-status yoke-stream-clip"
                role="status"
                title={composer.sendingLabel}
              >
                {composer.sendingLabel}
              </span>
            )}
            {!composer.sendingLabel && composer.restoringImages && (
              <span
                className="yoke-send-status yoke-stream-clip"
                role="status"
                title={uiText("restoringAttachments")}
              >
                {uiText("restoringAttachments")}
              </span>
            )}
            {context && contextPct != null && (
              <span
                className="yoke-composer-context"
                title={uiText("contextParameterParameterTokens", {
                  arg1: context.tokens.toLocaleString(),
                  arg2: context.window.toLocaleString(),
                })}
              >
                {contextPct}%
              </span>
            )}
            <ComposerStops composer={composer} />
            {composer.targetBusy && (composer.canSend || composer.sendingLabel) && (
              <button
                type="button"
                className="yoke-head-action yoke-queue-action"
                aria-label={uiText("queue")}
                title={uiText("queueForParameterAfterCurrentTurn", {
                  arg1: targetAgent?.name ?? "agent",
                })}
                disabled={!composer.canSend}
                onClick={() => void composer.send("queue")}
              >
                <Icon name="tasks" size={13} />
                <span>{uiText("queue")}</span>
              </button>
            )}
            {(!composer.targetBusy || composer.canSend || composer.sendingLabel) && (
              <button
                type="submit"
                className="yoke-send-circle"
                aria-label={sendLabel}
                aria-busy={!!composer.sendingLabel}
                title={
                  composer.targetBusy
                    ? uiText("steerParameterNowEnter", { arg1: targetAgent?.name ?? "agent" })
                    : uiText("sendEnter")
                }
                disabled={!composer.canSend}
              >
                <Icon name="send" size={15} />
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}

export function ComposerStops({ composer }: { composer: ComposerController }) {
  useLocale();
  return (
    <>
      {composer.othersRunning && (
        <button
          type="button"
          className="yoke-head-action"
          aria-label={uiText("stopAll")}
          title={uiText("interruptAllRunningTurns")}
          onClick={composer.stopAll}
        >
          {uiText("stopAll")}
        </button>
      )}
      {composer.targetBusy && composer.targetAgent && (
        <button
          type="button"
          className="yoke-send-circle yoke-stop-circle"
          aria-label={uiText("stopParameter", { arg1: composer.targetAgent.name })}
          title={uiText("interruptParameterSTurn", { arg1: composer.targetAgent.name })}
          onClick={composer.stopTarget}
        >
          <Icon name="stop" size={15} />
        </button>
      )}
    </>
  );
}
