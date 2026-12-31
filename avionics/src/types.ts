import type { ApprovalRequest } from "./acp/permissions";
import type { HarnessSource, HarnessUnavailable } from "./harness/config";

export type BuiltinDriverId = "claude" | "codex" | "cursor" | "agy" | "qoder";
export type DriverId = BuiltinDriverId | (string & {});

export type RunState = "idle" | "working" | "waiting" | "sleeping";
export type SteerMode = "native" | "queue" | "none";
export type McpTransport = "in_process" | "stdio" | "http";
export type AttachmentKind = "image" | "file";

export interface DriverCapabilities {
  readonly steer: SteerMode;
  readonly effort: readonly string[];
  readonly fastMode: boolean;
  readonly attachments: readonly AttachmentKind[];
  readonly mcp: readonly McpTransport[];
  readonly backgroundTasks: boolean;
  readonly scheduledWake: boolean;
  readonly autoUpdate: boolean;
  /** The harness can forward interactive permission requests to the application. */
  readonly approval?: "prompt";
}

export interface ModelDescriptor {
  readonly id: string;
  readonly label: string;
  readonly driver: DriverId;
  readonly effortLevels?: readonly string[];
  readonly defaultEffort?: string;
  readonly fastMode?: boolean;
  readonly contextWindow?: number;
}

export interface QuotaWindow {
  readonly usedPercent: number;
  readonly resetsAt?: number;
}

export interface QuotaSnapshot {
  readonly driver: DriverId;
  readonly label: string;
  readonly fiveHour?: QuotaWindow;
  readonly sevenDay?: QuotaWindow;
  readonly credits?: {
    readonly remaining: number;
    readonly total: number;
    readonly resetsAt?: number;
  };
}

export interface CommandDescriptor {
  readonly name: string;
  readonly description: string;
  readonly argumentHint?: string;
  readonly aliases?: readonly string[];
}

export interface DriverProbe {
  readonly id: DriverId;
  readonly available: boolean;
  readonly version?: string;
  readonly source?: HarnessSource;
  readonly executable?: string;
  readonly code?: HarnessUnavailable;
  readonly reason?: string;
  readonly capabilities: DriverCapabilities;
  readonly accounts?: readonly string[];
}

export interface ExecutionPolicy {
  readonly filesystem?: "deny" | "workspace" | "full";
  readonly network?: "deny" | "public" | "full";
  readonly shell?: "deny" | "workspace" | "full";
  readonly webSearch?: "disabled" | "live";
  readonly approval?: "never" | "prompt" | "auto";
  readonly strictVerify?: boolean;
}

export interface InProcessTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  call(args: Record<string, unknown>, signal: AbortSignal): Promise<string>;
}

export type McpServerSpec = {
  /** Exact tool names exposed by the bridge. Omit for all tools, use [] for none. */
  readonly allowedTools?: readonly string[];
} & (
  | {
      readonly transport: "stdio";
      readonly command: string;
      readonly args?: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
      readonly cwd?: string;
      readonly inheritEnv?: boolean;
    }
  | {
      readonly transport: "http";
      readonly url: string;
      readonly headers?: Readonly<Record<string, string>>;
    }
  | {
      readonly transport: "in_process";
      readonly instructions?: string;
      readonly tools: readonly InProcessTool[];
    }
);

export interface Attachment {
  readonly kind: AttachmentKind;
  readonly path: string;
  readonly name?: string;
  readonly mimeType?: string;
}

export interface TurnInput {
  readonly text: string;
  readonly attachments?: readonly Attachment[];
  readonly inputId?: string;
}

/**
 * Milliseconds since the handle was created, including any startup it waits for.
 * A milestone stays absent until it occurs. Scheduler wait before send is excluded.
 */
export interface TurnMetrics {
  /** First event of any kind, including notices and terminal events. */
  readonly firstEventMs?: number;
  /** First non-whitespace text or text_delta from the main agent. */
  readonly firstTextMs?: number;
  /** First tool_use from the main agent. */
  readonly firstToolMs?: number;
  /** Time to completion, interruption or failure. */
  readonly durationMs?: number;
}

export interface ContextUsage {
  readonly tokens: number;
  readonly window: number;
}

export interface ThinkingStats {
  readonly tokens: number;
  readonly durationMs: number;
}

export interface UsageStats {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
  readonly turns: number;
  readonly durationMs: number;
}

export interface BackgroundTask {
  readonly id: string;
  readonly type: string;
  readonly description: string;
  readonly since: number;
}

export interface WakeSchedule {
  readonly at: number;
  readonly reason: string;
}

export interface ToolInputPreview {
  readonly tool: string;
  readonly filePath?: string;
  readonly filePaths?: readonly string[];
  readonly command?: string;
  readonly oldString?: string;
  readonly newString?: string;
}

export interface SubAgentUpdate {
  readonly taskId: string;
  readonly description: string;
  readonly agentType?: string;
  readonly taskType?: string;
  readonly status?: "running" | "completed" | "failed" | "stopped";
  readonly lastTool?: string;
  readonly durationMs?: number;
  readonly summary?: string;
  readonly prompt?: string;
  readonly innerEvent?: AvionicsEvent;
  readonly usage?: {
    readonly totalTokens: number;
    readonly toolUses: number;
    readonly durationMs: number;
  };
}

export type NoticeLevel = "info" | "notice" | "warning" | "error" | "schedule" | "wakeup" | "skill";

