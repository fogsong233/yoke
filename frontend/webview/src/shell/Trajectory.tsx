import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { timelineBlocks } from "../chat/events";
import { FileOpenContext, fileTarget, linkFileRef } from "../chat/fileRef";
import { CopyButton, MdBlock, StreamingMdBlock } from "../chat/markdown";
import { BannerItem, PanelActionItem } from "../chat/messages";
import { formatRunTime, formatTokens } from "../format";
import { CodeView, languageFor } from "../panels/FilesPanel";
import { toolNameOf, toolSummary } from "../state/stream";
import type { StreamEvent } from "../state/useServer";
import { TraceOpenContext } from "./traceContext";
import { ShellIcon } from "./icons";
import "./trajectory.css";

type LiveThought = { text: string; since?: number };
type StepProps = {
  tracePath: readonly (string | number)[];
  events: StreamEvent[];
  running: boolean;
  live?: LiveThought;
  onLoadDetails?: () => void;
  onLoadEvents: (taskId: string) => void;
  onCancel?: (taskId: string) => void;
};

const stepLabels = {
  thought: { verb: "Thought", icon: "spark", count: ["thought", "thoughts"] },
  search: { verb: "Searched", icon: "search", count: ["search", "searches"] },
  read: { verb: "Read", icon: "files", count: ["read", "reads"] },
  edit: { verb: "Edited", icon: "edit", count: ["edit", "edits"] },
  run: { verb: "Ran", icon: "terminal", count: ["run", "runs"] },
  call: { verb: "Called", icon: "tool", count: ["tool call", "tool calls"] },
  subagent: { verb: "Called", icon: "layers", count: ["subagent", "subagents"] },
} as const;

type Kind = keyof typeof stepLabels;
type Step = {
  id: string;
  kind: Kind;
  event?: StreamEvent;
  action?: string;
  live?: LiveThought;
};
type Section = { steps: Step[] } | { event: StreamEvent; text?: boolean };
type Details = Omit<StepProps, "events" | "live">;
const inlineLines = 10;
const shellTools =
  /^(?:bash|shell|exec|exec_command|shell_command|run|run_command|run_terminal_cmd)$/i;
const searchTools =
  /^(?:grep|glob|rg|search|websearch|web_search|filesearch|find|listfiles|list_files)$/i;
const readTools = /^(?:read|read_file|viewimage|view_file)$/i;
const editTools =
  /^(?:edit|multiedit|write|delete|apply_patch|create_file|edit_file|write_file|replace_file_content)$/i;

function kindOf(event: StreamEvent): Kind {
  if (event.kind === "thinking" || event.kind === "thinking_tokens") return "thought";
  const name = toolNameOf(event) ?? "";
  if (shellTools.test(name)) return "run";
  if (searchTools.test(name)) return "search";
  if (readTools.test(name)) return "read";
  if (editTools.test(name)) return "edit";
  return "call";
}

function sections(events: StreamEvent[], live?: LiveThought): Section[] {
  const result: Section[] = [];
  let steps: Step[] = [];
  function flush() {
    if (!steps.length) return;
    result.push({ steps });
    steps = [];
  }
  for (const block of timelineBlocks(events)) {
    switch (block.kind) {
      case "banner":
        flush();
        result.push({ event: block.ev });
        break;
      case "action":
        steps.push({
          id: block.ev.toolUseId ?? String(steps.length),
          kind: "call",
          event: block.ev,
          action: block.action,
        });
        break;
      case "subagent":
        steps.push({
          id: `subagent:${block.ev.subagent?.taskId}`,
          kind: "subagent",
          event: block.ev,
        });
        break;
      case "steps":
        for (const event of block.events) {
          if (event.kind === "text") {
            flush();
            result.push({ event, text: true });
          } else if (!["text_delta", "thinking_delta"].includes(event.kind)) {
            steps.push({
              id: `step:${event.toolUseId ?? steps.length}`,
              kind: kindOf(event),
              event,
            });
          }
        }
        break;
    }
  }
  if (live) steps.push({ id: "live", kind: "thought", live });
  flush();
  return result;
}

