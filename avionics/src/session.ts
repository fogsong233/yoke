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
  TurnResult,
  AvionicsEvent,
} from "./types";
import type { ProxySetting } from "./proxy";

export interface TurnHandle extends AsyncIterable<AvionicsEvent> {
  readonly id: string;
  readonly result: Promise<TurnResult>;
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
}

export interface DriverLaunchOptions {
  readonly executable?: string;
  readonly mcpServers?: Readonly<Record<string, McpServerSpec>>;
  readonly proxy?: ProxySetting;
}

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
  private readonly buffer: AvionicsEvent[] = [];
  private readonly waiters = new Set<() => void>();
  private closed = false;
  private resolveResult!: (res: TurnResult) => void;
  private textParts: string[] = [];

  constructor(id: string) {
    this.id = id;
    this.result = new Promise<TurnResult>((resolve) => {
      this.resolveResult = resolve;
    });
  }

  emit(event: AvionicsEvent): void {
    if (this.closed) return;
    if (event.kind === "text_delta" || event.kind === "text") {
      this.textParts.push(event.content);
    }
    this.buffer.push(event);
    this.wakeAll();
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
      });
    }
  }

  finish(result: TurnResult): void {
    if (this.closed) return;
    this.closed = true;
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
          if (this.closed) {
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
