import type {
  AbortReason,
  CommandDescriptor,
  ConfigureResult,
  DriverCapabilities,
  DriverId,
  DriverProbe,
  McpServerSpec,
  ModelDescriptor,
  QuotaSnapshot,
  SessionPatch,
  SessionRuntimeState,
  SessionSnapshot,
  SessionSpec,
  TurnInput,
  TurnMetrics,
  TurnResult,
  AvionicsEvent,
} from "./types";
import type { ProxySetting } from "./proxy";
import type { ApprovalHandler } from "./acp/permissions";
import { TurnActivity, type ToolCall, type TurnState } from "./turn-state";

export interface TurnHandle extends AsyncIterable<AvionicsEvent> {
  readonly id: string;
  readonly result: Promise<TurnResult>;
  state(): TurnState;
  /** Replays the buffered events synchronously, then delivers each new event in emission order. */
  on(listener: (event: AvionicsEvent) => void): () => void;
  /** Snapshot of elapsed times observed so far, when supported by the driver. */
  readonly metrics?: TurnMetrics;
}

export interface Session {
  readonly id: string;
  readonly driver: DriverId;
  readonly capabilities: DriverCapabilities;
  send(input: TurnInput): TurnHandle;
  steer(input: TurnInput): Promise<boolean>;
  interrupt(): Promise<boolean>;
  abort(reason?: AbortReason): Promise<void>;
  close(): Promise<void>;
  configure(patch: SessionPatch): Promise<ConfigureResult>;
  setMcpServers(servers: Readonly<Record<string, McpServerSpec>>): Promise<void>;
  stopTask(taskId: string): Promise<void>;
  cancelWake(): Promise<string | null>;
  state(): SessionRuntimeState;
  snapshot(): SessionSnapshot;
  on(listener: (event: AvionicsEvent) => void): () => void;
  ready?(): Promise<void>;
  readonly startupEpoch?: number;
  /** Driver work that could be lost by replacing an otherwise idle session. */
  readonly hasPendingWork?: boolean;
}

export interface DriverLaunchOptions {
  readonly approve?: ApprovalHandler;
  readonly executable?: string;
  readonly args?: readonly string[];
  readonly runtimeEnv?: Readonly<Record<string, string>>;
  readonly sdkEntrypoint?: string;
  readonly mcpServers?: Readonly<Record<string, McpServerSpec>>;
  readonly proxy?: ProxySetting;
  /**
   * Stop a turn that shows no events for this long while no tool or subagent is running.
   * Defaults to DEFAULT_TURN_IDLE_TIMEOUT_MS; 0 disables the watchdog.
   */
  readonly turnIdleTimeoutMs?: number;
}

export const DEFAULT_TURN_IDLE_TIMEOUT_MS = 15 * 60_000;

export interface Driver {
  readonly id: DriverId;
  readonly capabilities: DriverCapabilities;
  probe(): Promise<DriverProbe>;
  models(): Promise<readonly ModelDescriptor[]>;
  quota(): Promise<readonly QuotaSnapshot[]>;
  commands(cwd: string): Promise<readonly CommandDescriptor[]>;
  open(spec: SessionSpec, launch?: DriverLaunchOptions): Session;
  resume(snapshot: SessionSnapshot, launch?: DriverLaunchOptions): Session;
}

export class BaseTurnHandle implements TurnHandle {
  readonly id: string;
  readonly result: Promise<TurnResult>;
  private readonly startedAt = performance.now();
  private readonly times: Partial<Record<keyof TurnMetrics, number>> = {};
  private readonly buffer: AvionicsEvent[] = [];
  private listeners?: Set<(event: AvionicsEvent) => void>;
  private readonly waiters = new Set<() => void>();
  private readonly activity = new TurnActivity();
  private resolveResult!: (res: TurnResult) => void;
  private textParts: string[] = [];
  private watchdog?: {
    readonly idleMs: number;
    readonly onStall: () => void;
    readonly busy?: () => boolean;
    timer?: NodeJS.Timeout;
  };

