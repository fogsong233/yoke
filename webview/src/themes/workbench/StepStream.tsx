import { useContext, useEffect, useState, type ReactNode } from "react";
import { splitEvents, timelineBlocks } from "../../chat/events";
import { FileOpenContext, fileTarget, linkFileRef } from "../../chat/fileRef";
import { CodeBlock, MdBlock, StreamingMdBlock } from "../../chat/markdown";
import { BannerItem, PanelActionItem, chipLabelFor } from "../../chat/messages";
import { formatDuration, formatRunTime, formatTokens } from "../../format";
import { FileIcon } from "../../panels/Icon";
import { toolNameOf, toolSummary } from "../../state/stream";
import type { StreamEvent } from "../../state/useServer";
import { WbIcon } from "./icons";

type LiveThought = { text: string; since?: number };
type StepProps = {
  events: StreamEvent[];
  running: boolean;
  live?: LiveThought;
  onLoadDetails?: () => void;
  onLoadEvents: (taskId: string) => void;
  onCancel?: (taskId: string) => void;
};

export function StepStream({
  events,
  live,
  running,
  onLoadDetails,
  onLoadEvents,
  onCancel,
}: StepProps) {
  const blocks = timelineBlocks(events);
  const last = blocks.length - 1;
  return (
    <div className="wb-step-stream">
      {blocks.map((block, index) => {
        switch (block.kind) {
          case "banner":
            return (
              <BannerItem key={`notice-${index}`} ev={block.ev} onLoadDetails={onLoadDetails} />
            );
          case "action":
            return (
              <PanelActionItem
                key={`action-${index}`}
                ev={block.ev}
                action={block.action}
                onLoadDetails={onLoadDetails}
              />
            );
          case "subagent":
            return (
              <SubagentStep
                key={block.ev.subagent?.taskId ?? index}
                event={block.ev}
                onLoadDetails={onLoadDetails}
                onLoadEvents={onLoadEvents}
                onCancel={onCancel}
              />
            );
          case "steps":
            return (
              <OrdinarySteps
                key={index}
                events={block.events}
                running={running}
                live={index === last ? live : undefined}
                onLoadDetails={onLoadDetails}
              />
            );
        }
      })}
      {live && blocks[last]?.kind !== "steps" && (
        <OrdinarySteps
          key={blocks.length}
          events={[]}
          running={running}
          live={live}
          onLoadDetails={onLoadDetails}
        />
      )}
    </div>
  );
}

type RunProps = Pick<StepProps, "events" | "running" | "live" | "onLoadDetails">;

function OrdinarySteps({ events, running, live, onLoadDetails }: RunProps) {
  const rows: ReactNode[] = [];
  let start = 0;
  function actions(end: number) {
    if (start === end) return;
    rows.push(
      <ActionSteps
        key={start}
        events={events.slice(start, end)}
        running={running}
        onLoadDetails={onLoadDetails}
      />,
    );
  }
  events.forEach((event, index) => {
    if (event.kind !== "thinking" && event.kind !== "text") return;
    actions(index);
    rows.push(
      event.kind === "thinking" ? (
        <Thought key={index} event={event} onLoadDetails={onLoadDetails} />
      ) : (
        <div className="wb-subagent-text" key={index}>
          <MdBlock>{event.content}</MdBlock>
        </div>
      ),
    );
    start = index + 1;
  });
  actions(events.length);
  if (live) rows.push(<Thought key={events.length} live={live} />);
  return <>{rows}</>;
}

export function useElapsed(since?: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since == null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return since == null ? 0 : Math.max(0, Math.floor((now - since) / 1000));
}

