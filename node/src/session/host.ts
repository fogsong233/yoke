import { statePath } from "../platform/state-storage";
import type { PluginNodeRequest, PluginScope } from "yoke-wire/protocol/plugin";
import { Plugins } from "../plugins/runtime";
import type { PluginProxyConfig } from "../plugins/runner";
import { containsSecrets } from "../plugins/snapshot";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { existsSync, mkdirSync, lstatSync, chmodSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { taskConfig } from "yoke-wire/protocol/task";
import type { Host, HostInfo, HostProbeRequest, HostSessionHandle } from "yoke-wire/protocol/host";
import type { ModelOption } from "yoke-wire/presets";
import type { SessionConfig, SessionState } from "yoke-wire/protocol/session";
import {
  BUILTIN_CAPABILITIES,
  DubiasDetectorStore,
  acpCapabilities,
  createBuiltinDrivers,
  probeHarnessModel,
  probeModel,
  bridgeMcpServers,
  createNativeHost,
  selectProxy,
  type Driver,
  type DriverId,
  type McpBridge,
  type NativeHostSession,
  type DriverLaunchOptions,
  type HarnessRuntime,
  type HarnessLease,
  type ProxyOptions,
  type ProxySetting,
} from "avionics";
import {
  fingerprintSyncOutcome,
  probeOutcome,
  type FingerprintProgressListener,
  type FingerprintSyncOutcome,
  type ProbeOutcome,
} from "yoke-wire/protocol/usage";
import { panelSessions } from "./panel-sessions";

type LocalSession = HostSessionHandle &
  Pick<
    NativeHostSession,
    | "setLaunch"
    | "setIdleReapMs"
    | "stopped"
    | "ready"
    | "hasPendingWork"
    | "emit"
    | "usesInjectedRuntime"
  >;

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
  private readonly runtime: ReturnType<typeof createNativeHost>;
  private readonly dubiasStore?: DubiasDetectorStore;
  private probeRunning = false;
  private syncRunning = false;
  private nextProbeAt = 0;
  private idleReapMs = 0;
  readonly id: string;
  readonly label: string;
  readonly type = "local" as const;
  readonly connected = true;
  private sessions = new Map<string, LocalSession>();
  private pluginBridges = new Map<string, McpBridge>();
  private leases = new Map<string, HarnessLease>();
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
    private readonly harnesses?: HarnessRuntime,
    fingerprintStore?: DubiasDetectorStore,
    bankProxy?: () => ProxySetting | undefined,
  ) {
    this.runtime = createNativeHost({
      models,
      sessions: panelSessions,
      hostTasks: true,
      harnesses,
    });
    this.dubiasStore =
      fingerprintStore ??
      (base
        ? new DubiasDetectorStore({
            cachePath: statePath(base, "fingerprints", "lmfpd-data.bin"),
            proxy: () => this.proxyOptions?.()?.proxy ?? bankProxy?.(),
          })
        : undefined);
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

  async syncFingerprintData(
    options: { force?: boolean },
    signal: AbortSignal,
    onProgress?: FingerprintProgressListener,
  ): Promise<FingerprintSyncOutcome> {
    if (signal.aborted) return { status: "cancelled" };
    if (!this.dubiasStore) return { status: "unsupported" };
    if (this.syncRunning) return { status: "busy" };
    this.syncRunning = true;
    const deadline = AbortSignal.timeout(115_000);
    const scope = AbortSignal.any([signal, deadline]);
    let detail = "Checking fingerprint bank";
    try {
      const result = await this.dubiasStore.sync({
        force: options.force,
        signal: scope,
        onProgress: (progress) => {
          detail = {
            checking: "Checking fingerprint bank",
            downloading: "Downloading fingerprint bank",
            verifying: "Verifying fingerprint bank",
          }[progress.phase];
          if (!scope.aborted) onProgress?.(progress);
        },
      });
      return fingerprintSyncOutcome.parse({ status: "synced", ...result });
    } catch {
      return {
        status: signal.aborted ? "cancelled" : deadline.aborted ? "timeout" : "failed",
        ...(!signal.aborted && { detail }),
      };
    } finally {
      this.syncRunning = false;
    }
  }

  async probeModel(
    request: HostProbeRequest,
    signal: AbortSignal,
    onProgress?: FingerprintProgressListener,
  ): Promise<ProbeOutcome> {
    if (signal.aborted) return { status: "cancelled" };
    if (this.probeRunning) return { status: "busy" };
    if (performance.now() < this.nextProbeAt) return { status: "rate-limited" };
    if (request.endpoint) {
      const { endpoint } = request;
      const key = endpoint.api_key_env && process.env[endpoint.api_key_env];
      if (endpoint.api_key_env && !key) return { status: "unsupported" };
      const targetModel = endpoint.api_model ?? request.model;
      this.probeRunning = true;
      this.nextProbeAt = performance.now() + 15_000;
      try {
        const result = await probeModel(endpoint, targetModel, key, signal, undefined, onProgress);
        return probeOutcome.parse(result);
      } catch {
        return { status: signal.aborted ? "cancelled" : "failed" };
      } finally {
        this.probeRunning = false;
      }
    }
    const sessionConfig = request.agentId
      ? this.sessions.get(request.agentId)?.getState().config
      : undefined;
    const backend = sessionConfig ? (sessionConfig.backend ?? "claude") : request.backend;
    if (!backend) return { status: "unsupported" };
    let driver: Driver | undefined;
    let driverId: DriverId;
    let sessionModel: string | null | undefined;
    if (backend === "acp") {
      const route = this.harnesses?.customModels().find((item) => item.id === request.model);
      if (!route || !this.harnesses?.status(route.driver).available) {
        return { status: "unsupported" };
      }
      driver = this.harnesses.acp(route.driver);
      driverId = route.driver;
      sessionModel = route.model ?? null;
    } else {
      driver = createBuiltinDrivers(this.harnesses, this.models).find(
        (item) => item.id === backend,
      );
      driverId = backend;
    }
    if (!driver) return { status: "unsupported" };
    const options = this.proxyOptions?.();
    const runtimeEnv = pythonPath(process.env);
    this.probeRunning = true;
    let lease: HarnessLease | undefined;
    let startedProbe = false;
    try {
      let selected: DriverLaunchOptions | undefined;
      if (this.harnesses && backend !== "acp") {
        const deadline = AbortSignal.timeout(15_000);
        try {
          selected = await this.harnesses.launchForTurn(driverId, {
            signal: AbortSignal.any([signal, deadline]),
          });
        } catch {
          if (signal.aborted) return { status: "cancelled" };
          return {
            status: deadline.aborted ? "timeout" : "unsupported",
            detail: "Preparing harness runtime",
          };
        }
        lease = this.harnesses.retain(driverId, selected, () => false);
      }
      signal.throwIfAborted();
      const proxy = selected?.proxy ?? (options && selectProxy(options, driverId));
      const mergedEnv =
        runtimeEnv || selected?.runtimeEnv ? { ...runtimeEnv, ...selected?.runtimeEnv } : undefined;
      const launch: DriverLaunchOptions | undefined =
        selected || mergedEnv ? { ...selected, runtimeEnv: mergedEnv } : undefined;
      startedProbe = true;
      const result = await probeHarnessModel({
        driver,
        driverId,
        model: request.model,
        ...(sessionModel !== undefined && { sessionModel }),
        models: this.models?.(),
        onProgress,
        fast: request.fast ?? sessionConfig?.fast,
        env: request.providerEnv ?? sessionConfig?.providerEnv,
        proxy,
        launch,
        store: this.dubiasStore,
        ...(request.count !== undefined && { count: request.count }),
        ...(request.strict !== undefined && { strict: request.strict }),
        signal,
      });
      return probeOutcome.parse(result);
    } catch {
      return signal.aborted
        ? { status: "cancelled" }
        : { status: "failed", detail: "Preparing harness probe" };
    } finally {
      if (startedProbe) this.nextProbeAt = performance.now() + 15_000;
      await lease?.release().catch(() => {});
      this.probeRunning = false;
    }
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
    return this.attach(agentId, this.runtime.open(config), config);
  }

  restoreSession(agentId: string, state: SessionState): HostSessionHandle {
    if (state.config.task)
      state = { ...state, config: this.withTaskDirectory(agentId, state.config) };
    return this.attach(agentId, this.runtime.resume(state), state.config);
  }

  private attach(id: string, session: LocalSession, config: SessionConfig): LocalSession {
    const options = this.proxyOptions?.();
    const backend = config.backend ?? "claude";
    const proxy = options && selectProxy(options, backend);
    const runtimeEnv = pythonPath(process.env);
    const capabilities = backend === "acp" ? acpCapabilities : BUILTIN_CAPABILITIES[backend];
    let launch: DriverLaunchOptions = { proxy, runtimeEnv };
    let launched = false;
    if (proxy !== undefined || runtimeEnv) session.setLaunch(launch);
    const send = session.send.bind(session);
    const abort = session.abort.bind(session);
    let updateTools: (() => Promise<void>) | undefined;
    if (this.plugins && !config.task) {
      const plugins = this.plugins;
      let scope: PluginScope | undefined;
      let bound: { projectId: string; hash: string } | undefined;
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
      updateTools = async () => {
        const mcp = (() => {
          try {
            return scope ? plugins.project(scope).mcp() : undefined;
          } catch {
            return undefined;
          }
        })();
        const identity =
          mcp?.hash && scope ? { projectId: scope.projectId, hash: mcp.hash } : undefined;
        if (identity?.projectId !== bound?.projectId || identity?.hash !== bound?.hash) {
          const next =
            mcp && identity
              ? await bridgeMcpServers(mcp.servers, [capabilities.mcp[0]], {
                  filterReply: (reply) => {
                    if (
                      containsSecrets(JSON.stringify(reply) ?? "", undefined, this.envAllowlist?.())
                    )
                      throw Error("MCP output contains an environment secret");
                    return reply;
                  },
                })
              : undefined;
          if (this.sessions.get(id) !== session) {
            await next?.close();
            throw Error("Session closed");
          }
          const old = this.pluginBridges.get(id);
          if (next) this.pluginBridges.set(id, next);
          else this.pluginBridges.delete(id);
          bound = identity;
          await old?.close();
        }
      };
    }
    if (updateTools || this.harnesses) {
      let pending: symbol | undefined;
      const nativeInterrupt = session.interrupt?.bind(session);
      session.abort = (reason) => {
        pending = undefined;
        abort(reason);
      };
      session.interrupt = () => {
        if (pending) {
          session.abort("user");
          session.emit("event", { kind: "result", content: "", interrupted: true });
          return Promise.resolve(true);
        }
        return nativeInterrupt?.() ?? Promise.resolve(false);
      };
      session.send = async (message, images) => {
        if (pending || session.isRunning) throw Error("Session is busy");
        const turn = Symbol();
        pending = turn;
        const active = () => pending === turn && this.sessions.get(id) === session;
        try {
          await updateTools?.();
          if (!active()) return;
          const harness = this.harnesses;
          const model = session.getState().config.model;
          const route =
            backend === "acp"
              ? harness?.customModels().find((item) => item.id === model)?.driver
              : backend;
          const selected =
            harness && route
              ? await harness.launchForTurn(route, { injected: session.usesInjectedRuntime })
              : undefined;
          if (!active()) return;
          const oldLease = this.leases.get(id);
          const lease =
            harness && route && selected
              ? oldLease?.path === (selected.sdkEntrypoint ?? selected.executable)
                ? oldLease
                : harness.retain(
                    route,
                    selected,
                    () => !session.isRunning && !session.hasPendingWork,
                  )
              : undefined;
          if (lease) this.leases.set(id, lease);
          else this.leases.delete(id);
          const next = {
            ...selected,
            proxy: selected?.proxy ?? proxy,
            runtimeEnv:
              runtimeEnv || selected?.runtimeEnv
                ? { ...runtimeEnv, ...selected?.runtimeEnv }
                : undefined,
            mcpServers: this.pluginBridges.get(id)?.servers,
          };
          if (!isDeepStrictEqual(launch, next)) {
            if (launched) {
              const { mcpServers: _current, ...oldRuntime } = launch;
              const { mcpServers: _next, ...newRuntime } = next;
              if (backend !== "acp" && !isDeepStrictEqual(oldRuntime, newRuntime)) {
                abort("restart");
                await session.stopped?.();
                if (!active()) return;
              }
            }
            launch = next;
            session.setLaunch(next);
          }
          if (oldLease !== lease) await oldLease?.release();
          if (!active()) return;
          if (lease && session.ready) {
            try {
              await session.ready();
            } catch (error) {
              if (!active()) return;
              await lease.report(error instanceof Error ? error : new Error(String(error)));
              throw error;
            }
            if (active() && (!launched || lease !== oldLease)) await lease.report();
          }
          if (!active()) return;
          launched = true;
          pending = undefined;
          return send(message, images);
        } catch (error) {
          if (active()) throw error;
        } finally {
          if (pending === turn) pending = undefined;
        }
      };
    }
    this.sessions.set(id, session);
    session.setIdleReapMs?.(this.idleReapMs);
    return session;
  }

  private withTaskDirectory(id: string, config: SessionConfig) {
    if (!this.base) throw Error("Conversation directory unavailable");
    const safe = taskConfig(config.model ?? "", config, this.models?.());
    let dir = statePath(this.base);
    for (const segment of ["tasks", createHash("sha256").update(id).digest("hex")]) {
      dir = join(dir, segment);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (!lstatSync(dir).isDirectory()) throw Error("Invalid task directory");
      if (process.platform === "win32") this.restrictDirectory(dir);
      else chmodSync(dir, 0o700);
    }
    return { ...safe, cwd: dir };
  }

  destroySession(agentId: string): void {
    const s = this.sessions.get(agentId);
    if (s) {
      s.setIdleReapMs?.(0);
      s.abort();
      this.sessions.delete(agentId);
      const lease = this.leases.get(agentId);
      this.leases.delete(agentId);
      if (lease)
        void Promise.resolve(s.stopped?.())
          .then(() => lease.release())
          .catch(() => {});
      void this.pluginBridges.get(agentId)?.close();
      this.pluginBridges.delete(agentId);
    }
  }

  setIdleReapSeconds(seconds: number): void {
    const ms = seconds * 1000;
    if (ms === this.idleReapMs) return;
    this.idleReapMs = ms;
    for (const session of this.sessions.values()) session.setIdleReapMs?.(this.idleReapMs);
  }
}