  constructor(id: string) {
    this.id = id;
    this.result = new Promise<TurnResult>((resolve) => {
      this.resolveResult = resolve;
    });
  }

  get metrics(): TurnMetrics {
    return { ...this.times };
  }

  state(): TurnState {
    return this.activity.snapshot(this.id);
  }

  tool(toolUseId: string): ToolCall | undefined {
    return this.activity.tool(toolUseId);
  }

  /**
   * Calls onStall once no event arrives for idleMs while no tool or subagent is running and
   * busy, such as a pending approval, does not hold. Each event restarts the wait. The
   * watchdog fires at most once. A non-positive idleMs leaves the turn unwatched.
   */
  watch(idleMs: number, onStall: () => void, busy?: () => boolean): void {
    if (!(idleMs > 0) || this.activity.done) return;
    clearTimeout(this.watchdog?.timer);
    this.watchdog = { idleMs, onStall, busy };
    this.arm();
  }

  private arm(): void {
    const watchdog = this.watchdog;
    if (!watchdog) return;
    clearTimeout(watchdog.timer);
    watchdog.timer = setTimeout(() => {
      if (this.watchdog !== watchdog || this.activity.done) return;
      if (this.activity.busy() || watchdog.busy?.()) {
        this.arm();
        return;
      }
      this.watchdog = undefined;
      watchdog.onStall();
    }, watchdog.idleMs);
    watchdog.timer.unref?.();
  }

  on(listener: (event: AvionicsEvent) => void) {
    for (const event of this.buffer) listener(event);
    if (!this.activity.done) (this.listeners ??= new Set()).add(listener);
    return () => {
      this.listeners?.delete(listener);
    };
  }

  emit(event: AvionicsEvent): void {
    if (this.activity.done) return;
    this.activity.observe(event);
    const isText = event.kind === "text_delta" || (event.kind === "text" && !event.streamed);
    const firstText = isText && this.times.firstTextMs === undefined && event.content.trim() !== "";
    const firstTool = event.kind === "tool_use" && this.times.firstToolMs === undefined;
    if (this.times.firstEventMs === undefined || firstText || firstTool) {
      const elapsed = performance.now() - this.startedAt;
      this.times.firstEventMs ??= elapsed;
      if (firstText) this.times.firstTextMs = elapsed;
      if (firstTool) this.times.firstToolMs = elapsed;
    }
    if (isText) this.textParts.push(event.content);
    this.buffer.push(event);
    this.arm();
    this.wakeAll();
    const listeners = this.listeners;
    if (event.kind === "result") {
      this.finish({
        content: event.content || this.textParts.join(""),
        interrupted: Boolean(event.interrupted),
        context: event.context,
        effort: event.effort,
        thinking: event.thinking,
      });
    } else if (event.kind === "error") {
      this.finish({
        content: this.textParts.join(""),
        interrupted: false,
        error: event.content,
        ...(event.code && { errorCode: event.code }),
      });
    }
    if (listeners) {
      for (const listener of [...listeners]) listener(event);
    }
  }

  finish(result: TurnResult): void {
    if (this.activity.done) return;
    this.activity.finish(result);
    clearTimeout(this.watchdog?.timer);
    this.watchdog = undefined;
    this.listeners = undefined;
    this.times.durationMs = performance.now() - this.startedAt;
    this.textParts.length = 0;
    this.resolveResult(result);
    this.wakeAll();
  }

  private wakeAll(): void {
    if (!this.waiters.size) return;
    for (const wake of this.waiters) wake();
    this.waiters.clear();
  }

  [Symbol.asyncIterator](): AsyncIterator<AvionicsEvent> {
    let index = 0;
    return {
      next: async (): Promise<IteratorResult<AvionicsEvent>> => {
        while (true) {
          if (index < this.buffer.length) {
            return { value: this.buffer[index++], done: false };
          }
          if (this.activity.done) {
            return { value: undefined, done: true };
          }
          await new Promise<void>((resolve) => {
            this.waiters.add(resolve);
          });
        }
      },
    };
  }
}
