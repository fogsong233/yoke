import { t as uiText, useLocale } from "../i18n";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { subscribeColorMode } from "../ui/colorMode";
import type { StudioProps } from "../studio/types";
import { originLabel } from "../chat/messages";
import type { ComposerController } from "../core/controllers/useComposerController";
import { shortModel } from "../format";
import { createPortal } from "react-dom";
import { AgentModel, toggleAgentPopover } from "./AgentPopover";
import { Popover } from "../ui/overlays";
import "./composer.css";
import { Icon } from "../ui/icons";

function sizeInput(input: HTMLTextAreaElement) {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}

export function Composer({ controllers, nav, server }: StudioProps) {
  useLocale();
  const { composer, session } = controllers;
  const { attachTextarea, textareaRef, text, targetAgent, pendingImages, quotedMsg } = composer;
  const ws = session.activeWs;
  const fileInput = useRef<HTMLInputElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [writing, setWriting] = useState(false);
  const [targetMenu, setTargetMenu] = useState<{
    anchor: HTMLButtonElement;
    expanded: boolean;
  } | null>(null);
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
  const expanded = Boolean(
    writing ||
    targetMenu?.expanded ||
    text ||
    pendingImages.length ||
    quotedMsg ||
    composer.recipientId ||
    composer.targetBusy ||
    composer.othersRunning ||
    composer.sendingLabel ||
    composer.restoringImages,
  );
  const submit = () => void composer.send();
  const sendLabel = composer.targetBusy ? uiText("steer") : uiText("send");

  return (
    <div className="yoke-composer-dock" hidden={session.showingSent}>
      <form
        className="yoke-composer"
        data-expanded={expanded}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setWriting(false);
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) textareaRef.current?.focus();
        }}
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
                    <code>@{agent.name || agent.id}</code>
                    <span className="yoke-stream-clip">{modelLabel(agent.model)}</span>
                  </button>
                ))}
          </div>
        )}
        {quotedMsg && (
          <div className="yoke-composer-quote">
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
          placeholder={uiText(
            composer.hasAgents ? "composerPlaceholder" : "addAnAgentToStartWriting",
          )}
          onFocus={() => setWriting(true)}
          onChange={(event) =>
            composer.changeText(event.currentTarget.value, event.currentTarget.selectionStart)
          }
          onKeyDown={(event) => {
            composer.handleKeyDown(event, submit);
            if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing)
              event.currentTarget.blur();
          }}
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
        <div
          className="yoke-composer-foot"
          onClick={(event) => {
            if (
              event.target === event.currentTarget ||
              (event.target instanceof Element &&
                event.target.classList.contains("yoke-composer-targets"))
            )
              textareaRef.current?.focus();
          }}
        >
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
              title={uiText("attachHint")}
              disabled={!composer.canAttach}
              onClick={() => fileInput.current?.click()}
            >
              <Icon name="attach" size={17} />
            </button>
            {targetAgent && (
              <button
                type="button"
                className="yoke-composer-target"
                aria-label={uiText("switchAgentModelOrReasoningEffort")}
                aria-haspopup="dialog"
                aria-expanded={!!targetMenu}
                title={[targetAgent.name, modelLabel(targetAgent.model), targetAgent.effort]
                  .filter(Boolean)
                  .join(" · ")}
                onClick={(event) =>
                  setTargetMenu(targetMenu ? null : { anchor: event.currentTarget, expanded })
                }
              >
                <span className="yoke-stream-clip">{targetAgent.name}</span>
                <span className="yoke-composer-model yoke-stream-clip">
                  {modelLabel(targetAgent.model)}
                </span>
                <Icon name="chevronDown" size={13} />
              </button>
            )}
          </div>
          <div className="yoke-composer-actions" hidden={!expanded}>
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
                role="meter"
                aria-label={uiText("contextParameterParameterTokens", {
                  arg1: context.tokens.toLocaleString(),
                  arg2: context.window.toLocaleString(),
                })}
                aria-valuenow={contextPct}
                aria-valuemin={0}
                aria-valuemax={100}
                title={uiText("contextParameterParameterTokens", {
                  arg1: context.tokens.toLocaleString(),
                  arg2: context.window.toLocaleString(),
                })}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  strokeWidth="1.6"
                  aria-hidden="true"
                >
                  <circle cx="8" cy="8" r="5.5" stroke="var(--border-strong)" />
                  <circle
                    cx="8"
                    cy="8"
                    r="5.5"
                    stroke="currentColor"
                    transform="rotate(-90 8 8)"
                    pathLength="100"
                    strokeDasharray={`${contextPct} 100`}
                  />
                </svg>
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
                className="yoke-send-action"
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
      {targetMenu &&
        targetAgent &&
        !session.showingSent &&
        createPortal(
          <Popover
            className="yoke-target-menu"
            anchor={targetMenu.anchor}
            above
            label={uiText("switchAgentModelOrReasoningEffort")}
            onClose={() => setTargetMenu(null)}
          >
            {ws.agents.map((agent) => (
              <button
                type="button"
                key={agent.id}
                aria-pressed={agent.id === targetAgent.id}
                onClick={() => {
                  composer.messageAgent(agent);
                  setTargetMenu(null);
                }}
              >
                <span className="clip">{agent.name}</span>{" "}
                <small className="yoke-stream-clip">{modelLabel(agent.model)}</small>
                {agent.id === targetAgent.id && <Icon name="check" size={14} />}
              </button>
            ))}
            <AgentModel
              agent={targetAgent}
              models={models}
              editable={
                server.connected &&
                !session.missingDevice &&
                session.device?.connected !== false &&
                ws.archivedAt == null
              }
              onModel={composer.setModel}
              onEffort={composer.setEffort}
            />
            <button
              type="button"
              onClick={() => {
                setTargetMenu(null);
                toggleAgentPopover(nav, targetAgent.id);
              }}
            >
              <Icon name="addAgent" size={15} />
              {uiText("sessionAgents")}
            </button>
          </Popover>,
          targetMenu.anchor.closest(".yoke-root") ?? document.body,
        )}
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
          className="yoke-send-action yoke-stop-action"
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
