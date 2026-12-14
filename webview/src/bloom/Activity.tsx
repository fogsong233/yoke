import { isAgentActive } from "../workspace/agents";
import { toolNameOf } from "../state/stream";
import type { AgentInfo, Message, Workspace } from "../state/useServer";
import "./activity.css";

export function liveMessage(workspace: Workspace, agent: AgentInfo) {
  if (!isAgentActive(agent)) return;
  for (let i = workspace.messages.length - 1; i >= 0; i--) {
    const message = workspace.messages[i];
    if (message.status === "streaming" && message.agentId === agent.id) return message;
  }
}

export function WorkspaceActivity({ workspace }: { workspace: Workspace }) {
  const agent = workspace.agents.find(isAgentActive);
  return <BloomActivity agent={agent} message={agent && liveMessage(workspace, agent)} />;
}

export function activity(agent?: AgentInfo, message?: Message) {
  if (agent?.state === "waiting") return "Waiting";
  const live = message?.status === "streaming" ? message : undefined;
  if (live?.liveThinking != null) return "Thinking";
  const events = live?.events ?? [];
  let call;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (
      e.kind === "tool_use" &&
      e.toolResult == null &&
      e.resultLength == null &&
      e.durationMs == null
    ) {
      call = e;
      break;
    }
  }
  const name = (call && toolNameOf(call)) || agent?.activity || "";
  const label = name.replace(/^mcp__.+?__/, "");
  if (/^(read|view|list|search|grep|glob|open|fetch|find|look)/i.test(label)) return "Reading";
  if (/^(write|writing|edit|apply.?patch|update|create|save|delete|replace)/i.test(label))
    return "Writing";
  if (/^(think|reason|plan)/i.test(label)) return "Thinking";
  if (call || /^(run|exec|bash|shell)/i.test(label)) return "Running";
  return "Working";
}

export function BloomActivity({
  agent,
  message,
  className,
}: {
  agent?: AgentInfo;
  message?: Message;
  className?: string;
}) {
  const state = activity(agent, message);
  return (
    <svg
      className={className ? `bloom-activity ${className}` : "bloom-activity"}
      width="22"
      height="22"
      viewBox="0 0 24 24"
      role="img"
      aria-label={state}
      data-activity={state}
      fill="currentColor"
    >
      <title>{agent?.activity || state}</title>
      {state === "Reading" ? (
        <>
          <path opacity=".42" d="M12 7Q7 3 2 5v13q5-2 10 2 5-4 10-2V5q-5-2-10 2Z" />
          <path className="activity-page" d="M12 7q5-5 9-4v13q-5 0-9 4Z" />
        </>
      ) : state === "Writing" ? (
        <>
          <rect opacity=".4" x="2" y="18" width="20" height="3" rx="1.5" />
          <path className="activity-pencil" d="m5 16 1-5 8-8q2-2 4 0t0 4l-8 8Z" />
        </>
      ) : state === "Thinking" ? (
        <g
          className="activity-wave"
          fill="none"
          stroke="currentColor"
          strokeWidth="3.6"
          strokeLinecap="round"
        >
          <path d="M-12 12q3-11 6 0t6 0 6 0 6 0 6 0 6 0 6 0 6 0" />
        </g>
      ) : state === "Waiting" ? (
        <>
          <circle opacity=".33" cx="12" cy="12" r="10" />
          <path
            className="activity-hand"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            d="M12 6v6l4 2"
          />
        </>
      ) : state === "Running" ? (
        <>
          <rect opacity=".32" x="1" y="3" width="22" height="18" rx="6" />
          <path
            stroke="currentColor"
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
            d="m6 9 3 3-3 3"
          />
          <rect className="activity-cursor" x="12" y="14" width="6" height="2.6" rx="1.3" />
        </>
      ) : (
        <g className="activity-petals">
          {[0, 60, 120].map((angle) => (
            <rect
              key={angle}
              transform={`rotate(${angle} 12 12)`}
              x="9"
              y="1"
              width="6"
              height="22"
              rx="3"
            />
          ))}
          <circle cx="12" cy="12" r="3" fill="var(--pane)" />
        </g>
      )}
    </svg>
  );
}
