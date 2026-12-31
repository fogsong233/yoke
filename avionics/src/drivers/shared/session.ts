import { randomUUID } from "node:crypto";
import type { EventEmitter } from "node:events";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { abortable } from "../../lifetime";
import { bridgeMcpServers, type McpBridge } from "../../mcp/bridge";
import { configureSession, openSessionSpec, snapshotSpec } from "../../session-spec";
import { errorMessage } from "../../transport/json-rpc";
import { BaseTurnHandle, type DriverLaunchOptions, type Session } from "../../session";
import { idleTimeoutMessage, turnIdleTimeout } from "../../turn-watchdog";
import type {
  AbortReason,
  CommandDescriptor,
  DriverCapabilities,
  McpServerSpec,
  SessionPatch,
  SessionSnapshot,
  SessionSpec,
  TurnInput,
  UsageStats,
  AvionicsEvent,
} from "../../types";
import type { SessionConfig, SessionState, StreamEvent, SubAgentInfo } from "./session-state";
import type { NativeLaunch } from "./launch";
import { nativeToolEvent, type ToolDetails } from "./tool-event";

export interface NativeBackend extends EventEmitter {
  sessionId: string | null;
  readonly isRunning: boolean;
  readonly startupEpoch?: number;
  readonly hasPendingWork?: boolean;
  readonly runState?: "idle" | "working" | "waiting" | "sleeping";
  readonly backgroundTaskList?: ReturnType<Session["state"]>["backgroundTasks"];
  readonly wake?: ReturnType<Session["state"]>["wake"];
  readonly effectiveEffort?: string | null;
  readonly canSteer?: boolean;
  readonly interruptPending?: boolean;
  readonly pendingApprovals?: ReturnType<Session["state"]>["pendingApprovals"];
  send(text: string): Promise<void>;
  steer?(text: string, inputId: string): Promise<boolean>;
  interrupt?(): Promise<boolean>;
  abort(reason?: "user" | "restart"): void;
  getState(): SessionState;
  setLaunch(options: NativeLaunch): void;
  ready?(): Promise<unknown>;
  stopped?(): Promise<void> | undefined;
  stopTask?(taskId: string): Promise<void>;
  cancelWake?(): string | null;
  // Settings a backend applies from its next turn without a new process or MCP bridge.
  setModel?(model: string, effort?: string, fast?: boolean): void;
  setEffort?(level: string): void;
  setFastMode?(on: boolean): void;
}

interface Definition {
  readonly capabilities: DriverCapabilities;
  restore(state: SessionState): NativeBackend;
  commands(cwd: string, commands: readonly CommandDescriptor[]): void;
  launch?(overrides: DriverLaunchOptions): Promise<DriverLaunchOptions>;
}

const opaqueState = z.object({
  panelInstructions: z.string().optional(),
  mediaContext: z.object({ bytes: z.number(), files: z.number() }).optional(),
  pendingTaskNotes: z
    .array(
      z.object({
        id: z.string(),
        command: z.string(),
        end: z.object({
          exitCode: z.number().nullable(),
          signal: z.string().nullable(),
          output: z.string(),
          log: z.string(),
          durationMs: z.number(),
          stopped: z.boolean(),
        }),
      }),
    )
    .optional(),
});

function nativeUsage(usage?: UsageStats): SessionState["usage"] {
  return {
    input_tokens: usage?.inputTokens ?? 0,
    output_tokens: usage?.outputTokens ?? 0,
    cache_read_tokens: usage?.cacheReadTokens ?? 0,
    cache_creation_tokens: usage?.cacheCreationTokens ?? 0,
    turns: usage?.turns ?? 0,
    duration_ms: usage?.durationMs ?? 0,
  };
}

function usage(state: SessionState["usage"]): UsageStats {
  return {
    inputTokens: state.input_tokens,
    outputTokens: state.output_tokens,
    cacheReadTokens: state.cache_read_tokens,
    cacheCreationTokens: state.cache_creation_tokens,
    turns: state.turns,
    durationMs: state.duration_ms,
  };
}

function nativeConfig(spec: SessionSpec, panelInstructions?: string): SessionConfig {
  return {
    cwd: spec.cwd,
    model: spec.model,
    effort: spec.effort,
    fast: spec.fast,
    goal: spec.goal,
    systemPrompt: spec.systemPrompt,
    providerEnv: spec.env && { ...spec.env },
    panelInstructions,
    ...(spec.probeMode && { probeMode: true }),
  };
}

