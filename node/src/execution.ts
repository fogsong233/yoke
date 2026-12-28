import { pluginNodeEnvelope, pluginScope } from "agent-team-wire/protocol/plugin";
import { PdfJobs } from "./pdf-jobs";
import { binding } from "agent-team-wire/protocol/task-search";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { WebSocket } from "ws";
import { z } from "zod";
import { Channel } from "agent-team-wire/protocol/channel";
import {
  events,
  snapshot,
  type DeviceSettings,
  type RemoteToolset,
} from "agent-team-wire/protocol/device";
import { LocalHost } from "./session/host";
import type { Host, HostSessionHandle } from "agent-team-wire/protocol/host";
import type { SessionState } from "agent-team-wire/protocol/session";
import { nodeProxy, type NodeConfig } from "agent-team-wire/config";
import { sessionEnvironment } from "agent-team-wire/environment";
import { BrowserController } from "./browser/setup";
import { ModelDiscovery, type ModelDiscoveryOptions } from "./models";
import { QuotaMonitor } from "./quota";
import { deviceFile } from "./repo/device-file";
import { DeviceShares } from "./shares";
import { sharedRead, shareRef } from "agent-team-wire/protocol/shares";
import { rtcCommand, type TransferRequest } from "agent-team-wire/protocol/transfer";
import {
  peerOwner,
  poolCommand,
  poolLinkCommand,
  principalId,
} from "agent-team-wire/transport/pool-signal";
import type { DeviceServices, PortableSource } from "./runtime";
import { DesktopSurface } from "./browser/surface";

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

