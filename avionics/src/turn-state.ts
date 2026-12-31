import type { AvionicsEvent, SubAgentUpdate, ToolInputPreview, TurnResult } from "./types";

type ToolEvent = Extract<AvionicsEvent, { kind: "tool_use" | "tool_progress" | "tool_result" }>;
type AgentEvent = Extract<
  AvionicsEvent,
  { kind: "subagent_start" | "subagent_progress" | "subagent_done" }
>;

export interface ToolCall {
  readonly toolUseId: string;
  readonly toolName?: string;
  readonly sourceName?: string;
  readonly status: NonNullable<ToolEvent["status"]>;
  readonly content: string;
  readonly toolInput?: ToolInputPreview;
  readonly rawInput?: unknown;
  readonly rawOutput?: unknown;
  readonly startedAt?: number;
  readonly durationMs?: number;
}

interface Activity {
  readonly tools: readonly ToolCall[];
  readonly agents: readonly AgentState[];
}

export interface AgentState extends Activity, Omit<SubAgentUpdate, "innerEvent"> {
  readonly toolUseId?: string;
}

export interface TurnState extends Activity {
  readonly id: string;
  readonly status: "running" | "completed" | "interrupted" | "failed";
}

export function isToolActive(call: ToolCall) {
  return call.status === "pending" || call.status === "in_progress";
}

export function toolResultStatus(event: Extract<ToolEvent, { kind: "tool_result" }>) {
  return event.status ?? (event.isError ? "failed" : "completed");
}

class Scope {
  private readonly tools = new Map<string, ToolCall>();
  private readonly agents = new Map<
    string,
    { info: Omit<AgentState, keyof Activity>; scope: Scope }
  >();

  tool(id: string) {
    return this.tools.get(id);
  }

  observe(event: AvionicsEvent) {
    switch (event.kind) {
      case "tool_use":
      case "tool_progress":
      case "tool_result":
        this.updateTool(event);
        break;
      case "subagent_start":
      case "subagent_progress":
      case "subagent_done":
        this.updateAgent(event);
        break;
    }
  }

  private updateTool(event: ToolEvent) {
    const id = event.toolUseId;
    if (id === undefined) return;
    const prev = this.tools.get(id);
    if (prev && !isToolActive(prev)) return;
    const status =
      event.kind === "tool_result"
        ? toolResultStatus(event)
        : prev?.status === "in_progress"
          ? prev.status
          : (event.status ?? prev?.status ?? "in_progress");
    const call: ToolCall = {
      ...prev,
      toolUseId: id,
      toolName: event.toolName ?? prev?.toolName,
      sourceName: event.sourceName ?? prev?.sourceName,
      content: event.content ?? prev?.content ?? "",
      status,
      ...(event.rawInput !== undefined && { rawInput: event.rawInput }),
      ...(event.kind !== "tool_use" &&
        event.rawOutput !== undefined && { rawOutput: event.rawOutput }),
      ...(event.kind === "tool_use" && {
        toolInput: event.toolInput ?? prev?.toolInput,
        startedAt: prev?.startedAt ?? event.startedAt,
      }),
      ...(event.kind === "tool_result" && { durationMs: event.durationMs }),
    };
    this.tools.set(id, Object.freeze(call));
  }

  private updateAgent(event: AgentEvent) {
    const { innerEvent, ...info } = event.subagent;
    const previous = this.agents.get(info.taskId);
    const scope = previous?.scope ?? new Scope();
    const prior = previous?.info;
    // A resumed task keeps its id and child history, but starts a fresh run.
    const starting = event.kind === "subagent_start";
    const status =
      event.kind === "subagent_done"
        ? (info.status ?? "completed")
        : starting
          ? (info.status ?? "running")
          : (prior?.status ?? info.status ?? "running");
    this.agents.set(info.taskId, {
      info: {
        ...(!starting && prior),
        ...info,
        description: info.description || prior?.description || "",
        toolUseId: starting ? event.toolUseId : prior?.toolUseId,
        status,
      },
      scope,
    });
    if (innerEvent) scope.observe(innerEvent);
    if (event.kind === "subagent_done") scope.closeTools(status === "stopped");
  }

  protected closeTools(cancelled: boolean) {
    for (const [id, call] of this.tools) {
      if (isToolActive(call)) {
        this.tools.set(
          id,
          Object.freeze({ ...call, status: cancelled ? "cancelled" : "incomplete" }),
        );
      }
    }
    for (const { scope } of this.agents.values()) scope.closeTools(cancelled);
  }

  /** A tool or subagent is still running, so silence may be legitimate work. */
  busy(): boolean {
    for (const call of this.tools.values()) if (isToolActive(call)) return true;
    for (const { info, scope } of this.agents.values())
      if (info.status === "running" || scope.busy()) return true;
    return false;
  }

  activity(): Activity {
    return {
      tools: [...this.tools.values()],
      agents: Array.from(this.agents.values(), ({ info, scope }) => ({
        ...info,
        ...scope.activity(),
      })),
    };
  }
}

export class TurnActivity extends Scope {
  private status: TurnState["status"] = "running";

  get done() {
    return this.status !== "running";
  }

  finish(result: TurnResult) {
    this.status = result.interrupted
      ? "interrupted"
      : result.error !== undefined
        ? "failed"
        : "completed";
    this.closeTools(result.interrupted);
  }

  snapshot(id: string): TurnState {
    return { id, status: this.status, ...this.activity() };
  }
}
