import type { Backend } from "../../models";
export interface TaskEnd {
  exitCode: number | null;
  signal: string | null;
  // Its output's last lines (all of it is in `log`).
  output: string;
  log: string;
  durationMs: number;
  stopped: boolean;
}

export interface CommandInfo {
  name: string;
  description: string;
  argumentHint: string;
  aliases?: string[];
}

export interface ToolInput {
  tool: string;
  file_path?: string;
  file_paths?: string[];
  command?: string;
  old_string?: string;
  new_string?: string;
}

export type StreamEventKind =
  | "thinking"
  | "thinking_delta"
  // Thinking tokens of the API call whose thinking block was the last
  // "thinking" event; applied to that event, never listed itself.
  | "thinking_tokens"
  | "text"
  | "text_delta"
  | "tool_use"
  | "tool_result"
  | "result"
  | "error"
  | "subagent_start"
  | "subagent_progress"
  | "subagent_done"
  | "compact"
  // One-line banner from the CLI loop: hook feedback, notifications,
  // permission denials, compact failures, auth prompts.
  | "notice"
  // API retry in progress; replaces the previous retry event of the turn.
  | "retry";

// "schedule": the agent scheduled its own wake-up (what it will do, when).
// "wakeup": that wake-up (or a background task) fired and started a turn.
// "skill": the CLI expanded a slash command we sent (a skill's instructions)
// into the user turn; shown collapsed so the reply has its context.
export type NoticeLevel = "info" | "notice" | "warning" | "error" | "schedule" | "wakeup" | "skill";

export interface StreamEvent {
  kind: StreamEventKind;
  content: string;
  // Tool name for tool_use events (the content is the formatted markdown).
  toolName?: string;
  level?: NoticeLevel;
  // On result events: size of the context sent on the turn's last request
  // and the model's window, for the per-message usage row.
  context?: ContextUsage;
  // On result events: the effort the turn actually ran at.
  effort?: string;
  // On result events: thinking tokens and time of the turn's main loop.
  thinking?: ThinkingStats;
  // On result events: the user stopped the turn (interrupt); the process and
  // its background work go on.
  interrupted?: boolean;
  // On thinking events: how long the block took to think, and (patched in
  // by a later thinking_tokens event) how many tokens it spent. On a tool
  // call (its result, then the call it merges into): from call to result.
  durationMs?: number;
  // On a tool call: when it started (ms since the epoch), so one still
  // running shows how long it has been.
  startedAt?: number;
  tokens?: number;
  toolInput?: ToolInput;
  step?: number;
  contentOffset?: number;
  toolUseId?: string;
  isMarkdown?: boolean;
  // A tool_result the tool reported as failed.
  isError?: boolean;
  toolResult?: string;
  toolResultIsMarkdown?: boolean;
  toolResultIsError?: boolean;
  subagent?: SubAgentInfo;
  // Summary-page fields (see summary.ts): sizes of bodies not included.
  contentLength?: number;
  bodyLength?: number;
  resultLength?: number;
}

// What an agent is doing from the user's point of view. "waiting" = the
// turn ended but background work (subagents, tasks) will re-invoke it;
// "sleeping" = a scheduled wake-up is pending. Messages can be sent in every
// state but "working" (where they queue).
export type RunState = "idle" | "working" | "waiting" | "sleeping";

export interface ContextUsage {
  tokens: number;
  window: number;
}

export interface ThinkingStats {
  tokens: number;
  durationMs: number;
}

export interface SubAgentInfo {
  taskId: string;
  description: string;
  prompt?: string;
  agentType?: string;
  status?: "running" | "completed" | "failed" | "stopped";
  lastTool?: string;
  usage?: { totalTokens: number; toolUses: number; durationMs: number };
  // From the task's start to its end, by our clock: every kind of task.
  durationMs?: number;
  summary?: string;
  eventCount?: number;
  events?: StreamEvent[];
  hasPrompt?: boolean;
  summaryLength?: number;
  // SDK task type ("local_agent", "local_bash", "local_monitor"...). Absent
  // on older records, which were all agents.
  taskType?: string;
  _innerEvent?: StreamEvent;
}

export interface UsageStats {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  turns: number;
  duration_ms: number;
}

export interface SessionConfig {
  task?: true;
  cwd: string;
  backend?: Backend;
  model?: string;
  effort?: string;
  // Fast mode (Claude: SDK fastMode; codex: the model's fast service tier).
  fast?: boolean;
  // Codex goal objective in force for this thread (see /goal).
  goal?: string;
  permissionMode?: string;
  systemPrompt?: string;
  // Cursor: the agent and a hash of the panel instructions its conversation
  // was last given, so a restart does not give them again.
  panelInstructions?: string;
  providerEnv?: Record<string, string>;
  // Isolated probe session: omits built-in tools, user settings and heavy system prompt presets.
  probeMode?: boolean;
}

export interface PendingTaskNote {
  id: string;
  command: string;
  end: TaskEnd;
}

export interface SessionState {
  sessionId: string | null;
  config: SessionConfig;
  usage: UsageStats;
  // agy: panel task ends not yet delivered to agy (including tasks stopped
  // by a panel restart), sent ahead of the next message.
  pendingTaskNotes?: PendingTaskNote[];
  // agy: cumulative size/count of media files read in the main conversation
  // since the last compaction (used to warn before huge base64 re-uploads).
  mediaContext?: { bytes: number; files: number };
}

// A live background task of the CLI (background Bash, subagent, Monitor).
export interface BackgroundTask {
  id: string;
  type: string;
  description: string;
  // Epoch ms when the panel first saw it.
  since: number;
}

export interface RateLimitWindow {
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
}

export interface RateLimitSnapshot {
  limitId: string | null;
  primary: RateLimitWindow | null;
  secondary: RateLimitWindow | null;
  planType: string | null;
}