export function StepStream({ events, live, tracePath, ...props }: StepProps) {
  const groups = useMemo(() => sections(events, live), [events, live]);
  return (
    <div className="yoke-step-stream">
      {groups.map((group, index) =>
        "steps" in group ? (
          <Trajectory
            key={index}
            steps={group.steps}
            tracePath={[...tracePath, index]}
            {...props}
          />
        ) : group.text ? (
          <div className="trajectory-prose" key={index}>
            <MdBlock>{group.event.content}</MdBlock>
          </div>
        ) : (
          <BannerItem key={index} ev={group.event} onLoadDetails={props.onLoadDetails} />
        ),
      )}
    </div>
  );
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

function duration(step: Step) {
  const event = step.event;
  return event?.subagent?.durationMs ?? event?.subagent?.usage?.durationMs ?? event?.durationMs;
}

function measuredWork(steps: Step[]) {
  const measured = steps.flatMap((step) => {
    const ms = duration(step);
    return ms === undefined ? [] : [{ ms, start: step.event?.startedAt }];
  });
  if (!measured.length) return undefined;
  const timed = measured
    .flatMap(({ ms, start }) => (start === undefined ? [] : [{ start, end: start + ms }]))
    .sort((a, b) => a.start - b.start);
  let total = measured.reduce((sum, { ms, start }) => sum + (start === undefined ? ms : 0), 0);
  let end = -Infinity;
  for (const interval of timed) {
    total += Math.max(0, interval.end - Math.max(end, interval.start));
    end = Math.max(end, interval.end);
  }
  return total;
}

function Trajectory({ steps, onLoadDetails, ...props }: Details & { steps: Step[] }) {
  const [expanded, setExpanded] = useState<boolean>();
  const [openSteps, setOpenSteps] = useState<Record<string, boolean>>({});
  const live = steps.some((step) => !!step.live);
  const open = expanded ?? live;
  const isOpen = (step: Step) => openSteps[step.id] ?? !!step.live;
  const allOpen = open && steps.every(isOpen);
  const counts = Object.keys(stepLabels).flatMap((key) => {
    const kind = key as Kind;
    const count = steps.filter((step) => step.kind === kind).length;
    return count ? [`${count} ${stepLabels[kind].count[count === 1 ? 0 : 1]}`] : [];
  });
  const ms = measuredWork(steps);
  const elapsed = ms === undefined ? undefined : `${(ms / 1000).toFixed(1)}s`;
  function reveal(step: Step) {
    const event = step.event;
    if (
      event &&
      ((event.contentLength ?? event.bodyLength ?? 0) > event.content.length ||
        (event.resultLength ?? 0) > (event.toolResult?.length ?? 0) ||
        event.subagent?.hasPrompt ||
        event.subagent?.summaryLength)
    )
      onLoadDetails?.();
  }
  return (
    <div className="trajectory">
      <div className="trajectory-head">
        <button
          type="button"
          aria-expanded={open}
          className="trajectory-summary"
          onClick={() => setExpanded(!open)}
        >
          <ShellIcon name={open ? "chevronDown" : "chevron"} size={12} />
          <span className="trajectory-work">
            {live ? "Working…" : elapsed ? `Worked for ${elapsed}` : "Work details"}
          </span>
          <span className="trajectory-count">
            · {steps.length} {steps.length === 1 ? "step" : "steps"}
            <span className="trajectory-breakdown"> · {counts.join(" · ")}</span>
          </span>
        </button>
        <button
          type="button"
          className="shell-action"
          onClick={() => {
            setExpanded(!allOpen);
            setOpenSteps(Object.fromEntries(steps.map((step) => [step.id, !allOpen])));
            if (!allOpen) for (const step of steps) reveal(step);
          }}
        >
          {allOpen ? "Collapse all" : "Expand all"}
        </button>
      </div>
      {open && (
        <div className="trajectory-list">
          {steps.map((step) => (
            <TrajectoryRow
              key={step.id}
              step={step}
              open={isOpen(step)}
              onToggle={() => {
                if (!isOpen(step)) reveal(step);
                setOpenSteps((current) => ({ ...current, [step.id]: !isOpen(step) }));
              }}
              {...props}
              onLoadDetails={onLoadDetails}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function fencedText(text: string, language?: string) {
  const match = /(?:^|\n)(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\n\1(?=\s|$)/.exec(text);
  return match && (!language || match[2].trim().split(/\s+/)[0] === language)
    ? match[3]
    : undefined;
}

function fileReference(event: StreamEvent) {
  const first = event.content.split("\n", 1)[0].replace(/^\*\*[^*]+\*\*\s*/, "");
  const match = /^`([^`]+)`(:\d+(?:-\d+)?)?/.exec(first);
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

function patchOf(event: StreamEvent, body: string, result: string) {
  const fenced = fencedText(result, "diff") ?? fencedText(body, "diff");
  if (fenced !== undefined) return fenced;
  if (/^@@ -\d/m.test(result)) return result;
  const old = event.toolInput?.old_string;
  const next = event.toolInput?.new_string;
  if (old === undefined && next === undefined) return undefined;
  return [
    ...(old ? old.split("\n").map((line) => "-" + line) : []),
    ...(next ? next.split("\n").map((line) => "+" + line) : []),
  ].join("\n");
}

function plainOutput(value: string, markdown: boolean) {
  return markdown && /^(?:`{3,}|~{3,})/.test(value.trimStart())
    ? (fencedText(value) ?? value)
    : value;
}

function TrajectoryRow({
  step,
  open,
  onToggle,
  tracePath,
  running,
  onCancel,
  onLoadEvents,
  onLoadDetails,
}: Details & { step: Step; open: boolean; onToggle: () => void }) {
  const { kind, event, live, action } = step;
  const info = stepLabels[kind];
  const stepPath = [...tracePath, step.id];
  const openFile = useContext(FileOpenContext);
  const openTrace = useContext(TraceOpenContext);
  const agent = event?.subagent;
  const name = event && toolNameOf(event);
  const first = event ? toolSummary(event) : "";
  const body =
    event?.kind === "tool_use"
      ? event.content.slice(event.content.indexOf("\n") + 1).trimStart()
      : "";
  const input = event?.kind === "tool_use" && event.content.includes("\n") ? body : "";
  const hasOutput = event?.toolResult != null || event?.kind === "tool_result";
  const result = event?.toolResult ?? (event?.kind === "tool_result" ? event.content : "");
  const output = plainOutput(
    result,
    !!(event?.toolResultIsMarkdown || (event?.kind === "tool_result" && event.isMarkdown)),
  );
  const command = kind === "run" ? (fencedText(input) ?? first) : undefined;
  const exit =
    kind === "run"
      ? /(?:^|\s)\(?exit(?:ed with)?(?: code)?\s+(-?\d+)\)?\s*$/i.exec(output)?.[1]
      : undefined;
  const success =
    name === "Bash" &&
    fencedText(input, "bash") !== undefined &&
    hasOutput &&
    !event?.isError &&
    !event?.toolResultIsError &&
    !output.includes("Running in the background.");
  const exitCode = exit !== undefined ? Number(exit) : success ? 0 : undefined;
  const failed = !!(
    event?.isError ||
    event?.toolResultIsError ||
    agent?.status === "failed" ||
    (exitCode !== undefined && exitCode !== 0)
  );
  const partial =
    !!event &&
    ((event.contentLength ?? event.bodyLength ?? 0) > event.content.length ||
      (event.resultLength ?? 0) > result.length);
  const activeTask =
    !!agent &&
    event.kind !== "subagent_done" &&
    !["completed", "failed", "stopped"].includes(agent.status ?? "running");
  const active =
    running && event?.kind === "tool_use" && !hasOutput && !partial && event.durationMs == null;
  const age = useElapsed(live?.since ?? (active ? event?.startedAt : undefined));
  const elapsed = duration(step);
  const ref = event && (kind === "read" || kind === "edit") ? fileReference(event) : null;
  const patch = event && kind === "edit" ? patchOf(event, input, result) : undefined;
  const patchLines = patch ? patch.split("\n") : [];
  const added = patchLines.filter(
    (line) => line.startsWith("+") && !line.startsWith("+++ "),
  ).length;
  const removed = patchLines.filter(
    (line) => line.startsWith("-") && !line.startsWith("--- "),
  ).length;
  const thought = live?.text ?? event?.content ?? "";
  const label =
    kind === "thought"
      ? thought.split("\n")[0] || (live ? "Thinking…" : "Reasoning")
      : agent
        ? agent.description || agent.agentType || "Subagent"
        : command || ref || first || name || event?.kind || "";
  const status = exitCode !== undefined ? `exit ${exitCode}` : failed ? "Failed" : undefined;
  const lines = output ? output.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
  const runTrace =
    openTrace && !partial
      ? () =>
          openTrace({
            id: JSON.stringify(stepPath),
            title: kind === "run" ? command?.split(/\s+/)[0] || "Command" : name || info.verb,
            command,
            input: kind === "run" ? undefined : input,
            output,
            exitCode,
            durationMs: elapsed,
            error: failed,
          })
      : undefined;
  const [wrap, setWrap] = useState(false);

  function drawer(): ReactNode {
    if (kind === "thought")
      return (
        <div className="trajectory-prose">
          {live ? <StreamingMdBlock>{thought}</StreamingMdBlock> : <MdBlock>{thought}</MdBlock>}
        </div>
      );
    if (agent)
      return (
        <SubagentDetail
          agent={agent}
          tracePath={stepPath}
          running={activeTask}
          onLoadEvents={onLoadEvents}
          onLoadDetails={onLoadDetails}
          onCancel={onCancel}
        />
      );
    if (action && event)
      return <PanelActionItem ev={event} action={action} onLoadDetails={onLoadDetails} />;
    const title = {
      read: "Excerpt",
      edit: "Patch",
      search: "Results",
      run: "Output",
      call: "Output",
    }[kind as Exclude<Kind, "thought" | "subagent">];
    const inline = kind === "run" ? lines.slice(0, inlineLines).join("\n") : output;
    return (
      <>
        {command && (
          <pre className="trajectory-command">
            <span aria-hidden="true">$ </span>
            {command}
          </pre>
        )}
        <div className="trajectory-drawer-bar">
          <strong className="explorer-label">{title}</strong>
          {ref && openFile && (
            <button type="button" className="shell-action" onClick={() => openFile(ref)}>
              Open in stage
            </button>
          )}
          {(kind === "run" || kind === "call") && hasOutput && (
            <button
              type="button"
              className="shell-action"
              aria-pressed={wrap}
              onClick={() => setWrap(!wrap)}
            >
              Wrap
            </button>
          )}
          {(output || patch) && <CopyButton text={() => patch || output} />}
          {runTrace &&
            hasOutput &&
            lines.length <= inlineLines &&
            (kind === "run" || kind === "call") && (
              <button type="button" className="shell-action" onClick={runTrace}>
                View trace
              </button>
            )}
        </div>
        {patch ? (
          <pre className="trajectory-output trajectory-patch">
            {patchLines.map((line, index) => (
              <span
                className={
                  line.startsWith("+")
                    ? "diff-plus"
                    : line.startsWith("-")
                      ? "diff-minus"
                      : undefined
                }
                key={index}
              >
                {line + "\n"}
              </span>
            ))}
          </pre>
        ) : kind === "read" && output && ref ? (
          <CodeView
            content={output}
            lang={languageFor(fileTarget(ref).path)}
            target={{ path: ref }}
          />
        ) : kind === "search" && output ? (
          <SearchResult text={output} openFile={openFile} />
        ) : (
          inline &&
          (event?.toolResultIsMarkdown && kind !== "run" && output === result ? (
            <div className="trajectory-prose">
              <MdBlock>{inline}</MdBlock>
            </div>
          ) : (
            <pre className="trajectory-output" data-wrap={wrap}>
              {inline}
            </pre>
          ))
        )}
        {input && !command && !patch && (
          <div className="trajectory-prose">
            <MdBlock>{input}</MdBlock>
          </div>
        )}
        {hasOutput && !result && !partial && <div className="trajectory-prose">No output</div>}
        {kind === "run" && lines.length > inlineLines && (
          <div className="trajectory-drawer-bar">
            <span className="explorer-label">Showing 10 of {lines.length} lines</span>
            {runTrace && (
              <button type="button" className="shell-action" onClick={runTrace}>
                View all
              </button>
            )}
          </div>
        )}
        {kind === "call" && runTrace && hasOutput && lines.length > inlineLines && (
          <div className="trajectory-drawer-bar">
            <button type="button" className="shell-action" onClick={runTrace}>
              View all
            </button>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="trajectory-step">
      <div className="trajectory-node">
        <span>
          <ShellIcon name={info.icon} />
        </span>
      </div>
      <div className="trajectory-step-body">
        <div className="trajectory-row">
          <button
            type="button"
            className="trajectory-toggle"
            aria-label={[info.verb, label, status].filter(Boolean).join(" ")}
            aria-expanded={open}
            onClick={onToggle}
          >
            <span className="trajectory-verb">{info.verb}</span>
            <span className="trajectory-label" title={label}>
              {label}
            </span>
            {added > 0 && <span className="diff-plus">+{added}</span>}
            {removed > 0 && <span className="diff-minus">−{removed}</span>}
            {exitCode !== undefined ? (
              <span className="trace-exit" data-error={failed}>
                exit {exitCode}
              </span>
            ) : failed ? (
              <span className="trace-exit" data-error="true">
                Failed
              </span>
            ) : null}
            {elapsed !== undefined && (
              <span className="trajectory-time">{formatRunTime(elapsed)}</span>
            )}
            {(live || active || activeTask) && (
              <span className="trajectory-time">{age ? `${age}s` : "Running…"}</span>
            )}
            <ShellIcon name={open ? "chevronDown" : "chevron"} size={12} />
          </button>
          {agent && activeTask && onCancel && (
            <button
              className="shell-icon"
              type="button"
              aria-label="Cancel subagent"
              title="Cancel subagent"
              onClick={() => onCancel(agent.taskId)}
            >
              <ShellIcon name="stop" size={13} />
            </button>
          )}
        </div>
        {open && (
          <div className="trajectory-drawer">
            {drawer()}
            {partial && (
              <p className="trajectory-prose" role="status">
                Loading details…
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function SearchResult({
  text,
  openFile,
}: {
  text: string;
  openFile: ((ref: string) => void) | null;
}) {
  if (!openFile) return <pre className="trajectory-output">{text}</pre>;
  return (
    <div className="trajectory-hits">
      {text.split("\n").map((line, index) => {
        const match = /^((?:[A-Za-z]:)?[^:]+):(\d+)(?::\s*(.*))?$/.exec(line);
        return match ? (
          <button
            type="button"
            className="trajectory-hit"
            key={index}
            onClick={() => openFile(`${match[1]}:${match[2]}`)}
            title={line}
          >
            <ShellIcon name="files" size={14} />
            <span>
              {match[1]}:{match[2]}
            </span>
            <span className="explorer-label">{match[3]}</span>
          </button>
        ) : (
          <div className="trajectory-hit" key={index}>
            {line}
          </div>
        );
      })}
    </div>
  );
}

function SubagentDetail({
  agent,
  tracePath,
  running,
  onLoadEvents,
  onLoadDetails,
  onCancel,
}: Details & { agent: NonNullable<StreamEvent["subagent"]> }) {
  const { taskId, prompt, summary, events, usage, status } = agent;
  const missing = (agent.eventCount ?? 0) > (events?.length ?? 0);
  const pending = (!prompt && agent.hasPrompt) || (!summary && !!agent.summaryLength);
  useEffect(() => {
    if (missing) onLoadEvents(taskId);
  }, [missing, onLoadEvents, taskId]);
  return (
    <div className="trajectory-prose">
      {(usage || status) && (
        <div className="trajectory-subagent-meta">
          {[status, usage && `${formatTokens(usage.totalTokens)} tokens · ${usage.toolUses} tools`]
            .filter(Boolean)
            .join(" · ")}
        </div>
      )}
      {prompt && <MdBlock>{prompt}</MdBlock>}
      {!!events?.length && (
        <StepStream
          tracePath={tracePath}
          events={events}
          running={running}
          onLoadEvents={onLoadEvents}
          onLoadDetails={onLoadDetails}
          onCancel={onCancel}
        />
      )}
      {summary && <MdBlock>{summary}</MdBlock>}
      {(missing || pending) && <div role="status">Loading subagent details…</div>}
      {!prompt && !summary && !events?.length && !missing && !pending && (
        <div>No transcript yet</div>
      )}
    </div>
  );
}
