import {
  deviceUsagePricing,
  probeNodeRequest,
  turnTelemetry,
  usageDeliveryReceipt,
  type TurnTelemetry,
} from "yoke-wire/protocol/usage";
import { configurationFile } from "yoke-wire/runtime-storage";
import { pluginNodeEnvelope, pluginScope } from "yoke-wire/protocol/plugin";
import { PdfJobs } from "./pdf-jobs";
import { binding } from "yoke-wire/protocol/task-search";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { HarnessRuntime } from "avionics";
import { harnessSettingsFailure } from "yoke-wire/protocol/harness";
import { harnessModels } from "./harnesses";
import { WebSocket } from "ws";
import { z } from "zod";
import { Channel } from "yoke-wire/protocol/channel";
import {
  events,
  snapshot,
  type DeviceSettings,
  type RemoteToolset,
} from "yoke-wire/protocol/device";
import { LocalHost } from "./session/host";
import type { Host, HostSessionHandle } from "yoke-wire/protocol/host";
import type { SessionState } from "yoke-wire/protocol/session";
import { nodeProxy, type NodeConfig } from "yoke-wire/config";
import { providerNameForModel, sessionEnvironment } from "yoke-wire/environment";
import { BrowserController } from "./browser/setup";
import { ModelDiscovery, type ModelDiscoveryOptions } from "./models";
import { QuotaMonitor } from "./quota";
import { deviceFile } from "./repo/device-file";
import { DeviceShares } from "./shares";
import { sharedRead, shareRef } from "yoke-wire/protocol/shares";
import { rtcCommand, type TransferRequest } from "yoke-wire/protocol/transfer";
import {
  peerOwner,
  poolCommand,
  poolLinkCommand,
  principalId,
} from "yoke-wire/transport/pool-signal";
import type { DeviceServices, PortableSource } from "./runtime";
import { DeviceSurfaces } from "./surface/devices";
import { browserOwner } from "yoke-wire/transport/peer-owner";
import * as K from "yoke-wire/kernel/bindings";
import { AgentSession } from "yoke-wire/kernel/machines";

function nodeAgent(node: NodeConfig) {
  if (new URL(node.url).protocol === "ws:") return new http.Agent();
  const env = process.env;
  const proxyEnv = node.proxy
    ? { HTTPS_PROXY: node.proxy }
    : {
        HTTPS_PROXY: nodeProxy(env.https_proxy || env.HTTPS_PROXY || undefined),
        NO_PROXY: env.no_proxy || env.NO_PROXY,
      };
  return new https.Agent({ proxyEnv });
}

const actions = K.AGENT_ACTIONS.split("/");
type Entry = { s: HostSessionHandle; account?: string; machine: AgentSession };
export class ExecutionNode {
  private readonly probes = new Map<string, AbortController>();
  private readonly fingerprintSyncs = new Map<string, AbortController>();
  private usageCenter = "";
  private usageReady = false;
  private usageFlight?: Channel;
  private searches = new Map<string, () => void>();
  private source?: PortableSource;
  private subscribed = false;
  private config;
  private agent;
  private channel: Channel;
  private sessions = new Map<string, Entry>();
  private browser: BrowserController;
  private surface?: DeviceSurfaces;
  private desktopBlocked = false;
  onDesktopChanged?: (enabled: boolean) => void;
  private quota: QuotaMonitor;
  private modelDiscovery: ModelDiscovery;
  private harnesses: HarnessRuntime;
  private host: Host;
  private portableHost?: Host;
  private system: ReturnType<DeviceServices["system"]>;
  private metrics: DeviceSettings["metrics"];
  private account: string | null;
  private timer?: NodeJS.Timeout;
  private refresh?: NodeJS.Timeout;
  private ws?: WebSocket;
  private stopped = false;
  private transferScope = new AbortController();
  private readonly shares: DeviceShares;
  private readonly pdf: PdfJobs;
  private reconnectTimer?: NodeJS.Timeout;

  get connected() {
    return this.channel.connected;
  }

  get desktopEnabled() {
    return this.config.liveBrowser?.desktop === true;
  }