function subAgent({ _innerEvent, ...subagent }: SubAgentInfo, details?: ToolDetails) {
  return { ...subagent, innerEvent: _innerEvent && publicEvent(_innerEvent, details) };
}

function publicEvent(event: StreamEvent, details?: ToolDetails): AvionicsEvent | undefined {
  const { kind, content, toolUseId, durationMs } = event;
  switch (kind) {
    case "subagent_start":
      return event.subagent && { kind, toolUseId, subagent: subAgent(event.subagent, details) };
    case "subagent_progress":
    case "subagent_done":
      return event.subagent && { kind, subagent: subAgent(event.subagent, details) };
    case "notice":
      return { kind, content, level: event.level ?? "notice" };
    case "tool_use": {
      const input = event.toolInput;
      return {
        kind,
        content,
        toolUseId,
        toolName: event.toolName ?? "Tool",
        ...(details?.sourceName !== undefined && { sourceName: details.sourceName }),
        ...(details?.rawInput !== undefined && { rawInput: details.rawInput }),
        startedAt: event.startedAt,
        toolInput: input && {
          tool: input.tool,
          filePath: input.file_path,
          ...(input.file_paths !== undefined && { filePaths: input.file_paths }),
          ...(input.command !== undefined && { command: input.command }),
          oldString: input.old_string,
          newString: input.new_string,
        },
      };
    }
    case "tool_result":
      return {
        kind,
        content,
        toolUseId,
        durationMs,
        isError: event.isError,
        isMarkdown: event.isMarkdown,
        ...details,
      };
    case "thinking_tokens":
      return event.tokens === undefined ? undefined : { kind, tokens: event.tokens };
    case "thinking":
      return { kind, content, durationMs, tokens: event.tokens };
    case "result":
      return {
        kind,
        content,
        context: event.context,
        effort: event.effort,
        thinking: event.thinking,
        interrupted: event.interrupted,
      };
    default:
      return { kind, content };
  }
}

interface NativeTurn {
  handle: BaseTurnHandle;
  signal: AbortSignal;
  spec: SessionSpec;
  /** The idle watchdog is stopping this turn. */
  stalled?: boolean;
}

export class NativeSession implements Session {
  private readonly localId = randomUUID();
  private readonly listeners = new Set<(event: AvionicsEvent) => void>();
  private lifetime = new AbortController();
  private backend: NativeBackend;
  private bridge?: McpBridge;
  private preparing?: Promise<void>;
  private sending?: Promise<void>;
  private turn?: NativeTurn;
  private closed = false;
  private reset = false;
  private restarting = false;
  private context: ReturnType<Session["state"]>["context"] = null;
  private starts = 0;
  private verified?: { backend: NativeBackend; epoch?: number };

  constructor(
    private readonly definition: Definition,
    private spec: SessionSpec,
    private readonly launch: DriverLaunchOptions,
    private readonly initial?: SessionSnapshot,
  ) {
    this.spec = openSessionSpec(spec, launch.mcpServers);
    const restored = opaqueState.safeParse(initial?.opaque ?? {});
    if (!restored.success) throw new Error("Invalid harness state in session snapshot");
    const { panelInstructions, ...opaque } = restored.data;
    this.backend = this.restore({
      sessionId: initial?.sessionId ?? null,
      config: nativeConfig(this.spec, panelInstructions),
      usage: nativeUsage(initial?.usage),
      ...opaque,
    });
  }

  get id() {
    return this.backend.sessionId ?? this.localId;
  }
  get driver() {
    return this.spec.driver;
  }
  get capabilities() {
    return this.definition.capabilities;
  }

  get startupEpoch() {
    return this.starts;
  }

  get hasPendingWork() {
    return this.backend.hasPendingWork;
  }

  private restore(state: SessionState): NativeBackend {
    const engine = this.definition.restore(state);
    const deltas = new Set<"text" | "thinking">();
    const receive = (raw: StreamEvent, details?: ToolDetails) => {
      if (engine !== this.backend || this.closed) return;
      const event = publicEvent(raw, details);
      if (!event) return;
      if (event.kind === "result" && event.context) this.context = event.context;
      if (event.kind === "result" || event.kind === "error") deltas.clear();
      if (event.kind === "text_delta" && event.content) deltas.add("text");
      if (event.kind === "thinking_delta") {
        if (event.content) deltas.add("thinking");
        else deltas.delete("thinking");
      }
      if ((event.kind === "text" || event.kind === "thinking") && deltas.delete(event.kind)) {
        this.emit({ ...event, streamed: true });
        return;
      }
      this.emit(event);
    };
    engine.on("event", receive);
    engine.on(nativeToolEvent, receive);
    engine.on("turnTelemetry", (telemetry: import("../../telemetry").TurnTelemetry) => {
      if (engine === this.backend && !this.closed) this.emit({ kind: "turn_telemetry", telemetry });
    });
    engine.on("commands", (cmds: CommandDescriptor[]) =>
      this.definition.commands(this.spec.cwd, cmds),
    );
    return engine;
  }

