import type { ModelOption } from "../models";
import type { BuiltinDriverId } from "../types";
import { AgySession } from "./agy/session";
import { ClaudeSession } from "./claude/session";
import { CodexSession } from "./codex/session";
import { CursorSession } from "./cursor/session";
import { QoderSession } from "./qoder/session";
import type { NativeBackend } from "./shared/session";
import type { BackgroundTask, SessionConfig, SessionState } from "./shared/session-state";
import type { NativeToolset } from "./shared/tools";
import { AcpNativeSession } from "../acp/native-session";
import type { HarnessRuntime } from "../harness/runtime";

type Models = () => readonly ModelOption[];

export interface NativeHostSession extends NativeBackend {
  usage: SessionState["usage"];
  readonly usesInjectedRuntime?: boolean;
  readonly backgroundTaskList?: BackgroundTask[];
  send(message: string, images?: string[]): Promise<void>;
  steer?(message: string, inputId: string, images?: string[]): Promise<boolean>;
  setPanelTools(tools: NativeToolset | null): void;
  setIdleReapMs?(ms: number): void;
}

interface NativeSessionClass {
  new (config: SessionConfig, models?: Models, hostTasks?: boolean): NativeHostSession;
  fromState(state: SessionState, models?: Models, hostTasks?: boolean): NativeHostSession;
}

const builtins: Record<BuiltinDriverId, NativeSessionClass> = {
  claude: ClaudeSession,
  codex: CodexSession,
  cursor: CursorSession,
  agy: AgySession,
  qoder: QoderSession,
};

export interface NativeHostOptions {
  readonly models?: Models;
  readonly sessions?: Readonly<Partial<Record<BuiltinDriverId, NativeSessionClass>>>;
  readonly hostTasks?: boolean;
  readonly harnesses?: HarnessRuntime;
}

function nativeSessionClass(id: BuiltinDriverId, options: NativeHostOptions) {
  if (!Object.hasOwn(builtins, id)) throw new Error(`Unknown native driver: ${id}`);
  return options.sessions?.[id] ?? builtins[id];
}

export function restoreNativeSession(
  id: BuiltinDriverId,
  state: SessionState,
  options: NativeHostOptions = {},
): NativeHostSession {
  const Engine = nativeSessionClass(id, options);
  return Engine.fromState(state, options.models, options.hostTasks ?? false);
}

/** Native event interface for hosts which already own scheduling and persistence. */
export function createNativeHost(options: NativeHostOptions = {}) {
  function open(config: SessionConfig, state?: SessionState): NativeHostSession {
    const backend = config.backend ?? "claude";
    if (backend === "acp") {
      if (!options.harnesses) throw new Error("Custom harness registry unavailable");
      return new AcpNativeSession(config, options.harnesses, state);
    }
    const Engine = nativeSessionClass(backend, options);
    return state
      ? Engine.fromState(state, options.models, options.hostTasks ?? false)
      : new Engine(config, options.models, options.hostTasks ?? false);
  }
  return {
    open: (config: SessionConfig) => open(config),
    resume: (state: SessionState) => open(state.config, state),
  };
}
