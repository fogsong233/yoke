import { createHash } from "node:crypto";
import { existsSync, mkdirSync, lstatSync, chmodSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { taskConfig } from "agent-team-wire/protocol/task";
import type { Host, HostInfo, HostSessionHandle } from "agent-team-wire/protocol/host";
import type { ModelOption } from "agent-team-wire/presets";
import { ClaudeSession } from "./claude";
import type { SessionConfig, SessionState } from "agent-team-wire/protocol/session";
import { selectProxy, type ProxyOptions } from "yoke";
import type { DriverLaunchOptions } from "yoke";
import { CodexSession } from "./codex";
import { CursorSession } from "./cursor";
import { AgySession } from "./agy";

import { QoderSession } from "./qoder";

type LocalSession = HostSessionHandle & {
  setLaunch(options: DriverLaunchOptions): void;
  setIdleReapMs?(ms: number): void;
};

// Keep the original key casing on Windows: Node deduplicates Path/PATH on spawn.
export function pythonPath(env: NodeJS.ProcessEnv) {
  const win = process.platform === "win32";
  const key = (win && Object.keys(env).find((name) => name.toUpperCase() === "PATH")) || "PATH";
  const current = env[key]?.split(delimiter).filter(Boolean) ?? [];
  const roots = [env.VIRTUAL_ENV, env.CONDA_PREFIX, env.PYTHONHOME].filter(
    (root): root is string => !!root && isAbsolute(root),
  );
  const candidates = roots.map((root) =>
    win ? (root === env.VIRTUAL_ENV ? join(root, "Scripts") : root) : join(root, "bin"),
  );
  if (!win) candidates.push("/usr/local/bin", "/usr/bin");
  const extra = candidates.filter(
    (dir) => !current.includes(dir) && existsSync(join(dir, win ? "python.exe" : "python3")),
  );
  return extra.length ? { [key]: [...new Set([...current, ...extra])].join(delimiter) } : undefined;
}

export class LocalHost implements Host {
  private idleReapMs = 0;
  readonly id: string;
  readonly label: string;
  readonly type = "local" as const;
  readonly connected = true;
  private sessions = new Map<string, LocalSession>();

  constructor(
    private readonly restrictDirectory: (dir: string) => void,
    id: string,
    label: string,
    private readonly shares?: () => HostInfo["shares"],
    private readonly base?: string,
    private readonly models?: () => readonly ModelOption[],
    private readonly proxyOptions?: () => ProxyOptions | undefined,
  ) {
    this.id = id;
    this.label = label;
  }

  getInfo(): HostInfo {
    return {
      id: this.id,
      label: this.label,
      type: this.type,
      connected: this.connected,
      ...(this.base && { taskChat: true }),
      ...(this.shares && { shares: this.shares() }),
      ...(this.models && { models: [...this.models()] }),
    };
  }

  createSession(agentId: string, config: SessionConfig): HostSessionHandle {
    if (config.task) config = this.withTaskDirectory(agentId, config);
    const session =
      config.backend === "codex"
        ? new CodexSession(config, this.models)
        : config.backend === "cursor"
          ? new CursorSession(config)
          : config.backend === "agy"
            ? new AgySession(config, this.models)
            : config.backend === "qoder"
              ? new QoderSession(config)
              : new ClaudeSession(config);
    return this.attach(agentId, session, config);
  }

  private attach(id: string, session: LocalSession, config: SessionConfig): LocalSession {
    const options = this.proxyOptions?.();
    const proxy = options && selectProxy(options, config.backend ?? "claude");
    const runtimeEnv = pythonPath(process.env);
    if (proxy !== undefined || runtimeEnv) {
      const launch = { proxy, runtimeEnv };
      session.setLaunch(launch);
    }
    this.sessions.set(id, session);
    session.setIdleReapMs?.(this.idleReapMs);
    return session;
  }

  private withTaskDirectory(id: string, config: SessionConfig) {
    if (!this.base) throw Error("Conversation directory unavailable");
    const safe = taskConfig(config.model ?? "", config, this.models?.());
    let dir = this.base;
    for (const segment of [".agent-team", "tasks", createHash("sha256").update(id).digest("hex")]) {
      dir = join(dir, segment);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (!lstatSync(dir).isDirectory()) throw Error("Invalid task directory");
      if (segment !== ".agent-team") {
        if (process.platform === "win32") this.restrictDirectory(dir);
        else chmodSync(dir, 0o700);
      }
    }
    return { ...safe, cwd: dir };
  }

  destroySession(agentId: string): void {
    const s = this.sessions.get(agentId);
    if (s) {
      s.setIdleReapMs?.(0);
      s.abort();
      this.sessions.delete(agentId);
    }
  }

  restoreSession(agentId: string, state: SessionState): HostSessionHandle {
    if (state.config.task)
      state = { ...state, config: this.withTaskDirectory(agentId, state.config) };
    const session =
      state.config.backend === "codex"
        ? CodexSession.fromState(state, this.models)
        : state.config.backend === "cursor"
          ? CursorSession.fromState(state)
          : state.config.backend === "agy"
            ? AgySession.fromState(state, this.models)
            : state.config.backend === "qoder"
              ? QoderSession.fromState(state)
              : ClaudeSession.fromState(state);
    return this.attach(agentId, session, state.config);
  }

  setIdleReapSeconds(seconds: number): void {
    const ms = seconds * 1000;
    if (ms === this.idleReapMs) return;
    this.idleReapMs = ms;
    for (const session of this.sessions.values()) session.setIdleReapMs?.(this.idleReapMs);
  }
}
