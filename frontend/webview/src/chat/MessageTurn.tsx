import { t as uiText, useLocale } from "../i18n";
import { PluginMessage } from "../plugin/PluginView";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { copySelectionAsMarkdown, copyText } from "../chat/clipboard";
import { MdBlock, StreamingMdBlock } from "../chat/markdown";
import { chipLabelFor, originLabel, SystemMessageContent } from "../chat/messages";
import type { SessionController } from "../core/controllers/useSessionController";
import { formatDuration, formatTokens } from "../format";
import { toolNameOf } from "../state/stream";
import type { AgentInfo, Message, StreamEvent } from "../state/useServer";
import { AgentGlyph } from "../workspace/avatar";
import { Icon } from "../ui/icons";
import { StepStream, useElapsed } from "./Trajectory";

type TurnActions = Pick<
  SessionController,
  | "openWorkspace"
  | "requestMessage"
  | "onLoadDetails"
  | "onLoadSubagentEvents"
  | "onCancelSubagent"
  | "onCancelQueued"
> & {
  openAgent: (agentId: string) => void;
  quote: (message: Message) => void;
};

export const MessageTurn = memo(function MessageTurn({
  message,
  agents,
  modelLabel,
  actions,
  compact = false,
  highlight = false,
}: {
  message: Message;
  agents: AgentInfo[];
  modelLabel: (model: string) => string;
  actions: TurnActions;
  compact?: boolean;
  highlight?: boolean;
}) {
  useLocale();
  const { onLoadDetails, onLoadSubagentEvents, onCancelSubagent } = actions;
  const { id, agentId, kind, status, from, forwardRef } = message;
  const agent = kind === "agent" ? agents.find((entry) => entry.id === agentId) : undefined;
  const loadDetails = message.detail === "summary" ? () => onLoadDetails(id) : undefined;
  const loadEvents = useCallback(
    (taskId: string) => onLoadSubagentEvents(id, taskId),
    [id, onLoadSubagentEvents],
  );
  const cancel = agentId ? (taskId: string) => onCancelSubagent(agentId, taskId) : undefined;
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const streaming = status === "streaming";
  const events = useMemo(
    () =>
      (message.events ?? []).filter(
        (event) => !["text", "text_delta", "thinking_delta"].includes(event.kind),
      ),
    [message.events],
  );
  const segments = useMemo(
    () => (kind === "agent" ? messageSegments(message.content, events, streaming) : []),
    [kind, message.content, events, streaming],
  );
  const waitingOn =
    streaming && !agent?.activity ? [...events].reverse().find(toolStillRunning) : undefined;
  const waited = useElapsed(waitingOn?.startedAt);
  const activity =
    streaming &&
    (agent?.activity ??
      (waitingOn && waited >= 3
        ? `${chipLabelFor(toolNameOf(waitingOn) ?? uiText("tool"))} · ${formatDuration(waited * 1000)}`
        : undefined));
  const live =
    streaming && message.liveThinking != null
      ? { text: message.liveThinking, since: message.liveThinkingSince }
      : undefined;
  const time = (
    <time dateTime={new Date(message.timestamp).toISOString()}>
      {new Date(message.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
    </time>
  );
  const className = `yoke-turn yoke-${kind}-turn${highlight ? " yoke-turn-highlight" : ""}`;

  if (kind === "system") {
    return (
      <article id={`msg-${id}`} className={className}>
        {message.widget || id.startsWith("plugin:") || id.startsWith("plugin-preview:") ? (
          <PluginMessage message={message} quote={actions.quote} />
        ) : (
          <SystemMessageContent content={message.content} />
        )}
      </article>
    );
  }

  const model = message.model ?? agent?.model;
  const meta = [
    model && modelLabel(model),
    message.effort && uiText("effortValue", { effort: message.effort ?? "" }),
    message.fast && uiText("fastMode"),
    message.context?.window &&
      uiText("contextTokens", {
        used: formatTokens(message.context.tokens),
        total: formatTokens(message.context.window),
      }),
  ]
    .filter(Boolean)
    .join(" · ");
  const buttons = (message.content || message.images?.length || forwardRef) && (
    <div className="yoke-turn-actions">
      <button
        type="button"
        className="yoke-mini-action"
        title={uiText("quoteThisMessage")}
        aria-label={uiText("quoteThisMessage")}
        onClick={() => actions.quote(message)}
      >
        <Icon name="quote" size={14} />
      </button>
      {(message.content || forwardRef?.preview) && (
        <button
          type="button"
          className="yoke-mini-action"
          title={copied ? uiText("copied") : uiText("copyMessage")}
          aria-label={copied ? uiText("copied") : uiText("copyMessage")}
          onClick={() =>
            void copyText(message.content || forwardRef?.preview || "").then(setCopied)
          }
        >
          <Icon name={copied ? "check" : "copy"} size={14} />
        </button>
      )}
    </div>
  );
  const attachments = !!message.images?.length && (
    <div className="yoke-turn-images">
      {message.images.map((file, index) => (
        <a key={index} href={file.url} target="_blank" rel="noopener noreferrer">
          <img src={file.url} alt={file.name} loading="lazy" />
        </a>
      ))}
    </div>
  );
  const reference = forwardRef && (
    <button
      type="button"
      className="yoke-turn-reference"
      title={uiText("jumpToQuotedMessage")}
      onClick={() => actions.requestMessage(forwardRef.messageId)}
    >
      <Icon name="quote" size={14} />
      <AgentGlyph agent={{ name: forwardRef.fromAgent, avatar: forwardRef.fromAvatar }} size={14} />
      <strong>{forwardRef.fromAgent}</strong>
      <span className="yoke-stream-clip">{forwardRef.preview}</span>
    </button>
  );

  if (kind === "user") {
    const recipient = agents.find((entry) => entry.id === message.recipientId);
    const body = message.content;
    return (
      <article id={`msg-${id}`} className={className} onCopy={copySelectionAsMarkdown}>
        {(from || status === "queued" || status === "error") && (
          <div className="yoke-user-meta">
            {from && (
              <button
                type="button"
                className="yoke-user-origin"
                title={uiText("openThatSession")}
                onClick={() => actions.openWorkspace(from.workspaceId)}
              >
                {uiText("from2") + " "}
                {from.role === "lead" ? from.name || originLabel(from) : originLabel(from)}
              </button>
            )}
            {status === "queued" && (
              <span
                className="yoke-queue-label"
                title={message.steering ? uiText("sentIntoTheRunningTurn") : undefined}
              >
                {message.steering ? uiText("steering") : uiText("queued")}
                {!message.steering && (
                  <button
                    type="button"
                    className="yoke-mini-action"
                    aria-label={uiText("removeFromQueue")}
                    onClick={() => actions.onCancelQueued(id)}
                  >
                    <Icon name="close" size={12} />
                  </button>
                )}
              </span>
            )}
            {status === "error" && <span className="yoke-turn-error">{uiText("error")}</span>}
            {time}
          </div>
        )}
        {buttons}
        {reference}
        {attachments}
        <div className="yoke-prose">
          {recipient && <span className="yoke-address">@{recipient.name}</span>}
          {body && <MdBlock>{body}</MdBlock>}
        </div>
      </article>
    );
  }

  const liveOffset = segments.length - (segments.length > 1 && !segments.at(-1)?.text ? 2 : 1);
  const active = events.some(
    (event) =>
      toolStillRunning(event) ||
      (event.kind === "subagent_start" && event.subagent?.status === "running"),
  );
  const initialWait = !message.content && !events.length;
  return (
    <article
      id={`msg-${id}`}
      className={className}
      data-compact={compact}
      onCopy={copySelectionAsMarkdown}
    >
      <div className="yoke-agent-turn-head">
        {!compact && (
          <div className="yoke-agent-turn-who">
            {agent ? (
              <button
                type="button"
                className="yoke-agent-turn-name"
                title={uiText("inspectParameter", { arg1: agent.name })}
                data-yoke-agents-trigger=""
                onClick={() => actions.openAgent(agent.id)}
              >
                <AgentGlyph agent={agent} size={16} />
                <span className="yoke-stream-clip">{agent.name}</span>
              </button>
            ) : (
              <span className="yoke-agent-turn-name">
                <Icon name="spark" size={16} />
                {" " + uiText("agent")}
              </span>
            )}
            {meta && (
              <span
                className="yoke-agent-turn-model yoke-stream-clip"
                title={meta}
                aria-label={meta}
              >
                {model ? modelLabel(model) : meta}
              </span>
            )}
          </div>
        )}
        <div className="yoke-agent-turn-aside">
          {buttons}
          {activity && (
            <span className="yoke-turn-activity yoke-stream-clip" title={activity}>
              {activity}
            </span>
          )}
          {status === "error" && <span className="yoke-turn-error">{uiText("error")}</span>}
          {time}
        </div>
      </div>
      {reference}
      {attachments}
      {segments.map((segment, index) => (
        <div className="yoke-turn-segment" key={index}>
          {segment.text && (
            <div className="yoke-prose">
              {streaming ? (
                <StreamingMdBlock>{segment.text}</StreamingMdBlock>
              ) : (
                <MdBlock>{segment.text}</MdBlock>
              )}
            </div>
          )}
          {(segment.events.length > 0 || (live && index === liveOffset)) && (
            <StepStream
              tracePath={[message.id, index]}
              events={segment.events}
              running={streaming}
              live={index === liveOffset ? live : undefined}
              onLoadDetails={loadDetails}
              onLoadEvents={loadEvents}
              onCancel={cancel}
            />
          )}
        </div>
      ))}
      {streaming && !live && !activity && !active && (
        <WaitingIndicator
          progress={`${message.content.length}:${events.length}:${events.filter((event) => event.toolResult != null).length}`}
          immediate={initialWait}
        />
      )}
    </article>
  );
});

function toolStillRunning(event: StreamEvent) {
  return (
    event.kind === "tool_use" &&
    event.durationMs == null &&
    event.toolResult == null &&
    event.resultLength == null
  );
}

function WaitingIndicator({ progress, immediate }: { progress: string; immediate: boolean }) {
  useLocale();
  const [since, setSince] = useState(() => Date.now());
  useEffect(() => setSince(Date.now()), [progress]);
  const seconds = useElapsed(since);
  return immediate || seconds >= 5 ? (
    <div className="yoke-waiting" role="status">
      {uiText("waitingForTheModel") + " "}
      {seconds}
      {uiText("s")}
    </div>
  ) : null;
}

function messageSegments(body: string, events: StreamEvent[], streaming: boolean) {
  const segments: { text: string; events: StreamEvent[] }[] = [];
  if (!events.length) return body || streaming ? [{ text: body, events }] : segments;

  const starts = new Map<string, number>();
  for (const event of events) {
    if (event.kind === "subagent_start" && event.subagent?.taskId && event.contentOffset != null)
      starts.set(event.subagent.taskId, event.contentOffset);
  }
  const byOffset = new Map<number, StreamEvent[]>();
  let previous = 0;
  for (const event of events) {
    const task = event.subagent?.taskId;
    // Keep a task's lifecycle with its start even when its result arrived after more prose.
    const offset = (task ? starts.get(task) : undefined) ?? event.contentOffset ?? previous;
    const bucket = byOffset.get(offset);
    if (bucket) bucket.push(event);
    else byOffset.set(offset, [event]);
    previous = offset;
  }
  previous = 0;
  for (const [offset, at] of [...byOffset].sort(([a], [b]) => a - b)) {
    segments.push({ text: body.substring(previous, offset).trim(), events: at });
    previous = offset;
  }
  const trailing = body.substring(previous).trim();
  if (trailing || streaming) segments.push({ text: trailing, events: [] });
  return segments;
}