  async setDesktop(enabled: boolean) {
    if (!enabled) {
      // A failed write must not let a later reload or reconnect restore capture.
      this.desktopBlocked = true;
      if (this.config.liveBrowser) this.config.liveBrowser.desktop = false;
      await this.surface?.revokeDesktop();
      this.onDesktopChanged?.(false);
      this.publish();
      return;
    }
    const next = this.services.loadConfig(this.base);
    if (next.serverEnabled || !next.node.enabled || !next.liveBrowser?.desktop)
      throw Error("Desktop permission unavailable");
    this.desktopBlocked = false;
    this.config.liveBrowser = next.liveBrowser;
    if (this.connected) {
      this.surface?.close();
      this.openSurface();
      this.surface?.announce();
      this.publish();
    }
  }

  constructor(
    private base: string,
    private readonly services: DeviceServices,
    host?: Host,
    modelOptions?: ModelDiscoveryOptions,
  ) {
    this.config = services.loadConfig(base);
    const { files, localEndpoint, openSource } = services;
    if (this.config.node.portable && !openSource) throw Error("Portable library unavailable");
    this.system = services.system();
    this.shares = new DeviceShares(base, localEndpoint);
    this.pdf = new PdfJobs(
      base,
      this.shares,
      files,
      localEndpoint,
      () => this.config.node.pdfimages,
    );
    this.agent = nodeAgent(this.config.node);
    this.account = services.loadDefaultAccount(base);
    this.channel = this.newChannel();
    const pluginProxy = () => this.config.harnessProxy?.proxy ?? this.config.node.proxy;
    const envAllowlist = () => this.config.node.plugin_env_allowlist;
    this.harnesses = new HarnessRuntime({
      config: () => this.config.harnesses,
      proxies: () => this.config.harnessProxy,
      directory: path.join(base, "harnesses"),
      onChange: () => this.modelDiscovery.applyMerged(),
    });
    this.modelDiscovery = new ModelDiscovery({
      ...modelOptions,
      decorate: (models) => harnessModels(this.harnesses, models),
      harness: this.harnesses,
      getCodexHome:
        modelOptions?.getCodexHome ??
        (modelOptions?.codexHome !== undefined ? undefined : () => this.config.node.codex_home),
      onChange: (models) => {
        modelOptions?.onChange?.(models);
        this.publish();
      },
    });
    this.host =
      host ??
      new LocalHost(
        files.restrictDirectory,
        "local",
        "Local",
        undefined,
        base,
        () => this.modelDiscovery.models,
        () => this.config.harnessProxy,
        pluginProxy,
        envAllowlist,
        this.harnesses,
      );
    this.host.onPluginEvent = (scope, event) =>
      this.channel.call<boolean>("plugin_event", { scope, event }, 10_000);
    this.browser = new BrowserController(base, files, {
      skipGlobalSideEffects: Boolean(process.env.VITEST),
    });
    void this.browser
      .init(this.config.browser)
      .catch(() => console.error("Node browser setup failed"));
    this.quota = new QuotaMonitor(
      () => this.config.accounts,
      () => this.config.node.codex_home,
      () => this.hasAgents("agy"),
      undefined,
      () => this.hasAgents("qoder"),
      () => {
        const common = this.config.harnessProxy?.proxy;
        if (common === false) return false;
        return common?.url ?? this.config.node.proxy;
      },
      this.harnesses,
    );
    if (this.config.node.portable && openSource) {
      this.portableHost =
        this.host instanceof LocalHost
          ? new LocalHost(
              files.restrictDirectory,
              "local",
              "Local",
              undefined,
              base,
              () => this.modelDiscovery.models,
              () => this.config.harnessProxy,
              pluginProxy,
              envAllowlist,
              this.harnesses,
            )
          : this.host;
      this.source = openSource(
        base,
        (frame) => this.publishFrame(frame),
        this.portableHost,
        (limits) => this.quota.noteCodex(limits),
      );
    }
    this.configureIdleReap();
    this.harnesses.prepareManaged();
    this.watch(base);
    this.connect();
  }
  private configureIdleReap() {
    const seconds = this.config.node.idle_reap_sec ?? 0;
    for (const host of new Set([this.host, this.portableHost]))
      if (host instanceof LocalHost) host.setIdleReapSeconds(seconds);
  }
  private hasAgents(backend: "agy" | "qoder") {
    return (
      this.source?.hasLocalAgents(backend) ||
      [...this.sessions.values()].some((e) => e.s.getState().config.backend === backend)
    );
  }
  private newChannel() {
    this.usageCenter = JSON.stringify([this.config.node.id, this.config.node.url]);
    return new Channel(
      (method, data) => this.handle(method, data),
      (online, reset) => {
        if (!online) {
          this.usageReady = false;
          this.surface?.close();
          this.surface = undefined;
          for (const stop of this.searches.values()) stop();
          this.transferScope.abort();
          this.transferScope = new AbortController();
        }
        this.subscribed = false;
        this.source?.setSubscribed(false);
        clearInterval(this.refresh);
        this.refresh = undefined;
        if (reset) this.disposeSessions();
        if (online) {
          this.shares.configure(this.config.node.shares, this.transferScope.signal);
          this.refresh = setInterval(() => {
            this.publish(true);
            void this.flushUsage();
          }, 10000);
          this.openSurface();
        }
      },
      {
        publish: () => this.publish(true),
        ready: () => {
          this.surface?.announce();
          this.usageReady = true;
          void this.flushUsage();
        },
      },
    );
  }
  private watch(base: string) {
    fs.watchFile(configurationFile(base, path.join), { interval: 2000 }, () => {
      this.reloadConfig(false);
    });
  }
  private reloadConfig(deferReconnect = false) {
    try {
      const next = this.services.loadConfig(this.base);
      if (!next.liveBrowser?.desktop) this.desktopBlocked = false;
      else if (this.desktopBlocked) next.liveBrowser.desktop = false;
      if (
        next.serverEnabled ||
        !next.node.enabled ||
        next.node.portable !== this.config.node.portable
      ) {
        if (deferReconnect) {
          if (this.desktopEnabled) void this.setDesktop(false).catch(() => {});
          console.error("Restart after changing node identity or portable mode");
          return;
        }
        throw Error("Restart after changing identity");
      }
      const move = next.node.url !== this.config.node.url || next.node.id !== this.config.node.id;
      const rotate = next.node.token !== this.config.node.token;
      const reroute = next.node.proxy !== this.config.node.proxy;
      const surfaceChanged =
        JSON.stringify(next.liveBrowser) !== JSON.stringify(this.config.liveBrowser);
      if (this.desktopEnabled && !next.liveBrowser?.desktop)
        void this.surface?.revokeDesktop().catch(() => {});
      const codexHomeChanged = next.node.codex_home !== this.config.node.codex_home;
      if (move && !rotate) throw Error("Use separate credentials for each center");
      if (move || reroute) this.agent = nodeAgent(next.node);
      this.config = next;
      this.harnesses.prepareManaged();
      this.modelDiscovery.applyMerged();
      this.onDesktopChanged?.(this.desktopEnabled);
      this.configureIdleReap();
      this.shares.configure(next.node.shares, this.transferScope.signal);
      if (codexHomeChanged) void this.modelDiscovery.refresh({ force: true });
      const reconnect = () => {
        if (this.stopped) return;
        if (move) {
          clearTimeout(this.timer);
          const ws = this.ws;
          this.ws = undefined;
          this.channel.close(true);
          if (ws?.readyState === WebSocket.CONNECTING) ws.terminate();
          this.disposeSessions();
          this.channel = this.newChannel();
          this.connect();
        } else if (rotate || reroute || surfaceChanged) {
          this.ws?.terminate();
        }
      };
      if (move || rotate || reroute || surfaceChanged) {
        if (deferReconnect) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(reconnect, 50);
          this.reconnectTimer.unref();
        } else {
          reconnect();
        }
      }
      this.quota.invalidate();
      void this.browser
        .apply(this.config.browser)
        .catch(() => console.error("Node browser setup failed"));
      this.apply();
    } catch {
      if (this.desktopEnabled) void this.setDesktop(false).catch(() => {});
      delete this.config.node.shares;
      this.shares.configure(undefined, this.transferScope.signal);
      this.publish();
      console.error("Check node config.toml");
    }
  }
  private connect() {
    const n = this.config.node;
    const ws = (this.ws = new WebSocket(n.url, {
      agent: this.agent,
      headers: {
        [K.NODE_ID_HEADER]: n.id,
        [K.NODE_KEEPALIVE_HEADER]: K.NODE_KEEPALIVE,
        Authorization: "Bearer " + n.token,
      },
      handshakeTimeout: K.NODE_CONNECT_MS,
    }));
    ws.on("open", () => {
      if (ws === this.ws && !this.stopped) this.channel.attach(ws, { nodeProfile: K.NODE_ACTIVE });
      else ws.terminate();
    });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      if (this.stopped || ws !== this.ws) return;
      const delay = this.channel.recordFailure(Math.floor(Math.random() * 1001));
      this.timer = setTimeout(() => this.connect(), delay);
    });
  }
  private publish(sample = false) {
    if (!this.channel?.connected) return;
    if (sample) {
      const { cpuUsage, memUsed, memTotal } = this.system.snapshot();
      this.metrics = { cpuUsage, memUsed, memTotal };
    }
    if (!process.env.VITEST) this.quota.refreshIfStale();
    this.channel.notify(
      "settings",
      {
        ...(this.pdf.program && { pdfImages: true }),
        taskChat: this.host.getInfo().taskChat ? true : undefined,
        plugins: this.host.getInfo().plugins,
        peerPool: 1,
        ...(this.surface?.media && { peerMedia: true }),
        transferWindow: K.maxWindow,
        shares: this.shares.list(),
        library: this.source?.id,
        metrics: this.metrics,
        accounts: Object.keys(this.config.accounts),
        projects: this.config.projects,
        defaultAccount: this.account,
        quota: this.quota.entries,
        models: this.modelDiscovery.models,
      },
      { replay: false },
    );
  }
  private openSurface() {
    const config = this.config.liveBrowser;
    if (config && !config.enabled && !config.desktop) return;
    const channel = this.channel;
    const surface = new DeviceSurfaces(
      this.base,
      this.config.node.id,
      config,
      this.transferScope.signal,
      (message) => {
        if (channel.connected && this.surface === surface) channel.notify(message.type, message);
      },
      this.services.files.restrictDirectory,
    );
    this.surface = surface;
  }
  private apply() {
    this.source?.apply();
    this.applySessions();
  }
  private applySessions() {
    if (this.account && !Object.hasOwn(this.config.accounts, this.account)) this.account = null;
    for (const { s, account } of this.sessions.values()) {
      const config = s.getState().config;
      s.setProviderEnv?.(
        sessionEnvironment(this.config, this.account, config.model ?? "", account, config.backend),
      );
    }
    this.publish();
  }
  private disposeSessions() {
    for (const id of this.sessions.keys()) this.destroySession(id);
  }
  private destroySession(id: string) {
    const entry = this.sessions.get(id);
    if (!entry || entry.machine.step(K.AGENT_DESTROY) !== K.AGENT_DESTROY) return;
    this.sessions.delete(id);
    entry.s.removeAllListeners();
    this.host.destroySession(id);
  }
  close() {
    this.stopped = true;
    this.transferScope.abort();
    clearTimeout(this.timer);
    clearTimeout(this.reconnectTimer);
    clearInterval(this.refresh);
    fs.unwatchFile(configurationFile(this.base, path.join));
    this.channel.close();
    this.ws?.terminate();
    this.disposeSessions();
    this.source?.close();
    this.services.closeUsageOutbox?.(this.base);
    for (const host of new Set([this.host, this.portableHost])) host?.closePlugins?.();
    this.browser.close();
    this.modelDiscovery.close();
    void this.harnesses.close();
  }
  private publishFrame(frame: Record<string, unknown>) {
    if (frame.type === "default_account") {
      this.account = this.services.loadDefaultAccount(this.base);
      this.applySessions();
      return;
    }
    if (!this.subscribed || !this.channel.connected || !this.source) return;
    if (
      typeof frame.type === "string" &&
      /^(workspace_(created|updated|deleted|archived|unarchived|git_update)|project_(updated|issues|deleted)|agent_(added|removed|idle|busy|updated)|message_done|workspace_seen)$/.test(
        frame.type,
      )
    ) {
      this.channel.notify("library_event", {
        id: this.source.id,
        frame: { type: "library_snapshot", ...this.source.snapshot() },
      });
      if (
        /^(workspace_(created|updated|deleted)|project_|agent_(added|removed|updated))/.test(
          frame.type,
        )
      )
        return;
    }
    this.channel.notify("library_event", { id: this.source.id, frame });
  }
  private handle(method: string, data: unknown): unknown {
    if (method.startsWith("surface_")) {
      const surface = this.surface;
      if (!surface) throw Error("Browser surface is disabled");
      if (method === "surface_peer_pool") {
        const { owner, command } = z
          .object({ owner: browserOwner, command: poolLinkCommand })
          .parse(data);
        return surface.signal(owner, command);
      }
      return surface.handle({ ...z.record(z.string(), z.unknown()).parse(data), type: method });
    }
    const { id, state, account, action, args, cwd, root, branch, commit } = data as {
      id: string;
      state: SessionState;
      account?: string;
      action: string;
      args: unknown[];
      cwd: string;
      root?: string;
      branch: string | null;
      commit: string;
    };
    switch (method) {
      case "fingerprint_rpc": {
        const request = probeNodeRequest.parse(data);
        if (request.type === "fingerprint_cancel") {
          this.probes.get(request.runId)?.abort();
          this.fingerprintSyncs.get(request.runId)?.abort();
          return;
        }
        if (request.type === "fingerprint_sync") {
          if (!this.host.syncFingerprintData) return { status: "unsupported" };
          if (this.fingerprintSyncs.size) return { status: "busy" };
          const controller = new AbortController();
          this.fingerprintSyncs.set(request.runId, controller);
          return this.host
            .syncFingerprintData(
              { force: request.force },
              AbortSignal.any([controller.signal, this.transferScope.signal]),
            )
            .finally(() => this.fingerprintSyncs.delete(request.runId));
        }
        const config = this.sessions.get(request.id)?.s.getState().config;
        const endpoint = Object.hasOwn(this.config.modelProbes ?? {}, request.model)
          ? this.config.modelProbes?.[request.model]
          : undefined;
        if (config?.model && config.model !== request.model) return { status: "model-changed" };
        const backend = config?.backend ?? request.backend;
        if (!this.host.probeModel || (!endpoint && !backend)) return { status: "unsupported" };
        if (this.probes.size) return { status: "busy" };
        const controller = new AbortController();
        this.probes.set(request.runId, controller);
        const providerEnv =
          config?.providerEnv ??
          (backend
            ? sessionEnvironment(this.config, this.account, request.model, undefined, backend)
            : undefined);
        return this.host
          .probeModel(
            {
              agentId: request.id,
              backend,
              model: request.model,
              effort: request.effort ?? config?.effort,
              fast: request.fast ?? config?.fast,
              providerEnv,
              endpoint,
              ...(request.count !== undefined && { count: request.count }),
              ...(request.strict !== undefined && { strict: request.strict }),
            },
            AbortSignal.any([controller.signal, this.transferScope.signal]),
          )
          .finally(() => this.probes.delete(request.runId));
      }
      case "usage_library":
        if (!this.subscribed || !this.source || this.source.id !== id)
          throw Error("Library unavailable");
        return this.source.usage(data, this.transferScope.signal);
      case "plugin_rpc": {
        const { scope, request } = pluginNodeEnvelope.parse(data);
        if (!this.host.pluginRequest) throw Error("Project plugins unavailable");
        return this.host.pluginRequest(scope, request);
      }
      case "plugin_scope": {
        const { scope } = z.object({ scope: pluginScope.optional() }).parse(data);
        this.sessions.get(id)?.s.setPluginScope?.(scope);
        return;
      }
      case "subscribe_library":
        if (!this.source || this.source.id !== id) throw Error("Unknown library");
        this.subscribed = true;
        this.source.setSubscribed(true);
        this.publishFrame({ type: "library_snapshot", ...this.source.snapshot() });
        return;
      case "library":
        if (!this.subscribed || !this.source || this.source.id !== id)
          throw Error("Library unavailable");
        return this.source.request(data);
      case "settings": {
        const body = (data as { body?: unknown }).body;
        return this.services
          .settings(this.base, body, this.modelDiscovery.models, {
            editable: this.config.node.allow_remote_harness_config === true,
            statuses: (config) => this.harnesses.statuses(config),
            install: (id) => this.harnesses.install(id),
          })
          .then((result) => {
            if (body !== undefined && !harnessSettingsFailure.safeParse(result).success)
              this.reloadConfig(true);
            return result;
          });
      }
      case "refresh_models":
        return this.modelDiscovery.refresh().then((models) => {
          this.publish();
          return { models };
        });
      case "account": {
        if (account && !Object.hasOwn(this.config.accounts, account))
          throw Error("Unknown account");
        this.account = account ?? null;
        this.services.saveDefaultAccount(this.base, this.account);
        this.apply();
        return;
      }
      case "bind_search": {
        const { library, ...permission } = data as Record<string, unknown>;
        if (!this.source || !this.subscribed || library !== this.source.id)
          throw Error("Wrong library");
        const b = binding.parse(permission);
        const grant = b.grant;
        const stop = this.source.bindSearch(
          b,
          (filter) => this.channel.call<string>("use_search", { grant, filter }, 17000),
          () => {
            this.searches.delete(grant);
            if (this.channel.connected)
              this.channel.notify("use_search", { grant }, { replay: false });
          },
        );
        this.searches.set(grant, stop);
        return;
      }
      case "end_search":
        return this.searches.get((data as { grant: string }).grant)?.();
      case "stop_metadata":
        return this.shares.cancelSearch((data as { grant: string }).grant);
      case "pdf_job":
        return this.pdf.handle(data, this.transferScope.signal);
      case "search_metadata":
        return this.shares.search(data);
      case "shared_file":
        return this.shares.read(sharedRead.parse(data));
      case "shared_transfer":
      case "shared_rtc":
      case "shared_peer_pool": {
        const q = data as {
          ref: unknown;
          principal: unknown;
          command: unknown;
          owner: unknown;
          request: TransferRequest;
        };
        const files = this.shares.endpoint(
          shareRef.parse(q.ref),
          principalId.parse(q.principal),
          this.transferScope.signal,
        );
        if (method === "shared_transfer") return files(q.request);
        if (method === "shared_rtc") return files.peer!.command(rtcCommand.parse(q.command));
        return files.peer!.pool!(peerOwner.parse(q.owner), poolCommand.parse(q.command));
      }
      case "file":
        return deviceFile(data as Parameters<typeof deviceFile>[0], this.base, this.services.repo);
      case "rtc": {
        const { command, principal } = data as { command: unknown; principal?: unknown };
        return this.services
          .localEndpoint(
            this.base,
            cwd,
            this.transferScope.signal,
            undefined,
            id,
            principalId.optional().parse(principal),
          )
          .peer!.command(rtcCommand.parse(command));
      }
      case "peer_pool": {
        const { command, principal, owner } = data as {
          command: unknown;
          principal?: unknown;
          owner: unknown;
        };
        return this.services.localEndpoint(
          this.base,
          cwd,
          this.transferScope.signal,
          undefined,
          id,
          principalId.optional().parse(principal),
          true,
        ).peer!.pool!(peerOwner.parse(owner), poolCommand.parse(command));
      }
      case "transfer": {
        const { request, principal } = data as { request: TransferRequest; principal?: unknown };
        return this.services.localEndpoint(
          this.base,
          cwd,
          this.transferScope.signal,
          undefined,
          id,
          principalId.optional().parse(principal),
        )(request);
      }
      case "dirs":
        return this.services.repo.completeDirs(cwd);
      case "resolve": {
        const dir = this.services.repo.resolveWorkspacePath(cwd, {
          root,
          createIfMissing: (data as { createIfMissing?: unknown }).createIfMissing === true,
        });
        if (!dir) throw Error("Not a directory: " + cwd);
        return { cwd: dir, root: this.services.repo.repositoryRoot(dir) };
      }
      case "git":
        return this.services.repo.gitStatus(cwd);
      case "pr":
        return this.services.repo.getPrInfo(cwd, branch);
      case "trees":
        return this.services.repo.gitWorktrees(cwd);
      case "head":
        return this.services.repo.gitHead(cwd);
      case "since":
        return this.services.repo.gitCommitsSince(cwd, commit);
      case "destroy":
        return this.destroySession(id);
      case "restore_task":
      case "restore": {
        const machine = this.sessions.get(id)?.machine ?? new AgentSession();
        const effect = machine.step(
          K.AGENT_RESTORE,
          Number(method === "restore_task"),
          Number(!!state.config.task),
          Number(!!state.usage && typeof state.usage === "object" && !Array.isArray(state.usage)),
        );
        if (effect === K.AGENT_IGNORE) return;
        if (effect !== K.AGENT_RESTORE) throw Error("Invalid task session");
        state.config.providerEnv = sessionEnvironment(
          this.config,
          this.account,
          state.config.model ?? "",
          account,
          state.config.backend,
        );
        const s = this.host.restoreSession(id, state);
        const entry: Entry = { s, account, machine };
        this.sessions.set(id, entry);
        const center = this.usageCenter;
        s.on("turnTelemetry", (raw) => {
          const telemetry = turnTelemetry.safeParse(raw).data;
          if (telemetry && this.sessions.get(id) === entry) this.recordUsage(center, id, telemetry);
        });
        for (const name of events)
          s.on(name, (...args: unknown[]) => this.publishEvent(id, entry, name, args));
        s.on("quota", (limits: Parameters<QuotaMonitor["noteCodex"]>[0]) => {
          this.quota.noteCodex(limits);
          this.publish();
        });
        return;
      }
      case "action": {
        const entry = this.sessions.get(id);
        if (!entry) throw Error("No such session");
        return this.action(id, entry, action, args);
      }
      default:
        throw Error("Unknown operation");
    }
  }
  private recordUsage(center: string, agentId: string, turn: TurnTelemetry) {
    try {
      const overrides = this.config.usagePricing;
      const relay = turn.requestedModel
        ? providerNameForModel(this.config.providers, turn.requestedModel)
        : undefined;
      const pricing = overrides && deviceUsagePricing.safeParse({ overrides, relay }).data;
      this.services.usageOutbox?.(this.base).record(center, { agentId, turn, pricing });
      void this.flushUsage();
    } catch (error) {
      console.error("Could not save device turn usage", error);
    }
  }

  private async flushUsage() {
    const channel = this.channel;
    if (
      !this.usageReady ||
      this.stopped ||
      this.usageFlight === channel ||
      !this.services.usageOutbox
    )
      return;
    const center = this.usageCenter;
    this.usageFlight = channel;
    try {
      const outbox = this.services.usageOutbox(this.base);
      while (this.usageReady && channel === this.channel && !this.stopped) {
        const entry = outbox.first(center);
        if (!entry) return;
        const receipt = usageDeliveryReceipt.parse(
          await channel.call("node_sync_usage", entry, 10_000),
        );
        if (this.stopped || receipt.id !== entry.turn.id || receipt.status === "retry") return;
        outbox.confirm(center, receipt.id);
      }
    } catch {
      // The local row can be sent again after a connection or storage failure.
    } finally {
      if (this.usageFlight === channel) this.usageFlight = undefined;
    }
  }

  private publishEvent(
    id: string,
    entry: Entry,
    name?: (typeof events)[number],
    args?: unknown[],
    reply?: { generation: number; command: number; interruptFailed: boolean },
  ) {
    const { s, machine } = entry;
    const kind = name === "event" && (args?.[0] as { kind?: string })?.kind;
    const event = reply
      ? K.AGENT_REPLY
      : name === "runState" || kind === "result" || kind === "error"
        ? K.AGENT_SETTLED
        : K.AGENT_STATUS;
    const effect = machine.step(
      event,
      reply?.generation ?? machine.generation,
      Number(s.isRunning),
      reply?.interruptFailed ? 0 : Number(s.interruptPending ?? -1),
      reply?.command,
    );
    if (effect !== K.AGENT_EMIT) return;
    // A task that ends during an agy turn becomes due on its terminal
    // snapshot, without a separate wakeDue event.
    const wake = name === "wakeDue" || s.wakeDue ? s.takeWake?.() : undefined;
    const status = snapshot(s);
    status.running = !!machine.running;
    status.interruptPending = !!machine.interrupting;
    status.canSteer &&= !status.interruptPending;
    this.channel.notify("event", { id, name, args, turn: machine.turn || undefined, status, wake });
  }
  private prompt(text: string, files: Record<string, string>) {
    for (const [source, data] of Object.entries(files)) {
      const name = path.win32.basename(source);
      if (!/^\d+-[a-z0-9]+\.[\w-]+$/.test(name)) throw Error("Invalid upload");
      const dir = path.join(this.base, "uploads");
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, name);
      fs.writeFileSync(dest, Buffer.from(data, "base64"), { mode: 0o600 });
      text = text.replaceAll(source, () => dest);
    }
    return text;
  }
  private async action(id: string, entry: Entry, action: string, args: unknown[]) {
    const { s, account, machine } = entry;
    const [v, b, c] = args;
    const command = actions.indexOf(action);
    let effect: number;
    switch (command) {
      case K.AGENT_SEND:
        if (typeof v !== "string") throw Error("Missing prompt");
        if (b != null && (typeof b !== "object" || Array.isArray(b)))
          throw Error("Invalid uploads");
        effect = machine.step(command, typeof c === "number" && Number.isSafeInteger(c) ? c : 0);
        break;
      case K.AGENT_STEER:
        effect = machine.step(
          command,
          Number(String(v).trim() === "/compact"),
          Number(!s.steer || s.canSteer === false),
        );
        break;
      case K.AGENT_INTERRUPT:
        effect = machine.step(command, Number(!s.interrupt));
        break;
      default:
        effect = machine.step(command);
    }
    const reply = {
      generation: machine.generation,
      command,
      interruptFailed: effect === K.AGENT_INTERRUPT,
    };
    try {
      switch (effect) {
        case K.AGENT_BUSY:
          throw Error("Session is busy");
        case K.AGENT_INVALID_TURN:
          throw Error("Invalid turn");
        case K.AGENT_FALSE:
          return false;
        case K.AGENT_TRUE:
          return true;
        case K.AGENT_SEND:
          return await s.send(this.prompt(String(v), (b ?? {}) as Record<string, string>));
        case K.AGENT_STEER:
          return await s.steer?.(
            this.prompt(String(v), (c ?? {}) as Record<string, string>),
            String(b),
          );
        case K.AGENT_ABORT:
          return s.abort(v === "restart" ? "restart" : "user");
        case K.AGENT_SESSION_ID:
          s.sessionId = v as string | null;
          return;
        case K.AGENT_USAGE:
          s.usage = v as SessionState["usage"];
          return;
        case K.AGENT_MODEL:
          s.setModel?.(String(v), (b as string) || undefined, !!c);
          s.setProviderEnv?.(
            sessionEnvironment(
              this.config,
              this.account,
              String(v),
              account,
              s.getState().config.backend,
            ),
          );
          return;
        case K.AGENT_EFFORT:
          return s.setEffort?.(String(v));
        case K.AGENT_FAST:
          return s.setFastMode?.(!!v);
        case K.AGENT_GOAL:
          return s.setGoal?.(v as string | null);
        case K.AGENT_INTERRUPT: {
          const ok = await s.interrupt?.();
          reply.interruptFailed = !ok;
          return ok;
        }
        case K.AGENT_STOP_TASK:
          return await s.stopTask?.(String(v));
        case K.AGENT_CANCEL_WAKE:
          return s.cancelWake?.();
        case K.AGENT_CONTEXT:
          return await s.getContextUsage?.();
        case K.AGENT_INFO:
          return await s.getUsageInfo?.();
        case K.AGENT_TOOLS: {
          const t = v as RemoteToolset | null;
          s.setPanelTools?.(
            t && {
              ...t,
              tools: t.tools.map(({ schema, ...tool }) => ({
                ...tool,
                shape: (z.fromJSONSchema(schema) as z.ZodObject).shape,
                handler: (args) =>
                  this.channel.call<string>(tool.transient ? "surface_tool" : "tool", {
                    id,
                    name: tool.name,
                    grantId: tool.grantId,
                    args,
                  }),
              })),
            },
          );
          return;
        }
        default:
          throw Error("Unsupported session action");
      }
    } finally {
      if (effect >= 0) this.publishEvent(id, entry, undefined, undefined, reply);
    }
  }
}