type Entry = { s: HostSessionHandle; account?: string; turn?: number };
export class ExecutionNode {
  private searches = new Map<string, () => void>();
  private source?: PortableSource;
  private subscribed = false;
  private config;
  private agent;
  private channel: Channel;
  private sessions = new Map<string, Entry>();
  private browser: BrowserController;
  private surface?: DesktopSurface;
  private quota: QuotaMonitor;
  private modelDiscovery: ModelDiscovery;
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
  private delay = 500;
  private reconnectTimer?: NodeJS.Timeout;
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
    this.modelDiscovery = new ModelDiscovery({
      ...modelOptions,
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
    return new Channel(
      (method, data) => this.handle(method, data),
      (online, reset) => {
        if (!online) {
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
          this.delay = 500;
          this.refresh = setInterval(() => this.publish(true), 10000);
          this.publish(true);
          this.openSurface();
        }
      },
    );
  }
  private watch(base: string) {
    fs.watchFile(path.join(base, "config.toml"), { interval: 2000 }, () => {
      this.reloadConfig(false);
    });
  }
  private reloadConfig(deferReconnect = false) {
    try {
      const next = this.services.loadConfig(this.base);
      if (
        next.serverEnabled ||
        !next.node.enabled ||
        next.node.portable !== this.config.node.portable
      ) {
        if (deferReconnect) {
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
      const codexHomeChanged = next.node.codex_home !== this.config.node.codex_home;
      if (move && !rotate) throw Error("Use separate credentials for each center");
      if (move || reroute) this.agent = nodeAgent(next.node);
      this.config = next;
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
      headers: { "x-agent-node": n.id, Authorization: "Bearer " + n.token },
      handshakeTimeout: 10000,
    }));
    ws.on("open", () => {
      if (ws === this.ws && !this.stopped) this.channel.attach(ws);
      else ws.terminate();
    });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      if (this.stopped || ws !== this.ws) return;
      this.timer = setTimeout(() => this.connect(), this.delay + Math.random() * 250);
      this.delay = Math.min(this.delay * 2, 15000);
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
    if (!config?.enabled) return;
    const channel = this.channel;
    const surface = new DesktopSurface(
      this.base,
      this.config.node.id,
      config,
      this.transferScope.signal,
      (message) => {
        if (channel.connected && this.surface === surface) channel.notify(message.type, message);
      },
      () => {
        if (this.surface === surface) channel.disconnect();
      },
      this.services.files.restrictDirectory,
    );
    this.surface = surface;
    surface.announce();
  }
  private apply() {
    this.source?.apply();
    this.applySessions();
  }
  private applySessions() {
    if (this.account && !Object.hasOwn(this.config.accounts, this.account)) this.account = null;
    for (const { s, account } of this.sessions.values())
      s.setProviderEnv?.(
        sessionEnvironment(this.config, this.account, s.getState().config.model ?? "", account),
      );
    this.publish();
  }
  private disposeSessions() {
    for (const [id, { s }] of this.sessions) {
      s.removeAllListeners();
      this.host.destroySession(id);
    }
    this.sessions.clear();
  }
  close() {
    this.stopped = true;
    this.transferScope.abort();
    clearTimeout(this.timer);
    clearTimeout(this.reconnectTimer);
    clearInterval(this.refresh);
    fs.unwatchFile(path.join(this.base, "config.toml"));
    this.channel.close();
    this.ws?.terminate();
    this.disposeSessions();
    this.source?.close();
    for (const host of new Set([this.host, this.portableHost])) host?.closePlugins?.();
    this.browser.close();
    this.modelDiscovery.close();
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
          .object({ owner: peerOwner, command: poolLinkCommand })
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
        const result = this.services.settings(this.base, body, this.modelDiscovery.models);
        if (body !== undefined) this.reloadConfig(true);
        return result;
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
        this.sessions.delete(id);
        this.host.destroySession(id);
        return;
      case "restore_task":
      case "restore": {
        if ((method === "restore_task") !== !!state.config.task)
          throw Error("Invalid task session");
        if (this.sessions.has(id)) return;
        state.config.providerEnv = sessionEnvironment(
          this.config,
          this.account,
          state.config.model ?? "",
          account,
        );
        const s = this.host.restoreSession(id, state);
        const entry: Entry = { s, account };
        this.sessions.set(id, entry);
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
  private publishEvent(id: string, entry: Entry, name?: (typeof events)[number], args?: unknown[]) {
    if (this.sessions.get(id) !== entry) return;
    const { s, turn } = entry;
    // A task that ends during an agy turn becomes due on its terminal
    // snapshot, without a separate wakeDue event.
    const wake = name === "wakeDue" || s.wakeDue ? s.takeWake?.() : undefined;
    this.channel.notify("event", { id, name, args, turn, status: snapshot(s), wake });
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
    const { s, account } = entry;
    const [v, b, c] = args;
    try {
      switch (action) {
        case "send":
          entry.turn = Number(c);
          return await s.send(this.prompt(String(v), b as Record<string, string>));
        case "steer":
          return await s.steer?.(this.prompt(String(v), c as Record<string, string>), String(b));
        case "abort":
          return s.abort(v === "restart" ? "restart" : "user");
        case "sessionId":
          s.sessionId = v as string | null;
          return;
        case "usage":
          s.usage = v as SessionState["usage"];
          return;
        case "model":
          s.setModel?.(String(v), (b as string) || undefined, !!c);
          s.setProviderEnv?.(sessionEnvironment(this.config, this.account, String(v), account));
          return;
        case "effort":
          return s.setEffort?.(String(v));
        case "fast":
          return s.setFastMode?.(!!v);
        case "goal":
          return s.setGoal?.(v as string | null);
        case "interrupt":
          return await s.interrupt?.();
        case "stopTask":
          return await s.stopTask?.(String(v));
        case "cancelWake":
          return s.cancelWake?.();
        case "context":
          return await s.getContextUsage?.();
        case "info":
          return await s.getUsageInfo?.();
        case "tools": {
          const t = v as RemoteToolset | null;
          s.setPanelTools?.(
            t && {
              ...t,
              tools: t.tools.map(({ schema, ...tool }) => ({
                ...tool,
                shape: (z.fromJSONSchema(schema) as z.ZodObject).shape,
                handler: (args) => this.channel.call<string>("tool", { id, name: tool.name, args }),
              })),
            },
          );
          return;
        }
      }
    } finally {
      this.publishEvent(id, entry);
    }
  }
}
