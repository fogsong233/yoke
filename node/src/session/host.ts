import type { PluginNodeRequest, PluginScope } from "agent-team-wire/protocol/plugin";
import { Plugins } from "../plugins/runtime";
import type { PluginProxyConfig } from "../plugins/runner";
import { containsSecrets } from "../plugins/snapshot";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, lstatSync, chmodSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { taskConfig } from "agent-team-wire/protocol/task";
import type { Host, HostInfo, HostSessionHandle } from "agent-team-wire/protocol/host";
import type { ModelOption } from "agent-team-wire/presets";
import { ClaudeSession } from "./claude";
import type { SessionConfig, SessionState } from "agent-team-wire/protocol/session";
import { bridgeMcpServers, selectProxy, type McpBridge, type ProxyOptions } from "avionics";
import type { DriverLaunchOptions } from "avionics";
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
  private pluginBridges = new Map<string, McpBridge>();
  readonly plugins?: Plugins;
  onPluginEvent?: Host["onPluginEvent"];

  constructor(
    private readonly restrictDirectory: (dir: string) => void,
    id: string,
    label: string,
    private readonly shares?: () => HostInfo["shares"],
    private readonly base?: string,
    private readonly models?: () => readonly ModelOption[],
    private readonly proxyOptions?: () => ProxyOptions | undefined,
    private readonly pluginProxy?: () => PluginProxyConfig | undefined,
    private readonly envAllowlist?: () => readonly string[] | undefined,
  ) {
    this.plugins = base
      ? new Plugins(
          base,
          (scope, event) => this.onPluginEvent?.(scope, event) ?? Promise.resolve(false),
          pluginProxy,
          envAllowlist,
        )
      : undefined;
    this.id = id;
    this.label = label;
  }

  getInfo(): HostInfo {
    return {
      ...(this.plugins && { plugins: 1 as const }),
      id: this.id,
      label: this.label,
      type: this.type,
      connected: this.connected,
      ...(this.base && { taskChat: true }),
      ...(this.shares && { shares: this.shares() }),
      ...(this.models && { models: [...this.models()] }),
    };
  }

  pluginRequest(scope: PluginScope, request: PluginNodeRequest) {
    if (!this.plugins) throw Error("Project plugins unavailable");
    return this.plugins.request(scope, request);
  }

  closePlugins() {
    for (const bridge of this.pluginBridges.values()) void bridge.close();
    this.pluginBridges.clear();
    this.plugins?.close();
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
    if (this.plugins && !config.task) {
      const plugins = this.plugins;
      let scope: PluginScope | undefined;
      let hash: string | undefined;
      const send = session.send.bind(session);
      session.setPluginScope = (next) => {
        scope = next;
        if (scope) {
          try {
            plugins.project(scope);
          } catch {
            // A damaged plugin state cannot prevent an ordinary session from starting.
          }
        }
      };
      session.send = async (message, images) => {
        const mcp = (() => {
          try {
            return scope ? plugins.project(scope).mcp() : undefined;
          } catch {
            return undefined;
          }
        })();
        const identity = mcp?.hash && scope && scope.projectId + ":" + mcp.hash;
        if (identity !== hash) {
          const next =
            mcp && identity
              ? await bridgeMcpServers(
                  mcp.servers,
                  config.backend === "codex" || config.backend === "agy" ? ["stdio"] : ["http"],
                  {
                    filterReply: (reply) => {
                      if (
                        containsSecrets(
                          JSON.stringify(reply) ?? "",
                          undefined,
                          this.envAllowlist?.(),
                        )
                      )
                        throw Error("MCP output contains an environment secret");
                      return reply;
                    },
                  },
                )
              : undefined;
          if (this.sessions.get(id) !== session) {
            await next?.close();
            throw Error("Session closed");
          }
          const old = this.pluginBridges.get(id);
          if (next) this.pluginBridges.set(id, next);
          else this.pluginBridges.delete(id);
          const launch = { proxy, runtimeEnv, mcpServers: next?.servers };
          session.setLaunch(launch);
          hash = identity;
          await old?.close();
        }
        return send(message, images);
      };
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
      void this.pluginBridges.get(agentId)?.close();
      this.pluginBridges.delete(agentId);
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
