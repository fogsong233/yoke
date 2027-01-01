import type { PluginEvent, PluginNodeRequest, PluginScope } from "./plugin";
import type {
  BackgroundTask,
  CommandInfo,
  ContextUsage,
  RateLimitSnapshot,
  RunState,
  SessionConfig,
  SessionState,
  StreamEvent,
  UsageStats,
} from "./session";
import type { PanelToolset } from "./panel-tools";
import type { ModelOption } from "../presets";
import type {
  DeviceUsagePricing,
  FingerprintProgressListener,
  FingerprintSyncOutcome,
  ProbeEndpoint,
  ProbeOutcome,
  TurnTelemetry,
} from "./usage";
interface SessionEvents {
  event: [StreamEvent];
  turnTelemetry: [TurnTelemetry, DeviceUsagePricing?, (() => void)?];
  commands: [CommandInfo[]];
  rateLimit: [{ rateLimitType?: string; resetsAt?: number }];
  steered: [inputId: string, aborted?: boolean];
  uncertain: [];
  deviceOffline: [];
  unread: [string[]];
  quota: [RateLimitSnapshot];
  backgroundTasks: [BackgroundTask[]];
  wake: [];
  wakeDue: [];
  runState: [RunState];
  activity: [string | null];
  context: [ContextUsage];
  unhandled: [unknown];
}

export interface HostSessionHandle {
  on<K extends keyof SessionEvents>(event: K, listener: (...args: SessionEvents[K]) => void): void;
  off<K extends keyof SessionEvents>(event: K, listener: (...args: SessionEvents[K]) => void): void;
  removeAllListeners(event?: string): void;
  sessionId: string | null;
  usage: UsageStats;
  readonly isRunning: boolean;
  // An idle session can still receive unsolicited events from a live transport.
  readonly canReleaseHistory?: boolean;
  // Richer than isRunning; sessions that don't track it fall back to it.
  readonly runState?: RunState;
  // Effort in force when none was set explicitly (backend default).
  readonly effectiveEffort?: string | null;
  // Live background tasks (Claude: background Bash, subagents, Monitor).
  readonly backgroundTaskList?: BackgroundTask[];
  // Claude: effort/fast the next turn runs with, and whether a changed one
  // waits for the process to become idle.
  readonly nextTurnOptions?: { model?: string; effort?: string; fast?: boolean };
  readonly optionsPending?: boolean;
  send(message: string, imageUrls?: string[]): Promise<void>;
  // Codex: a message for the running turn; false when no turn takes it.
  steer?(message: string, inputId: string, imageUrls?: string[]): Promise<boolean>;
  // Whether this backend supports native mid-turn steer (independent of temporary canSteer=false).
  readonly nativeSteer?: boolean;
  // False while the running turn takes no message (it waits to retry).
  readonly canSteer?: boolean;
  abort(by?: "user" | "restart"): void;
  setEffort?(level: string): void;
  setFastMode?(on: boolean): void;
  setModel?(model: string, effort: string | undefined, fast: boolean): void;
  setGoal?(goal: string | null): void;
  interrupt?(): Promise<boolean>;
  readonly interruptPending?: boolean;
  // Null once cancelled, else why it was not.
  cancelWake?(): string | null;
  readonly wake?: { at: number; reason: string } | null;
  // A wake-up the backend let pass (Claude), or a panel task's end (agy):
  // its prompt for the workspace to send, under `banner` if it names one.
  readonly wakeDue?: boolean;
  takeWake?(): { prompt: string; reason: string; banner?: string } | null;
  setPluginScope?(scope?: PluginScope): void;
  setPanelTools?(tools: PanelToolset | null): void;
  stopTask?(taskId: string): Promise<void>;
  simulateRateLimit?(info: { rateLimitType?: string; resetsAt?: number }): void;
  setProviderEnv?(env: Record<string, string> | undefined): void;
  getState(): SessionState;
  getContextUsage?(): Promise<Record<string, unknown> | null>;
  getUsageInfo?(): Promise<Record<string, unknown> | null>;
}

export interface HostInfo {
  plugins?: 1;
  taskChat?: boolean;
  codexOnly?: boolean;
  shares?: import("./shares").ShareInfo[];
  models?: ModelOption[];
  id: string;
  label: string;
  type: "local" | "remote";
  connected: boolean;
}

export interface HostProbeRequest {
  agentId?: string;
  backend?: SessionConfig["backend"];
  model: string;
  fast?: boolean;
  providerEnv?: Record<string, string>;
  endpoint?: ProbeEndpoint;
  count?: number;
  strict?: boolean;
}

export interface Host {
  readonly id: string;
  readonly label: string;
  readonly type: "local" | "remote";
  readonly connected: boolean;
  getInfo(): HostInfo;
  probeModel?(
    request: HostProbeRequest,
    signal: AbortSignal,
    onProgress?: FingerprintProgressListener,
  ): Promise<ProbeOutcome>;
  syncFingerprintData?(
    options: { force?: boolean },
    signal: AbortSignal,
    onProgress?: FingerprintProgressListener,
  ): Promise<FingerprintSyncOutcome>;
  pluginRequest?(scope: PluginScope, request: PluginNodeRequest): Promise<unknown>;
  onPluginEvent?: (scope: PluginScope, event: PluginEvent) => Promise<boolean>;
  closePlugins?(): void;
  createSession(
    agentId: string,
    config: SessionConfig,
    account?: string,
    workspaceId?: string,
  ): HostSessionHandle;
  destroySession(agentId: string): void;
  restoreSession(
    agentId: string,
    state: SessionState,
    account?: string,
    workspaceId?: string,
  ): HostSessionHandle;
}

export class HostRegistry {
  private hosts = new Map<string, Host>();

  register(host: Host): void {
    this.hosts.set(host.id, host);
  }

  get(id: string): Host | undefined {
    return this.hosts.get(id);
  }

  getDefault(): Host | undefined {
    for (const host of this.hosts.values()) {
      if (host.type === "local") return host;
    }
    return this.hosts.values().next().value;
  }

  getAll(): Host[] {
    return [...this.hosts.values()];
  }

  getAllInfo(): HostInfo[] {
    return this.getAll().map((h) => h.getInfo());
  }
}
