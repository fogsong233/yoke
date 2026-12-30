import { t as uiText, useLocale } from "../i18n";
import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { timelineBlocks } from "../chat/events";
import { FileOpenContext, fileTarget } from "../chat/fileRef";
import { CopyButton, MdBlock, StreamingMdBlock } from "../chat/markdown";
import { BannerItem, PanelActionItem } from "../chat/messages";
import { formatRunTime, formatTokens } from "../format";
import { CodeView, languageFor } from "../panels/FilesPanel";
import { toolNameOf, toolSummary } from "../state/stream";
import type { StreamEvent } from "../state/useServer";
import { TraceOpenContext } from "./traceContext";
import { Icon } from "../ui/icons";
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
  thought: {
    get verb() {
      return uiText("thought");
    },
    icon: "spark",
    count: ["thought", "thoughts"],
  },
  search: {
    get verb() {
      return uiText("searched");
    },
    icon: "search",
    count: ["search", "searches"],
  },
  read: {
    get verb() {
      return uiText("read");
    },
    icon: "files",
    count: ["read", "reads"],
  },
  edit: {
    get verb() {
      return uiText("edited");
    },
    icon: "edit",
    count: ["edit", "edits"],
  },
  run: {
    get verb() {
      return uiText("ran");
    },
    icon: "terminal",
    count: ["run", "runs"],
  },
  call: {
    get verb() {
      return uiText("called");
    },
    icon: "tool",
    count: [uiText("toolCall"), uiText("toolCalls")],
  },
  subagent: {
    get verb() {
      return uiText("called");
    },
    icon: "layers",
    count: ["subagent", "subagents"],
  },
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
  const name = event.toolName ?? event.toolInput?.tool ?? "";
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
  useLocale();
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
          <Icon name={open ? "chevronDown" : "chevron"} size={12} />
          <span className="trajectory-work">
            {live
              ? uiText("working2")
              : elapsed
                ? uiText("workedForParameter", { arg1: elapsed })
                : uiText("workDetails")}
          </span>
          <span className="trajectory-count">
            · {steps.length} {steps.length === 1 ? uiText("step") : uiText("steps")}
            <span className="trajectory-breakdown"> · {counts.join(" · ")}</span>
          </span>
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => {
            setExpanded(!allOpen);
            setOpenSteps(Object.fromEntries(steps.map((step) => [step.id, !allOpen])));
            if (!allOpen) for (const step of steps) reveal(step);
          }}
        >
          {allOpen ? uiText("collapseAll") : uiText("expandAll")}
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
  useLocale();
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
  const command =
    kind === "run" ? (event?.toolInput?.command ?? fencedText(input) ?? first) : undefined;
  const exit =
    kind === "run"
      ? /(?:^|\s)\(?exit(?:ed with)?(?: code)?\s+(-?\d+)\)?\s*$/i.exec(output)?.[1]
      : undefined;
  // The transcript may contain an exit line for display. Only wire flags
  // decide failure; arbitrary text printed by a command is not a status.
  const exitCode = exit !== undefined ? Number(exit) : undefined;
  const failed = !!(event?.isError || event?.toolResultIsError || agent?.status === "failed");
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
  const ref =
    kind === "read" || kind === "edit"
      ? (event?.toolInput?.file_path ?? event?.toolInput?.file_paths?.[0])
      : undefined;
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
      ? thought.split("\n")[0] || (live ? uiText("thinking") : uiText("reasoning"))
      : agent
        ? agent.description || agent.agentType || uiText("subagent")
        : command || ref || first || name || event?.kind || "";
  const status =
    exitCode !== undefined ? `exit ${exitCode}` : failed ? uiText("failed") : undefined;
  const lines = output ? output.trimEnd().split(/\r?\n/) : [];
  const runTrace =
    openTrace && !partial
      ? () =>
          openTrace({
            id: JSON.stringify(stepPath),
            title:
              kind === "run" ? command?.split(/\s+/)[0] || uiText("command") : name || info.verb,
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
      read: uiText("excerpt"),
      edit: uiText("patch"),
      search: uiText("results"),
      run: uiText("output"),
      call: uiText("output"),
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
          <strong className="clip">{title}</strong>
          {ref && openFile && (
            <button type="button" className="text-button" onClick={() => openFile(ref)}>
              {uiText("openFile")}
            </button>
          )}
          {(kind === "run" || kind === "call") && hasOutput && (
            <button
              type="button"
              className="text-button"
              aria-pressed={wrap}
              onClick={() => setWrap(!wrap)}
            >
              {uiText("wrap")}
            </button>
          )}
          {(output || patch) && <CopyButton text={() => patch || output} />}
          {runTrace &&
            hasOutput &&
            lines.length <= inlineLines &&
            (kind === "run" || kind === "call") && (
              <button type="button" className="text-button" onClick={runTrace}>
                {uiText("viewTrace")}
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
        {hasOutput && !result && !partial && (
          <div className="trajectory-prose">{uiText("noOutput")}</div>
        )}
        {kind === "run" && lines.length > inlineLines && (
          <div className="trajectory-drawer-bar">
            <span className="clip">
              {uiText("showing10Of") + " "}
              {lines.length}
              {" " + uiText("lines")}
            </span>
            {runTrace && (
              <button type="button" className="text-button" onClick={runTrace}>
                {uiText("viewAll")}
              </button>
            )}
          </div>
        )}
        {kind === "call" && runTrace && hasOutput && lines.length > inlineLines && (
          <div className="trajectory-drawer-bar">
            <button type="button" className="text-button" onClick={runTrace}>
              {uiText("viewAll")}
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
          <Icon name={info.icon} />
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
                {uiText("exit") + " "}
                {exitCode}
              </span>
            ) : failed ? (
              <span className="trace-exit" data-error="true">
                {uiText("failed")}
              </span>
            ) : null}
            {elapsed !== undefined && (
              <span className="trajectory-time">{formatRunTime(elapsed)}</span>
            )}
            {(live || active || activeTask) && (
              <span className="trajectory-time">
                {age ? uiText("parameterS", { arg1: age }) : uiText("running2")}
              </span>
            )}
            <Icon name={open ? "chevronDown" : "chevron"} size={12} />
          </button>
          {agent && activeTask && onCancel && (
            <button
              className="icon-button"
              type="button"
              aria-label={uiText("cancelSubagent")}
              title={uiText("cancelSubagent")}
              onClick={() => onCancel(agent.taskId)}
            >
              <Icon name="stop" size={13} />
            </button>
          )}
        </div>
        {open && (
          <div className="trajectory-drawer">
            {drawer()}
            {partial && (
              <p className="trajectory-prose" role="status">
                {uiText("loadingDetails")}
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
            <Icon name="files" size={14} />
            <span>
              {match[1]}:{match[2]}
            </span>
            <span className="clip">{match[3]}</span>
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
  useLocale();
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
      {(missing || pending) && <div role="status">{uiText("loadingSubagentDetails")}</div>}
      {!prompt && !summary && !events?.length && !missing && !pending && (
        <div>{uiText("noTranscriptYet")}</div>
      )}
    </div>
  );
}