  private emit(event: AvionicsEvent): void {
    const turn = this.turn;
    const terminal = event.kind === "result" || event.kind === "error";
    // The watchdog ends a stalled turn itself once the harness has stopped.
    if (terminal && turn?.stalled && !(event.kind === "error" && event.code === "timeout")) return;
    if (terminal) this.turn = undefined;
    turn?.handle.emit(event);
    for (const listener of this.listeners) listener(event);
  }

  private prepare(): Promise<void> {
    if (this.closed) return Promise.reject(new Error("Session is closed"));
    const spec = this.turn?.spec ?? this.spec;
    if (this.preparing && (!this.reset || spec !== this.spec)) return this.preparing;
    const replace = this.reset;
    this.reset = false;
    const signal = this.lifetime.signal;
    this.preparing = (async () => {
      if (replace) {
        this.restarting = true;
        const state = this.backend.getState();
        this.backend.abort("restart");
        await this.backend.stopped?.();
        await this.bridge?.close();
        signal.throwIfAborted();
        this.backend = this.restore({
          ...state,
          config: nativeConfig(spec, state.config.panelInstructions),
        });
        this.restarting = false;
      }
      this.bridge = await bridgeMcpServers(spec.mcpServers ?? {}, this.capabilities.mcp, {
        signal,
      });
      signal.throwIfAborted();
      const launch = await (this.definition.launch?.(this.launch) ?? this.launch);
      signal.throwIfAborted();
      this.backend.setLaunch({
        ...launch,
        mcpServers: this.bridge.servers,
        startupTimeoutMs: 30_000,
        runtimeEnv: { ...launch.runtimeEnv, ...spec.env },
      });
    })().catch((error: unknown) => {
      if (replace) this.restarting = false;
      if (this.lifetime.signal === signal) this.preparing = undefined;
      throw error;
    });
    return this.preparing;
  }