export type AvionicsEvent =
  | { readonly kind: "turn_telemetry"; readonly telemetry: import("./telemetry").TurnTelemetry }
  | { readonly kind: "text_delta"; readonly content: string }
  | { readonly kind: "text"; readonly content: string; readonly streamed?: boolean }
  | { readonly kind: "thinking_delta"; readonly content: string }
  | {
      readonly kind: "thinking";
      readonly content: string;
      readonly streamed?: boolean;
      readonly durationMs?: number;
      readonly tokens?: number;
    }
  | { readonly kind: "thinking_tokens"; readonly tokens: number }
  | {
      readonly kind: "tool_use";
      readonly sourceName?: string;
      readonly toolUseId?: string;
      readonly toolName: string;
      readonly content: string;
      readonly toolInput?: ToolInputPreview;
      readonly rawInput?: unknown;
      readonly status?: "pending" | "in_progress";
      readonly startedAt?: number;
    }
  | {
      readonly kind: "tool_progress";
      readonly sourceName?: string;
      readonly toolUseId: string;
      readonly toolName?: string;
      readonly content?: string;
      readonly rawInput?: unknown;
      readonly rawOutput?: unknown;
      readonly status?: "pending" | "in_progress";
    }
  | {
      readonly kind: "tool_result";
      readonly sourceName?: string;
      readonly toolUseId?: string;
      readonly toolName?: string;
      readonly content: string;
      readonly rawInput?: unknown;
      readonly rawOutput?: unknown;
      readonly status?: "completed" | "failed" | "cancelled" | "incomplete";
      readonly isMarkdown?: boolean;
      readonly isError?: boolean;
      readonly durationMs?: number;
    }
  | {
      readonly kind: "subagent_start";
      readonly toolUseId?: string;
      readonly subagent: SubAgentUpdate;
    }
  | { readonly kind: "subagent_progress"; readonly subagent: SubAgentUpdate }
  | { readonly kind: "subagent_done"; readonly subagent: SubAgentUpdate }
  | { readonly kind: "compact"; readonly content: string }
  | { readonly kind: "retry"; readonly content: string }
  | { readonly kind: "notice"; readonly level: NoticeLevel; readonly content: string }
  | { readonly kind: "error"; readonly content: string; readonly code?: TurnErrorCode }
  | {
      readonly kind: "result";
      readonly content: string;
      readonly context?: ContextUsage;
      readonly effort?: string;
      readonly thinking?: ThinkingStats;
      readonly interrupted?: boolean;
    };

/** Failures Avionics classifies itself. Other errors carry only their message. */
export type TurnErrorCode =
  /** The turn showed no activity for the configured idle timeout and was stopped. */
  "timeout";

export interface TurnResult {
  readonly content: string;
  readonly interrupted: boolean;
  readonly error?: string;
  readonly errorCode?: TurnErrorCode;
  readonly context?: ContextUsage;
  readonly effort?: string;
  readonly thinking?: ThinkingStats;
}

export interface SessionSpec {
  readonly driver: DriverId;
  readonly cwd: string;
  readonly model?: string;
  readonly effort?: string;
  readonly fast?: boolean;
  readonly goal?: string;
  readonly policy?: ExecutionPolicy;
  readonly systemPrompt?: string;
  readonly mcpServers?: Readonly<Record<string, McpServerSpec>>;
  readonly env?: Readonly<Record<string, string>>;
  readonly account?: string;
  /** Isolated probe session: disables tools, user settings files and heavy system prompt presets. */
  readonly probeMode?: boolean;
}

export interface SessionPatch {
  readonly model?: string;
  readonly effort?: string;
  readonly fast?: boolean;
  readonly goal?: string | null;
  readonly policy?: ExecutionPolicy;
  readonly systemPrompt?: string;
  readonly env?: Readonly<Record<string, string>> | null;
}

export interface ConfigureResult {
  readonly applied: "immediate" | "next_turn";
}

export interface SessionRuntimeState {
  readonly pendingApprovals?: readonly ApprovalRequest[];
  readonly runState: RunState;
  readonly isRunning: boolean;
  readonly canSteer: boolean;
  readonly interruptPending: boolean;
  readonly effectiveEffort: string | null;
  readonly context: ContextUsage | null;
  readonly usage: UsageStats;
  readonly backgroundTasks: readonly BackgroundTask[];
  readonly wake: WakeSchedule | null;
  readonly driverVersion?: string;
}

export interface SessionSnapshot {
  readonly driver: DriverId;
  readonly sessionId: string | null;
  readonly spec: Omit<SessionSpec, "mcpServers">;
  readonly usage: UsageStats;
  readonly opaque?: Readonly<Record<string, unknown>>;
}

export type AbortReason = "user" | "shutdown" | "swap";

export type UpdateState =
  "idle" | "checking" | "staging" | "draining" | "swapped" | "rolled_back" | "failed";

export interface UpdateStatus {
  readonly driver: DriverId;
  readonly state: UpdateState;
  readonly currentVersion?: string;
  readonly previousVersion?: string;
  readonly targetVersion?: string;
  readonly lastCheckedAt?: number;
  readonly error?: string;
}

export interface UpdatePlan {
  readonly driver: DriverId;
  readonly currentVersion?: string;
  readonly targetVersion: string;
  readonly updateAvailable: boolean;
}

export interface UpdateResult {
  readonly driver: DriverId;
  readonly applied: boolean;
  readonly fromVersion?: string;
  readonly toVersion?: string;
  readonly rolledBack?: boolean;
  readonly reason?: string;
}

export type UpdaterEvent =
  | { readonly type: "checked"; readonly plan: UpdatePlan }
  | { readonly type: "staged"; readonly driver: DriverId; readonly version: string }
  | {
      readonly type: "swapped";
      readonly driver: DriverId;
      readonly fromVersion?: string;
      readonly toVersion: string;
    }
  | {
      readonly type: "rolled_back";
      readonly driver: DriverId;
      readonly toVersion?: string;
      readonly reason: string;
    }
  | { readonly type: "failed"; readonly driver: DriverId; readonly reason: string };
