import { t as uiText, useLocale } from "../i18n";
import { Component, createContext, memo, useContext, useState, type ReactNode } from "react";
import type { MessageOrigin, StreamEvent } from "../state/useServer";
import { usesGeometricAvatar } from "../core/agent-identity";
import { AgentGlyph } from "../workspace/avatar";
import { MdBlock } from "./markdown";

export function originLabel(from: MessageOrigin): string {
  if (from.role === "lead") return uiText("lead2");
  if (from.role === "panel") return uiText("panelSource", { name: from.name });
  return from.role === "peer" ? `${from.name} · lead` : from.name;
}

// Banners that carry a whole prompt (a wake-up's text, a scheduled
// wake-up's instructions, a skill's body) start folded to their first line.
const FOLDING_LEVELS = new Set(["wakeup", "schedule", "skill"]);
const FOLD_OVER_CHARS = 160;
const BANNER_LABEL: Record<string, string> = {
  get wakeup() {
    return uiText("wokeUp");
  },
  get schedule() {
    return uiText("scheduled");
  },
  get skill() {
    return uiText("skill");
  },
  get error() {
    return uiText("error");
  },
};

export function bannerFirstLine(content: string): string {
  const line = (content ?? "").split("\n").find((l) => l.trim()) ?? "";
  const plain = line.replace(/[*_`#>]/g, "").trim();
  return plain.length > FOLD_OVER_CHARS ? plain.slice(0, FOLD_OVER_CHARS - 1) + "…" : plain;
}

export function bannerFolds(level: string, content: string): boolean {
  if (!FOLDING_LEVELS.has(level)) return false;
  const text = content ?? "";
  return text.trim().includes("\n") || text.length > FOLD_OVER_CHARS;
}

// Inline status line: compaction, CLI notices, API retries. Rendered as a
// sibling of the step box so it is visible without expanding anything.
export const BannerItem = memo(function BannerItem({
  ev,
  onLoadDetails,
}: {
  ev: StreamEvent;
  // Summary pages cap banner bodies; opening one fetches the full message.
  onLoadDetails?: () => void;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const level =
    ev.kind === "compact"
      ? "compact"
      : ev.kind === "retry"
        ? "retry"
        : ev.kind === "error"
          ? "error"
          : (ev.level ?? "notice");
  const truncated = (ev.contentLength ?? 0) > (ev.content ?? "").length;
  const icon =
    ev.kind === "compact"
      ? "⇢"
      : ev.kind === "retry"
        ? "↻"
        : level === "wakeup" || level === "schedule"
          ? "⏰"
          : level === "skill"
            ? "✦"
            : level === "warning" || level === "error"
              ? "!"
              : "i";
  const folds = bannerFolds(level, ev.content);
  const label = BANNER_LABEL[level];
  return (
    <div
      className={`banner banner-${level}${folds && !open ? " banner-folded" : ""}`}
      data-kind={ev.kind}
    >
      <span className="banner-icon">{icon}</span>
      <div className="banner-text">
        {label && <span className="banner-label">{label}</span>}
        {folds && !open ? (
          <span className="banner-first-line">{bannerFirstLine(ev.content)}</span>
        ) : ev.kind === "notice" || ev.kind === "error" ? (
          <MdBlock>{ev.content}</MdBlock>
        ) : (
          ev.content
        )}
      </div>
      {(folds || truncated) && (
        <button
          className="btn-inline banner-toggle"
          onClick={() => {
            if (truncated) onLoadDetails?.();
            setOpen((v) => !v);
          }}
        >
          {open ? uiText("less") : uiText("more")}
        </button>
      )}
    </div>
  );
});

// Sessions and projects named in the chat (a panel action's target): their
// names as they are now, and a session opened on a click.
export interface SessionLinks {
  open?: (workspaceId: string) => void;
  nameOf?: (id: string) => string | undefined;
}
export const SessionLinkContext = createContext<SessionLinks>({});

const ACTION_LABEL: Record<string, string> = {
  get start_session() {
    return uiText("newSession");
  },
  get message_session() {
    return uiText("message");
  },
  get message_project() {
    return uiText("messageToProject");
  },
  get stop_session() {
    return uiText("stopped");
  },
  get archive_session() {
    return uiText("archived3");
  },
  get report_progress() {
    return uiText("progressToLead");
  },
  get finish_task() {
    return uiText("taskFinished");
  },
};

// A panel call as the panel renders it (claude.ts formatPanelTool): the
// line after the tool's name (a title, an id), then the quoted text (a
// task, a message, a report).
function actionParts(content: string): { head: string; quote: string } {
  const lines = (content ?? "").split("\n");
  const head = lines[0]
    .replace(/^\*\*[^*]+\*\*\s*/, "")
    .replace(/`([^`]*)`/g, "$1")
    .trim();
  const quote = lines
    .filter((l) => l.startsWith(">"))
    .map((l) => l.replace(/^> ?/, ""))
    .join("\n");
  return { head, quote };
}

// A panel call that changed something elsewhere, as a line of its own:
// what was done, to whom (the session opens on a click), the first line of
// what was sent, and whether it failed.
export const PanelActionItem = memo(function PanelActionItem({
  ev,
  action,
  onLoadDetails,
}: {
  ev: StreamEvent;
  action: string;
  onLoadDetails?: () => void;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const links = useContext(SessionLinkContext);
  const { head, quote } = actionParts(ev.content);
  const failed = !!ev.toolResultIsError;
  const result = ev.toolResult ?? "";
  const pending = ev.toolResult == null && ev.resultLength == null;
  // A summary page cut the text or the answer: expanding fetches them.
  const partial =
    (ev.resultLength ?? 0) > result.length || (ev.bodyLength ?? 0) > (ev.content ?? "").length;
  const session = /\b(ws-[\w-]+)/.exec(failed ? head : `${head} ${result}`)?.[1];
  const project = /\b(proj-[\w-]+)/.exec(head)?.[1];
  // The name as it is now; else as the answer quotes it ('Sent to
  // "modules".'); else a new session's title ("title in folder").
  const cut = head.lastIndexOf(" in ");
  const target =
    links.nameOf?.(session ?? project ?? "") ??
    ((!failed && /"([^"]+)"/.exec(result)?.[1]) ||
      (action === "start_session" && cut > 0 ? head.slice(0, cut) : head));
  const preview = bannerFirstLine(quote);
  return (
    <div
      className={`banner banner-action${open ? "" : " banner-folded"}${failed ? " banner-failed" : ""}${pending ? " banner-pending" : ""}`}
      data-action={action}
    >
      <span className="banner-icon">{failed ? "!" : "◆"}</span>
      <div className="banner-text">
        <span className="banner-label">{ACTION_LABEL[action] ?? action}</span>
        {target &&
          (session && links.open ? (
            <button
              className="action-target"
              title={uiText("openThatSession")}
              onClick={() => links.open!(session)}
            >
              {target}
            </button>
          ) : (
            <span className="action-target">{target}</span>
          ))}
        {failed ? (
          <span className="action-error">{bannerFirstLine(result)}</span>
        ) : (
          !open && preview && <span className="banner-first-line">{preview}</span>
        )}
        {open && (
          <>
            {quote && <MdBlock>{quote}</MdBlock>}
            {result && <div className="action-result">{result}</div>}
          </>
        )}
      </div>
      {(quote || result || partial) && (
        <button
          className="btn-inline banner-toggle"
          onClick={() => {
            if (partial) onLoadDetails?.();
            setOpen((v) => !v);
          }}
        >
          {open ? uiText("less") : uiText("more")}
        </button>
      )}
    </div>
  );
});

// MCP tools arrive as mcp__<server>__<tool>; the panel's own read as plain
// names.
export function chipLabelFor(toolName: string): string {
  if (toolName === "ScheduleWakeup") return uiText("wakeUp2");
  const mcp = toolName.match(/^mcp__(.+?)__(.+)$/);
  if (mcp) return mcp[1] === "panel" ? mcp[2] : `${mcp[1]} · ${mcp[2]}`;
  return toolName;
}

// One broken message (an old persisted event missing a field, an unexpected
// shape) must not blank the whole transcript.
export class MessageBoundary extends Component<
  { children: ReactNode; messageId: string },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  componentDidCatch(err: unknown): void {
    console.error("[render] message", this.props.messageId, err);
  }
  render(): ReactNode {
    if (this.state.failed) {
      return <div className="message-render-error">{uiText("thisMessageCouldNotBeRendered")}</div>;
    }
    return this.props.children;
  }
}

export function SystemMessageContent({ content }: { content: string }) {
  const prefix = /^(\S+) (.*)$/s.exec(content);
  if (!prefix) return <MdBlock>{content}</MdBlock>;
  const [, avatar, text] = prefix;
  const name = /^\*\*(.+?)\*\*/s.exec(text)?.[1];
  const image = /^(?:\.?\/)?avatars\/\S+\.(?:jpe?g|png|webp|gif)(?:[?#]\S*)?$/i.test(avatar);
  const geometric = (image || !!name) && usesGeometricAvatar(avatar);
  if (!geometric && !image) return <MdBlock>{content}</MdBlock>;
  return (
    <>
      {geometric ? (
        <AgentGlyph agent={{ name: name ?? "", avatar }} size={16} className="system-avatar" />
      ) : (
        <img className="system-avatar" src={avatar} alt="" />
      )}
      <MdBlock>{text}</MdBlock>
    </>
  );
}