  async ready(): Promise<void> {
    await this.prepare();
    if (this.turn) return;
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(30_000)]);
    signal.throwIfAborted();
    const backend = this.backend;
    const startup = backend.ready?.();
    if (!startup) return;
    try {
      await abortable(startup, signal);
      const epoch = backend.startupEpoch;
      if (this.verified?.backend !== backend || this.verified.epoch !== epoch) {
        this.verified = { backend, epoch };
        this.starts++;
      }
    } catch (error) {
      await this.abort();
      throw error;
    }
  }

  send(input: TurnInput): BaseTurnHandle {
    if (this.closed || this.turn || this.backend.isRunning)
      throw new Error(this.closed ? "Session is closed" : "Session is busy");
    const handle = new BaseTurnHandle(input.inputId ?? randomUUID());
    const turn: NativeTurn = { handle, signal: this.lifetime.signal, spec: this.spec };
    this.turn = turn;
    const run = async () => {
      try {
        if (input.attachments?.length) throw new Error("This harness does not accept attachments");
        await this.prepare();
        turn.signal.throwIfAborted();
        const idleMs = turnIdleTimeout(this.launch);
        const backend = this.backend;
        handle.watch(
          idleMs,
          () => void this.stall(turn, idleMs),
          () => (backend.pendingApprovals?.length ?? 0) > 0,
        );
        await this.backend.send(input.text);
        if (this.turn === turn && !this.backend.isRunning) {
          this.emit({ kind: "error", content: "Harness ended the turn without a result" });
        }
      } catch (error) {
        if (this.turn === turn) this.emit({ kind: "error", content: errorMessage(error) });
      }
    };
    const sending = run().finally(() => {
      if (this.sending === sending) this.sending = undefined;
    });
    this.sending = sending;
    void sending;
    return handle;
  }

  // A wedged harness otherwise keeps the session busy until someone stops it by hand. The
  // turn stays open until the harness has stopped, so a queued turn starts on a clean session.
  private async stall(turn: NativeTurn, idleMs: number): Promise<void> {
    if (this.turn !== turn || turn.stalled) return;
    turn.stalled = true;
    await this.abort("user");
    if (this.turn === turn)
      this.emit({ kind: "error", code: "timeout", content: idleTimeoutMessage(idleMs) });
  }

  steer(input: TurnInput): Promise<boolean> {
    if (input.attachments?.length || this.closed) return Promise.resolve(false);
    return (
      this.backend.steer?.(input.text, input.inputId ?? randomUUID()) ?? Promise.resolve(false)
    );
  }

  async interrupt(): Promise<boolean> {
    if (await this.backend.interrupt?.()) return true;
    if (!this.turn || this.backend.isRunning) return false;
    await this.abort("user");
    return true;
  }

  async abort(reason?: AbortReason): Promise<void> {
    this.lifetime.abort(new Error("Harness turn aborted"));
    this.backend.abort(reason === "user" || reason === undefined ? "user" : "restart");
    if (this.turn) this.emit({ kind: "result", content: "", interrupted: true });
    await Promise.allSettled([
      this.preparing,
      this.sending,
      this.backend.stopped?.(),
      this.bridge?.close(),
    ]);
    this.bridge = undefined;
    this.preparing = undefined;
    if (!this.closed) this.lifetime = new AbortController();
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.abort("shutdown");
    this.listeners.clear();
    this.backend.removeAllListeners();
  }

  configure(patch: SessionPatch): ReturnType<Session["configure"]> {
    return configureSession(this.spec, patch, (next) => {
      const previous = this.spec;
      this.spec = next;
      if (!this.reset && !this.applyInPlace(previous, next)) this.reset = true;
    });
  }

  // Model, effort and fast mode reach a live backend through its setters. Anything else, a
  // backend without the needed setter, or a restart already under way restarts it before the
  // next turn, so the new backend is built from the latest spec.
  private applyInPlace(previous: SessionSpec, next: SessionSpec): boolean {
    const backend = this.backend;
    if (
      this.restarting ||
      !isDeepStrictEqual(previous.env, next.env) ||
      previous.systemPrompt !== next.systemPrompt ||
      previous.goal !== next.goal
    )
      return false;
    const model = previous.model !== next.model;
    const effort = !model && previous.effort !== next.effort;
    const fast = !model && previous.fast !== next.fast;
    if (
      (model && (next.model === undefined || !backend.setModel)) ||
      (effort && (next.effort === undefined || !backend.setEffort)) ||
      (fast && !backend.setFastMode)
    )
      return false;
    if (model) backend.setModel?.(next.model!, next.effort, next.fast ?? false);
    if (effort) backend.setEffort?.(next.effort!);
    if (fast) backend.setFastMode?.(next.fast ?? false);
    return true;
  }

  setMcpServers(mcpServers: Readonly<Record<string, McpServerSpec>>): Promise<void> {
    this.spec = { ...this.spec, mcpServers };
    this.reset = true;
    return Promise.resolve();
  }

  stopTask(taskId: string): Promise<void> {
    return this.backend.stopTask?.(taskId) ?? Promise.resolve();
  }

  cancelWake(): Promise<string | null> {
    return Promise.resolve(
      this.backend.cancelWake ? this.backend.cancelWake() : "No wake-up to cancel",
    );
  }

  state(): ReturnType<Session["state"]> {
    const backend = this.backend;
    return {
      runState: this.turn
        ? "working"
        : (backend.runState ?? (backend.isRunning ? "working" : "idle")),
      isRunning: !!this.turn || backend.isRunning,
      canSteer: backend.canSteer ?? false,
      interruptPending: backend.interruptPending ?? false,
      pendingApprovals: backend.pendingApprovals ?? [],
      effectiveEffort: backend.effectiveEffort ?? this.spec.effort ?? null,
      context: this.context,
      usage: usage(backend.getState().usage),
      backgroundTasks: backend.backgroundTaskList ?? [],
      wake: backend.wake ?? null,
    };
  }

  snapshot(): SessionSnapshot {
    const spec = snapshotSpec(this.spec);
    const state = this.backend.getState();
    const opaque = {
      ...this.initial?.opaque,
      panelInstructions: state.config.panelInstructions,
      pendingTaskNotes: state.pendingTaskNotes,
      mediaContext: state.mediaContext,
    };
    return {
      driver: this.driver,
      sessionId: state.sessionId,
      spec,
      usage: usage(state.usage),
      opaque,
    };
  }

  on(listener: (event: AvionicsEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