function Thought({
  event,
  live,
  onLoadDetails,
}: {
  event?: StreamEvent;
  live?: LiveThought;
  onLoadDetails?: () => void;
}) {
  const [toggled, setToggled] = useState<boolean>();
  const elapsed = useElapsed(live?.since);
  const text = live?.text ?? event?.content ?? "";
  const partial = (event?.contentLength ?? 0) > text.length;
  const open = toggled ?? !!live;
  const label = live
    ? `Thinking…${elapsed ? ` · ${elapsed}s` : ""}`
    : event?.durationMs != null
      ? `Thought for ${formatDuration(event.durationMs)}`
      : "Thought";
  return (
    <div className="wb-thought" data-live={!!live}>
      <button
        type="button"
        className="wb-thought-toggle"
        aria-expanded={open}
        title={event?.tokens ? `${formatTokens(event.tokens)} thinking tokens` : undefined}
        onClick={() => {
          if (!open && partial) onLoadDetails?.();
          setToggled(!open);
        }}
      >
        <WbIcon name="spark" size={14} />
        <span>{label}</span>
        <WbIcon name={open ? "chevronDown" : "chevron"} size={12} />
      </button>
      {open && (text || partial) && (
        <div className="wb-thought-body">
          {text && (live ? <StreamingMdBlock>{text}</StreamingMdBlock> : <MdBlock>{text}</MdBlock>)}
          {partial && (
            <span className="wb-step-loading" role="status">
              Loading thought…
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function ActionSteps({ events, running, onLoadDetails }: Omit<RunProps, "live">) {
  const [open, setOpen] = useState(true);
  return (
    <div className="wb-action-steps">
      {events.length > 1 && (
        <button
          type="button"
          className="wb-steps-toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <WbIcon name={open ? "chevronDown" : "chevron"} size={12} /> {events.length} steps
        </button>
      )}
      <div hidden={!open && events.length > 1}>
        {events.map((event, index) => (
          <ToolStep
            key={event.toolUseId ?? index}
            event={event}
            running={running}
            onLoadDetails={onLoadDetails}
          />
        ))}
      </div>
    </div>
  );
}

const TOOLS: Record<string, { icon: string; label?: string; file?: true }> = {
  Bash: { icon: "terminal", label: "Run" },
  Shell: { icon: "terminal", label: "Run" },
  Read: { icon: "files", file: true },
  ViewImage: { icon: "files", label: "View image", file: true },
  Edit: { icon: "edit", file: true },
  MultiEdit: { icon: "edit", file: true },
  Write: { icon: "edit", file: true },
  Delete: { icon: "edit", file: true },
  update_steps: { icon: "check", label: "Plan" },
  Todos: { icon: "check", label: "Plan" },
  TodoWrite: { icon: "check", label: "Plan" },
  ScheduleWakeup: { icon: "tasks", label: "Wake-up" },
};

function fileReference(event: StreamEvent) {
  const head = event.content.split("\n", 1)[0].replace(/^\*\*[^*]+\*\*\s*/, "");
  const match = /^`([^`]+)`(:\d+(?:-\d+)?)?/.exec(head);
  const ref = match ? `${match[1]}${match[2] ?? ""}` : event.toolInput?.file_path;
  return ref && !ref.endsWith("…")
    ? linkFileRef(
        ref
          .replaceAll("%", "%25")
          .replaceAll("?", "%3F")
          .replace(/#(?!L?\d+(?:-L?\d+)?$)/g, "%23"),
      )
    : null;
}

function diffCounts(markdown: string) {
  const diff = /(?:^|\n)(`{3,}|~{3,})diff[^\n]*\n([\s\S]*?)\n\1(?=\s|$)/.exec(markdown)?.[2];
  if (!diff) return;
  const lines = diff.split("\n");
  return {
    added: lines.filter((line) => line.startsWith("+") && !line.startsWith("+++ ")).length,
    removed: lines.filter((line) => line.startsWith("-") && !line.startsWith("--- ")).length,
  };
}

function ToolStep({
  event,
  running,
  onLoadDetails,
}: {
  event: StreamEvent;
  running: boolean;
  onLoadDetails?: () => void;
}) {
  const openFile = useContext(FileOpenContext);
  const [open, setOpen] = useState(false);
  const isTool = event.kind === "tool_use";
  const isResult = event.kind === "tool_result";
  const name = isTool ? (toolNameOf(event) ?? "Tool") : isResult ? "Result" : event.kind;
  const tool = TOOLS[name];
  const label = tool?.label ?? chipLabelFor(name, true);
  const icon = tool?.icon ?? (name.startsWith("mcp__") ? "layers" : "files");
  const ref = tool?.file || event.toolInput?.file_path ? fileReference(event) : null;
  const summary = isTool ? toolSummary(event) : "";
  const moreBody = event.content.indexOf("\n");
  const body = !isTool
    ? event.content
    : moreBody >= 0
      ? event.content.slice(moreBody + 1).trimStart()
      : "";
  const command =
    tool?.icon === "terminal" ? /^(?:`{3,}|~{3,})[^\n]*\n([^\n]+)/.exec(body)?.[1] : undefined;
  const target = summary || command || "";
  const result = isResult ? event.content : event.toolResult;
  const hasDetails =
    (event.contentLength ?? event.bodyLength ?? 0) > event.content.length ||
    (event.resultLength ?? 0) > (result?.length ?? 0);
  const expandable = !!body || result != null || hasDetails;
  const active =
    running &&
    isTool &&
    event.durationMs == null &&
    event.toolResult == null &&
    event.resultLength == null;
  const elapsed = useElapsed(active ? event.startedAt : undefined);
  const failed = !!(event.isError || event.toolResultIsError);
  const counts =
    tool?.icon === "edit"
      ? (diffCounts(event.toolResultIsMarkdown ? (result ?? "") : body) ?? diffCounts(body))
      : undefined;
  const row = (
    <>
      <WbIcon name={icon} size={14} />
      <span className="wb-step-verb">{label}</span>
      {(!ref || !openFile) && target && (
        <code className="wb-step-target wb-stream-clip">{target}</code>
      )}
    </>
  );
  return (
    <div className="wb-step" data-failed={failed}>
      <div className="wb-step-line">
        {expandable ? (
          <button
            type="button"
            className="wb-step-label"
            aria-label={`${label} details${target ? ` · ${target}` : ""}`}
            aria-expanded={open}
            onClick={() => {
              if (!open && hasDetails) onLoadDetails?.();
              setOpen(!open);
            }}
          >
            {row}
          </button>
        ) : (
          <span className="wb-step-label">{row}</span>
        )}
        {ref && openFile && (
          <button type="button" className="wb-step-file" title={ref} onClick={() => openFile(ref)}>
            <FileIcon name={fileTarget(ref).path} /> <code className="wb-stream-clip">{ref}</code>
          </button>
        )}
        <span className="wb-step-meta">
          {!!counts?.added && <span className="wb-diff-added">+{counts.added}</span>}
          {!!counts?.removed && <span className="wb-diff-removed">−{counts.removed}</span>}
          {failed && <span className="wb-diff-removed">Failed</span>}
          {event.durationMs != null
            ? formatRunTime(event.durationMs)
            : active
              ? elapsed
                ? `${elapsed}s`
                : "running…"
              : null}
        </span>
      </div>
      {open && (
        <div className="wb-step-detail">
          {!isResult && body && <MdBlock>{body}</MdBlock>}
          {result &&
            ((isResult ? event.isMarkdown : event.toolResultIsMarkdown) ? (
              <MdBlock>{result}</MdBlock>
            ) : (
              <CodeBlock>
                <code>{result}</code>
              </CodeBlock>
            ))}
          {result === "" && !hasDetails && !body && <span>No output</span>}
          {hasDetails && (
            <span role="status" className="wb-step-loading">
              Loading details…
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function SubagentStep({
  event,
  onLoadEvents,
  onLoadDetails,
  onCancel,
}: Omit<StepProps, "events" | "live" | "running"> & { event: StreamEvent }) {
  const [open, setOpen] = useState(false);
  const agent = event.subagent;
  const events = agent?.events;
  const taskId = agent?.taskId;
  const needsEvents = (agent?.eventCount ?? 0) > (events?.length ?? 0);
  useEffect(() => {
    if (open && needsEvents && taskId) onLoadEvents(taskId);
  }, [open, needsEvents, taskId, onLoadEvents]);
  if (!agent) return null;
  const running =
    event.kind !== "subagent_done" &&
    !["completed", "failed", "stopped"].includes(agent.status ?? "running");
  const background = agent.taskType && agent.taskType !== "local_agent";
  const label = background ? (agent.agentType ?? "Background task") : "Subagent";
  const target =
    agent.description || (agent.lastTool ? `using ${agent.lastTool}` : agent.agentType);
  const usage = agent.usage;
  const time = agent.durationMs ?? (running ? undefined : usage?.durationMs);
  const missingDetails =
    (!agent.prompt && agent.hasPrompt) || (!agent.summary && !!agent.summaryLength);
  const count = open && events?.length ? splitEvents(events).regular.length : agent.eventCount;
  return (
    <div className="wb-step" data-failed={agent.status === "failed"}>
      <div className="wb-step-line">
        <button
          type="button"
          className="wb-step-label"
          aria-expanded={open}
          aria-label={`${label}${target ? ` · ${target}` : ""}`}
          onClick={() => {
            if (!open) onLoadDetails?.();
            setOpen(!open);
          }}
        >
          <WbIcon name={background ? "terminal" : "layers"} size={14} />
          <span className="wb-step-verb">{label}</span>
          <code className="wb-step-target wb-stream-clip" title={target}>
            {!background && agent.agentType && `${agent.agentType} — `}
            {target}
          </code>
        </button>
        <span className="wb-step-meta">
          {usage
            ? `${formatTokens(usage.totalTokens)} tokens · ${usage.toolUses} tools`
            : count
              ? `${count} events`
              : null}
          {time != null && formatRunTime(time)}
          {running ? "running…" : agent.status !== "completed" && agent.status}
        </span>
        {running && onCancel && (
          <button
            className="wb-mini-action"
            type="button"
            title="Cancel subagent"
            aria-label="Cancel subagent"
            onClick={() => onCancel(agent.taskId)}
          >
            <WbIcon name="stop" size={14} />
          </button>
        )}
      </div>
      {open && (
        <div className="wb-subagent-detail">
          {agent.prompt && <MdBlock>{agent.prompt}</MdBlock>}
          {events && events.length > 0 && (
            <StepStream
              events={events}
              running={running}
              onLoadDetails={onLoadDetails}
              onLoadEvents={onLoadEvents}
              onCancel={onCancel}
            />
          )}
          {agent.summary && <MdBlock>{agent.summary}</MdBlock>}
          {(missingDetails || needsEvents) && (
            <span role="status" className="wb-step-loading">
              Loading subagent details…
            </span>
          )}
          {!agent.prompt &&
            !agent.summary &&
            !events?.length &&
            !missingDetails &&
            !needsEvents && <span className="wb-step-loading">No transcript yet</span>}
        </div>
      )}
    </div>
  );
}
