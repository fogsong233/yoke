import { configurationFile } from "yoke-wire/runtime-storage";
import { PanelClients } from "../core/panel-clients";
import { TaskSearches } from "../core/search/tasks";
import { NODE_ID_HEADER, NODE_KEEPALIVE_HEADER, NODE_PATH } from "yoke-wire/kernel/bindings";
import { DeviceUnavailable } from "yoke-wire/protocol/channel";
import { remoteEndpoint } from "../core/transfer/copy";
import { iceProvider, type IceOptions } from "yoke-wire/transport/ice";
import type { IceProvider } from "yoke-wire/transport/signal";
import { sharedDevice } from "../core/transfer/files";
import { ServerCore } from "../core/center";
import { BrowserPeers } from "../core/transport/browser-peers";
import {
  browserAccess,
  browserPrincipal,
  type BrowserSession,
} from "../core/transport/browser-access";
import { SurfaceSessions } from "../core/surface/sessions";
import type { SurfaceRouter } from "../core/surface/router";
import { surfaceLanReply, surfaceSnapshotReply } from "yoke-wire/protocol/surface";
import { historyOf } from "./workspace/state";
import { localUploads } from "./uploads";
import { RemoteHost } from "../core/remote";
import { createHash, timingSafeEqual } from "node:crypto";
import { scopedSettings, SettingsError, type Scope } from "./config/settings";
import {
  harnessErrorStatus,
  harnessSettingsFailure,
  isHarnessRequest,
} from "yoke-wire/protocol/harness";
import * as http from "http";
import type { AddressInfo } from "net";
import * as os from "os";
import * as fs from "fs";
import * as path from "path";
import { spawn } from "child_process";
import { WebSocketServer, WebSocket } from "ws";
import { Workspace } from "../core/workspace/workspace";
import { loadConfig } from "./config/config";
import { resolveServerHost } from "./runtime";
import { completeDirs } from "./repo/dirs";
import { type SearchHit } from "../core/workspace/history";
import { Auth } from "./auth";
import { HttpHandler } from "./http";
import { SystemMonitor } from "./system";
import { Libraries } from "../core/libraries";
import { remoteLibraryTarget } from "../core/library-execution";
import { diskCache } from "./cache";

import { LocalWorkspaces, type Reply } from "./workspace/local";
import type { LocalExecution, LocalExecutionFactory } from "./execution";
// Protocol-level ping cadence; a client that misses one round is dropped.
const HEARTBEAT_INTERVAL_MS = 30_000;
const HIDDEN_BROWSER_HEARTBEAT_MS = 120_000;
// An open panel may listen on the LAN. Only accept direct loopback owners
// without a login, and require a local Host as well as a local socket.
function directLoopback(req: http.IncomingMessage) {
  const address = req.socket.remoteAddress;
  return (
    (address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1") &&
    /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host ?? "") &&
    !Object.keys(req.headers).some(
      (key) => key === "forwarded" || key.startsWith("x-forwarded-") || key === "x-real-ip",
    )
  );
}

export class LocalCenter extends LocalWorkspaces {
  private libraries?: Libraries;
  private readonly httpServer: http.Server;
  // The port it listens on, once it does: the one the system chose for 0.
  readonly listening: Promise<number>;
  private readonly wss: WebSocketServer;
  private readonly uiClients: PanelClients<WebSocket>;
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private quotaTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  // Clients that answered the last protocol-level ping. Mobile browsers drop
  // sockets without a close frame (screen off, network switch); without this
  // the server keeps writing into a dead socket forever.
  private alive = new WeakSet<WebSocket>();
  private hiddenBrowsers = new WeakMap<WebSocket, number>();
  private readonly auth: Auth;
  private readonly peers: BrowserPeers;
  private readonly http: HttpHandler;
  private readonly execution?: LocalExecution;
  private readonly localHosts: ReturnType<LocalExecution["host"]>[] = [];
  private system = new SystemMonitor();
  private readonly searches: TaskSearches;
  private readonly core: ServerCore;
  private readonly ice: IceProvider;
  private readonly surfaces = new SurfaceSessions<WebSocket>();
  private localSurface?: ReturnType<LocalExecution["openSurface"]>;
  private desktopBlocked = false;
  onDesktopChanged?: (enabled: boolean) => void;
  private surfaceDevice?: ReturnType<SurfaceRouter["connectDevice"]>;

  constructor(
    port: number,
    baseDir: string,
    webDir: string,
    createExecution?: LocalExecutionFactory,
    ice: IceOptions = {},
  ) {
    super(baseDir, (limits) => this.execution?.quota.noteCodex(limits));
    this.ice = iceProvider(ice);
    this.searches = new TaskSearches({
      projects: this.projects,
      tasks: this.workspaces,
      remote: (id) => this.remote(id),
      local: (id) =>
        this.hostRegistry.get(id)?.type === "local" ? this.execution?.shares : undefined,
      library: () => this.libraries,
    });
    this.uiClients = new PanelClients<WebSocket>({
      usage: this.usagePanel(() => this.libraries),
      projects: this.projects,
      workspaces: this.workspaces,
      plugins: this.plugins,
      surfaces: this.surfaces,
      searches: this.searches,
      library: () => this.libraries,
      resource: (id) => this.workspaces.get(id) ?? this.libraries?.resource(id, false),
      resourcesChanged: () => this.peers?.revalidate(),
      store: historyOf(baseDir),
    });
    if (this.config.node.enabled) {
      if (!createExecution) throw Error("Local execution requires the combined build");
      const execution = (this.execution = createExecution({
        baseDir,
        scope: this.transferScope.signal,
        ice: this.ice,
        config: () => this.config,
        modelsChanged: () =>
          this.broadcastUI({ type: "hosts_update", hosts: this.hostRegistry.getAllInfo() }),
        hasLocalAgents: (backend) => this.hasLocalAgents(backend),
      }));
      execution.shares.configure(this.config.node.shares, this.transferScope.signal);
      this.localFiles = execution.endpoint;
      for (const [id, cfg] of Object.entries(this.config.hosts)) {
        const host = execution.host(id, cfg.label);
        host.setIdleReapSeconds?.(this.config.node.idle_reap_sec);
        this.localHosts.push(host);
        this.hostRegistry.register(host);
        this.plugins.attach(host);
      }
      void execution.browser.init(this.config.browser).catch((e: unknown) => {
        console.error("[browser] setup failed:", e instanceof Error ? e.message : String(e));
      });
    }
    this.initHosts();
    this.core = new ServerCore({
      workspaces: this.workspaces,
      projects: this.projects,
      describe: (w) => this.listInfo(w),
      publishGit: (w) =>
        this.broadcastUI({ type: "workspace_git_update", workspaceId: w.id, git: w.git, pr: w.pr }),
    });
    this.auth = new Auth(() => this.config.auth);
    this.peers = new BrowserPeers(
      (id, access) => {
        const w = this.workspaces.get(id) ?? this.libraries?.resource(id, false);
        if (!w?.cwd) return;
        const { cwd, hostId, archivedAt } = w;
        const host = this.hostRegistry.get(hostId);
        if (!host?.connected) throw new DeviceUnavailable(503);
        const principal = browserPrincipal(access, hostId);
        const filesAt = (root: string) => {
          const endpoint =
            host instanceof RemoteHost
              ? remoteEndpoint(host, root, id, principal)
              : host.type === "local"
                ? this.localFiles?.(root, id, principal)
                : undefined;
          if (!endpoint) throw new DeviceUnavailable(503);
          return endpoint;
        };
        return { cwd, hostId, archivedAt, endpoint: filesAt(cwd), downloadAt: filesAt };
      },
      (hostId) => !!this.hostRegistry.get(hostId)?.connected,
      (target) => {
        const host = this.hostRegistry.get(target.device);
        if (!host?.connected) return;
        const local = this.execution?.shares;
        if (host.type === "local" && local)
          return sharedDevice(target, undefined, {
            shares: local.list(),
            read: (q) => local.read(q),
            endpoint: (ref, principal) =>
              local.endpoint(ref, principal, this.transferScope.signal, this.ice),
          });
        return sharedDevice(target, this.remote(target.device));
      },
      (id) => {
        if (!this.surfaces.router.available(id)) return;
        const surface = this.localSurface;
        if (surface && this.hostRegistry.get(id)?.type === "local")
          return {
            device: this.transferScope.signal,
            ice: this.ice,
            ...(surface.media && { media: true as const }),
            pool: (owner, command) => surface.signal(owner, command),
          };
        return this.remote(id)?.surfacePeer();
      },
    );
    this.configureSurface();
    this.watchConfig();

    this.http = new HttpHandler(
      this.auth,
      webDir,
      this.uploadsDir,
      baseDir,
      (id) => this.workspaces.get(id)?.cwd ?? this.libraries?.resource(id, false)?.cwd,
      (id) => this.diffBase(id),
      (id) => this.projects.paths(id),
      undefined,
      (id) => {
        const project = this.workspaces.get(id)?.projectLink?.projectId;
        return project && this.projects.paths(project)?.notesDir;
      },
      (id, project) =>
        this.remote(
          (project ? this.projects.get(id)?.hostId : this.workspaces.get(id)?.hostId) ??
            this.libraries?.resource(id, project)?.hostId ??
            "local",
        ),
      async (id, body) => {
        const harnesses = this.execution?.harnesses;
        const access = harnesses && { ...harnesses, editable: !!this.config.auth };
        const localSettings = async (scope: Scope, host?: string) => {
          const response = await scopedSettings(
            baseDir,
            scope,
            body,
            this.modelsForHost(host),
            access,
          );
          if (isHarnessRequest(body)) {
            this.config.harnesses = loadConfig(baseDir).harnesses;
            harnesses?.reconcile();
          }
          return response;
        };
        if (id === null)
          return localSettings(
            this.hostRegistry.getAll().some((h) => h.type === "remote") || !this.config.node.enabled
              ? "center"
              : "all",
          );
        const h = this.target(id);
        const remote = this.remote(h.id);
        if (!remote) return localSettings("device", h.id);
        const response = await remote.request("settings", { body });
        const failure = harnessSettingsFailure.safeParse(response);
        if (failure.success)
          throw new SettingsError(
            "Could not update Harness settings.",
            harnessErrorStatus[failure.data.harnessError],
          );
        return response;
      },
      () => this.libraries,
      (id) => this.cachedDiffBase(this.workspaces.get(id)),
      this.peers,
    );
    this.httpServer = http.createServer((req, res) => this.http.handle(req, res));
    this.wss = new WebSocketServer({
      noServer: true,
      // History pages and stream events are highly repetitive JSON; deflate
      // cuts them several-fold, which matters most on mobile links.
      perMessageDeflate: { threshold: 1024 },
    });
    this.httpServer.on("upgrade", (req, socket, head) => {
      const node = req.url === NODE_PATH;
      const id = String(req.headers[NODE_ID_HEADER] ?? "");
      const remote = node ? this.remote(id) : undefined;
      const hash = Object.hasOwn(this.config.nodes, id) && this.config.nodes[id].tokenHash;
      const token = /^Bearer ([-_a-zA-Z0-9]{43,})$/.exec(req.headers.authorization ?? "")?.[1];
      const allowed = node
        ? remote &&
          hash &&
          token &&
          !req.headers.origin &&
          timingSafeEqual(Buffer.from(hash, "hex"), createHash("sha256").update(token).digest())
        : !req.headers[NODE_ID_HEADER] &&
          !req.headers.authorization &&
          this.auth.isAuthenticated(req) &&
          (!req.headers.origin ||
            ["https://", "http://"].some((s) => req.headers.origin === s + req.headers.host));
      if (!allowed) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        return;
      }
      const browserSession = !node && this.auth.transferSession(req);
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        if (remote) {
          remote.channel.attachDevice(ws, req.headers[NODE_KEEPALIVE_HEADER]);
        } else if (browserSession)
          this.onConnect(ws, browserSession, !browserSession.shared || directLoopback(req));
        else ws.terminate();
      });
    });
    this.restoreState({ missing: (id) => this.newRemote(id, id) });
    for (const host of this.localHosts)
      this.plugins.resume(host, () => this.projects.pluginProjects());
    for (const id of Object.keys(this.config.nodes)) this.attachLibrary(this.remote(id)!);
    this.startMaintenance();

    const host = resolveServerHost(this.config);
    this.listening = new Promise((resolve) =>
      this.httpServer.listen(port, host, () => {
        const bound = (this.httpServer.address() as AddressInfo).port;
        console.log(`Yoke server listening on http://${host}:${bound}`);
        resolve(bound);
      }),
    );
  }

  private initHosts() {
    const registry = this.hostRegistry;
    for (const [id, c] of Object.entries(this.config.nodes))
      registry.register(this.newRemote(id, c.label));
    console.log(
      `Hosts: ${registry
        .getAll()
        .map((h) => `${h.id} (${h.type})`)
        .join(", ")}`,
    );
  }

  protected remote(id: string) {
    const h = this.hostRegistry.get(id);
    return h instanceof RemoteHost ? h : undefined;
  }
  private newRemote(id: string, label: string) {
    const h = new RemoteHost(id, label, localUploads(this.uploadsDir), () => {
      this.plugins.resume(h, () => this.projects.pluginProjects());
      this.searches.changed(h);
      this.libraries?.changed(h);
      this.broadcastUI({ type: "hosts_update", hosts: this.hostRegistry.getAllInfo() });
      this.core.connectionChanged(h);
    });
    this.searches.attach(h);
    this.plugins.attach(h);
    h.attachSurfaces(this.surfaces.router, (host, message) =>
      historyOf(this.baseDir).recordNodeMessage(host, message),
    );
    h.ice = this.ice;
    return h;
  }

  get desktopEnabled() {
    return this.config.liveBrowser?.desktop === true;
  }

  async setDesktop(enabled: boolean) {
    if (!enabled) {
      this.desktopBlocked = true;
      if (this.config.liveBrowser) this.config.liveBrowser.desktop = false;
      await this.localSurface?.revokeDesktop();
      this.onDesktopChanged?.(false);
      return;
    }
    const next = loadConfig(this.baseDir);
    if (!next.serverEnabled || !next.node.enabled || !next.liveBrowser?.desktop)
      throw Error("Desktop permission unavailable");
    this.desktopBlocked = false;
    this.config.liveBrowser = next.liveBrowser;
    this.config.direct = next.direct;
    this.configureSurface();
  }

  private configureSurface() {
    this.surfaceDevice?.disconnect();
    this.surfaceDevice = undefined;
    const config = this.config.liveBrowser;
    const host = this.hostRegistry.getAll().find((host) => host.type === "local");
    if (
      (!config && !this.config.auth) ||
      (config && !config.enabled && !config.desktop) ||
      !host ||
      !this.execution
    )
      return;
    const surface = this.execution.openSurface(host.id, config, (message) =>
      this.surfaceDevice?.receive(message),
    );
    this.localSurface = surface;
    this.surfaceDevice = this.surfaces.router.connectDevice({
      hostId: host.id,
      notify: (message) => {
        const result = surface.handle(message)?.then(() => {});
        if (message.type === "surface_human_input") void result?.catch(() => {});
        else return result;
      },
      snapshot: async (message) => surfaceSnapshotReply.parse(await surface.handle(message)),
      lan: async (message) => surfaceLanReply.parse(await surface.handle(message)),
      agent: async (message) => surface.handle(message),
      close: () => {
        this.localSurface = undefined;
        surface.close();
      },
    });
    surface.announce();
  }
  private attachLibrary(h: RemoteHost) {
    this.libraries ??= new Libraries(
      diskCache(this.baseDir),
      (msg) => this.broadcastUI(msg),
      (key) => this.workspaces.has(key) || !!this.projects.get(key),
      (images) => {
        if (images.length > 8) throw Error("Too many attachments");
        const out: Record<string, string> = {};
        let total = 0;
        for (const item of images) {
          const url = (item as { url?: unknown })?.url;
          if (
            typeof url !== "string" ||
            !/^uploads\/\d+-[a-z0-9]+\.(?:jpe?g|png|gif|webp)$/i.test(url)
          )
            throw Error("Invalid attachment");
          const file = path.join(this.uploadsDir, path.basename(url));
          const stat = fs.lstatSync(file);
          total += stat.size;
          if (!stat.isFile() || stat.size > 5 * 1024 * 1024 || total > 8 * 1024 * 1024)
            throw Error("Invalid attachment");
          out[url] = fs.readFileSync(file).toString("base64");
        }
        return out;
      },
      () =>
        new Map(
          this.hostRegistry.getAll().flatMap((host) => {
            const target =
              host instanceof RemoteHost
                ? remoteLibraryTarget(host)
                : this.execution?.libraryTarget?.(host);
            return target ? [[host.id, target] as const] : [];
          }),
        ),
      () => this.projects.permissions,
    );
    this.libraries.attach(h);
  }
  protected refreshPr(w: Workspace) {
    if (w.task) return;
    const host = this.remote(w.hostId);
    if (host) this.core.requestPrRefresh(host, w.cwd);
    else this.git.requestPrRefresh(w.cwd);
  }
  protected override scanWorkspaceGit(w: Workspace, refreshPr = false) {
    if (w.task || w.isArchived || !w.cwd) return;
    const host = this.remote(w.hostId);
    if (host) {
      if (this.uiClients.size > 0) this.core.scanWorkspace(host, w, refreshPr);
      else if (refreshPr) this.core.requestPrRefresh(host, w.cwd);
      return;
    }
    if (refreshPr) this.git.requestPrRefresh(w.cwd);
    if (this.uiClients.size > 0) void this.git.scanTarget(w).catch(() => {});
  }
  protected refreshQuotaIfStale(): void {
    if (this.uiClients.size > 0) this.execution?.quota.refreshIfStale();
  }

  private getSystemStatus(): Record<string, unknown> {
    return {
      type: "system_status",
      ...this.system.snapshot(),
      quota: this.execution?.quota.entries ?? [],
    };
  }

  private broadcastSystemStatus(): void {
    const visible = [...this.uiClients].filter((ws) => !this.hiddenBrowsers.has(ws));
    if (visible.length === 0) return;
    const data = JSON.stringify(this.getSystemStatus());
    for (const ws of visible) {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    }
  }

  private scanVisibleGit(): void {
    void this.git.scan();
    for (const h of this.hostRegistry.getAll()) {
      if (!(h instanceof RemoteHost) || !h.connected) continue;
      this.core.scan(h);
    }
  }

  private async diffBase(id: string): Promise<string | null | undefined> {
    const w = this.workspaces.get(id);
    if (!w) return;
    const cached = this.cachedDiffBase(w);
    if (cached !== undefined) return cached;
    try {
      return (await this.git.refresh(w.cwd)).pr?.base;
    } catch {
      return w.pr?.base;
    }
  }

  private cachedDiffBase(w?: Workspace): string | null | undefined {
    return w?.git ? (w.pr?.base ?? null) : w?.pr?.base;
  }

  private startClientPolling(): void {
    this.heartbeatTimer = setInterval(() => this.sweepDeadClients(), HEARTBEAT_INTERVAL_MS);
    this.statusTimer = setInterval(() => this.broadcastSystemStatus(), 3000);
    this.branchTimer = setInterval(() => this.scanVisibleGit(), 3000);
    if (this.execution) this.quotaTimer = setInterval(() => this.refreshQuotaIfStale(), 60_000);
    this.scanVisibleGit();
  }

  private stopClientPolling(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.statusTimer) clearInterval(this.statusTimer);
    if (this.branchTimer) {
      clearInterval(this.branchTimer);
      this.clearGitState();
      this.core.clearGit();
    }
    if (this.quotaTimer) clearInterval(this.quotaTimer);
    this.heartbeatTimer = this.statusTimer = this.branchTimer = this.quotaTimer = null;
  }

  private sendJson(ws: WebSocket, msg: unknown): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  protected broadcastUI(msg: unknown): void {
    this.uiClients.changed(msg);
    if (this.uiClients.size === 0) return;
    const data = JSON.stringify(msg);
    for (const ws of this.uiClients) {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    }
  }

  private sweepDeadClients(): void {
    const now = Date.now();
    for (const ws of this.uiClients) {
      if (!this.alive.has(ws)) {
        ws.terminate();
        continue;
      }
      const nextPing = this.hiddenBrowsers.get(ws);
      if (nextPing !== undefined) {
        if (now < nextPing) continue;
        this.hiddenBrowsers.set(ws, now + HIDDEN_BROWSER_HEARTBEAT_MS);
      }
      this.alive.delete(ws);
      ws.ping();
    }
  }

  private onConnect(ws: WebSocket, session: BrowserSession, owner: boolean): void {
    const reply: Reply = (body) => this.sendJson(ws, body);
    const { authorized, capabilities } = this.uiClients.connect(ws, {
      owner,
      allowed: () => session.allowed(),
      canConfirm: () => !session.shared,
      reply,
      bindPeer: (target, ref, tier) =>
        this.peers.bindSurface(browserAccess(session, ref.page), target, ref, tier),
      writeSurface: (message) =>
        new Promise<void>((resolve, reject) => {
          ws.send(JSON.stringify(message), (error) => (error ? reject(error) : resolve()));
        }),
      closeSurface: () => ws.terminate(),
    });
    this.alive.add(ws);
    ws.on("pong", () => this.alive.add(ws));
    // ws emits 'error' for frames it cannot parse (invalid UTF-8, bad
    // opcode); unhandled, that is an uncaught exception that kills every turn.
    ws.on("error", () => ws.terminate());

    ws.on("message", (raw) => {
      try {
        const buf = Buffer.isBuffer(raw)
          ? raw
          : Array.isArray(raw)
            ? Buffer.concat(raw)
            : Buffer.from(raw);
        const msg = JSON.parse(buf.toString()) as Record<string, unknown>;
        if (msg.type === "browser_visibility" && typeof msg.visible === "boolean") {
          if (msg.visible) {
            if (this.hiddenBrowsers.delete(ws)) this.sendJson(ws, this.getSystemStatus());
          } else if (!this.hiddenBrowsers.has(ws)) {
            this.hiddenBrowsers.set(ws, Date.now() + HIDDEN_BROWSER_HEARTBEAT_MS);
          }
          return;
        }
        const routed = this.uiClients.route(ws, msg);
        if (routed === true) return;
        if (routed) void this.route(reply, () => routed);
        else if (
          msg.type === "send_message" &&
          typeof msg.content === "string" &&
          msg.content.trimStart().startsWith("/") &&
          !msg.quote &&
          !(Array.isArray(msg.images) && msg.images.length)
        ) {
          const w = this.workspaces.get(String(msg.workspaceId));
          const cmd = msg.content;
          void this.route(reply, async () => {
            if (!authorized()) return;
            if (!w || !(await this.plugins.slash(w, cmd, undefined, authorized)))
              await this.handleMessage(reply, msg, authorized);
          });
        } else void this.handleMessage(reply, msg, authorized);
      } catch (e) {
        this.sendJson(ws, { type: "error", message: `Invalid message: ${String(e)}` });
      }
    });

    ws.on("close", () => {
      this.uiClients.disconnect(ws);
      if (this.uiClients.size === 0) this.stopClientPolling();
    });

    this.projects.showAllAwaiting();
    this.sendJson(ws, {
      ...this.core.init(
        this.hostRegistry.getAllInfo(),
        {
          accounts: Object.keys(this.config.accounts),
          defaultAccount: this.defaultAccount,
          commands: this.commands,
          hosts: this.config.hosts,
          archiveAfterDays: this.config.workspace.archive_after_days,
          capabilities: { browserVisibility: true, ...capabilities },
        },
        this.libraries,
      ),
      buildId: this.http.buildId(),
    });
    this.sendJson(ws, this.getSystemStatus());
    this.refreshQuotaIfStale();
    if (this.uiClients.size === 1) this.startClientPolling();
  }

  private handleMessage(ws: Reply, msg: Record<string, unknown>, authorized: () => boolean) {
    switch (msg.type) {
      case "list_dirs":
        void this.route(ws, async () => {
          const h = this.target(msg.hostId as string | undefined);
          const remote = this.remote(h.id);
          const prefix = typeof msg.prefix === "string" ? msg.prefix : "";
          ws({
            type: "dirs",
            hostId: h.id,
            prefix,
            dirs: remote ? await remote.request("dirs", { cwd: prefix }) : completeDirs(prefix),
          });
        });
        return;

      case "search": {
        const query = (msg.query as string) ?? "";
        this.search(query)
          .catch((e: unknown) => {
            console.error("[search]", e);
            return [];
          })
          .then((hits) => ws({ type: "search_results", query, hits }))
          .catch(() => {});
        return;
      }

      case "set_default_account":
        {
          const h = this.target(msg.hostId as string | undefined);
          const remote = this.remote(h.id);
          if (remote) {
            void this.route(ws, () => remote.request("account", { account: msg.account }));
            return;
          }
          this.setDefaultAccount(ws, (msg.account as string | null) ?? null);
        }
        return;

      case "refresh_models": {
        const requestedHostId = typeof msg.hostId === "string" ? msg.hostId : undefined;
        void this.route(ws, async () => {
          let resolvedHostId = requestedHostId;
          try {
            const h = this.target(requestedHostId);
            resolvedHostId = h.id;
            const remote = this.remote(h.id);
            if (remote) {
              await remote.request("refresh_models", {});
            } else {
              await this.execution?.models.refresh();
            }
            this.broadcastUI({ type: "hosts_update", hosts: this.hostRegistry.getAllInfo() });
            ws({ type: "models_refreshed", hostId: h.id, ok: true });
          } catch (e) {
            ws({
              type: "models_refreshed",
              hostId: resolvedHostId,
              ok: false,
              error: e instanceof Error ? e.message : "Failed to refresh models",
            });
            throw e;
          }
        });
        return;
      }

      case "restart_server":
        this.restartServer();
        return;

      // Application-level liveness probe: browsers cannot see ws ping/pong
      // frames, so the client sends its own and expects a reply.
      case "ping":
        ws({ type: "pong" });
        return;

      default:
        return this.handleWorkspaceMessage(ws, msg, authorized);
    }
  }
  private setDefaultAccount(ws: Reply, account: string | null): void {
    if (account && !this.config.accounts[account]) {
      ws({ type: "error", message: `Unknown account: ${account}` });
      return;
    }
    this.defaultAccount = account;
    this.updateSettings({ defaultAccount: account });
    this.reapplyAccountEnv();
    this.broadcastUI({ type: "default_account", account });
  }

  // Hot-reload config.toml: accounts/providers/presets apply live (the port
  // and auth cookie secret need a restart). watchFile (polling) survives the
  // atomic rename-writes editors do, unlike fs.watch.
  private watchConfig(): void {
    const configPath = configurationFile(this.baseDir, path.join);
    fs.watchFile(configPath, { interval: 2000 }, () => {
      try {
        const next = loadConfig(this.baseDir);
        if (!next.liveBrowser?.desktop) this.desktopBlocked = false;
        else if (this.desktopBlocked) next.liveBrowser.desktop = false;
        if (next.node.enabled !== this.config.node.enabled || !next.serverEnabled)
          throw Error("Role change requires restart");
        for (const h of this.hostRegistry.getAll())
          if (
            h instanceof RemoteHost &&
            this.config.nodes[h.id]?.tokenHash !== next.nodes[h.id]?.tokenHash
          ) {
            h.channel.close();
            if (!next.nodes[h.id]) this.libraries?.detach(h);
          }
        for (const [id, c] of Object.entries(next.nodes)) {
          const remote = this.remote(id);
          if (remote) remote.label = c.label;
          else if (!this.hostRegistry.get(id))
            this.hostRegistry.register(this.newRemote(id, c.label));
          if (!this.config.nodes[id]) this.attachLibrary(this.remote(id)!);
        }
        const surfaceChanged =
          JSON.stringify(this.config.liveBrowser) !== JSON.stringify(next.liveBrowser) ||
          JSON.stringify(this.config.direct) !== JSON.stringify(next.direct) ||
          (!next.liveBrowser && !!this.config.auth !== !!next.auth);
        this.config = next;
        this.execution?.harnesses?.reconcile();
        this.surfaces.router.revalidateDelegations();
        for (const host of this.localHosts) host.setIdleReapSeconds?.(next.node.idle_reap_sec);
        if (surfaceChanged) this.configureSurface();
        this.onDesktopChanged?.(this.desktopEnabled);
        this.execution?.shares.configure(next.node.shares, this.transferScope.signal);
        this.broadcastUI({ type: "hosts_update", hosts: this.hostRegistry.getAllInfo() });
      } catch (e) {
        if (this.desktopEnabled) void this.setDesktop(false).catch(() => {});
        this.execution?.shares.configure(undefined, this.transferScope.signal);
        this.broadcastUI({ type: "hosts_update", hosts: this.hostRegistry.getAllInfo() });
        this.broadcastUI({
          type: "error",
          message: "config.toml reload failed. Check the configuration on the center.",
        });
        return;
      }
      if (this.defaultAccount && !this.config.accounts[this.defaultAccount]) {
        this.defaultAccount = null;
        this.updateSettings({ defaultAccount: null });
        this.broadcastUI({ type: "default_account", account: null });
      }
      this.reapplyAccountEnv();
      if (this.execution)
        void this.execution.browser.apply(this.config.browser).catch((e: unknown) => {
          console.error("[browser] reload failed:", e instanceof Error ? e.message : String(e));
        });
      this.execution?.quota.invalidate();
      this.refreshQuotaIfStale();
      this.broadcastUI({
        type: "config_update",
        accounts: Object.keys(this.config.accounts),
        defaultAccount: this.defaultAccount,
      });
      console.log("[config] reloaded config.toml");
    });
  }

  private restartServer(): void {
    console.log("[restart] Stopping active turns and persisting all state before restart...");
    for (const ws of this.workspaces.values()) {
      try {
        ws.abortAll("restart");
      } catch (e) {
        console.error(`[restart] ${ws.id}:`, e);
      }
    }
    this.persistAll();
    this.broadcastUI({ type: "error", message: "Server is restarting..." });

    const script = `#!/bin/bash
sleep 1
systemctl --user restart yoke-server
`;
    const tmpScript = path.join(os.tmpdir(), "yoke-restart.sh");
    fs.writeFileSync(tmpScript, script, { mode: 0o755 });

    const child = spawn("bash", [tmpScript], {
      windowsHide: true,
      detached: true,
      stdio: "ignore",
    });
    child.unref();

    console.log("[restart] Detached restart script launched, shutting down...");
    setTimeout(() => process.exit(0), 500);
  }

  // What was said, in every history.
  private async search(query: string): Promise<SearchHit[]> {
    const [local, devices] = await Promise.all([
      this.searchLocal(query),
      this.libraries?.search(query) ?? [],
    ]);
    return [...local, ...devices].sort((a, b) => b.timestamp - a.timestamp).slice(0, 50);
  }

  close(): void {
    this.stopClientPolling();
    this.uiClients.close();
    this.peers.close();
    for (const h of this.hostRegistry.getAll()) {
      if (h instanceof RemoteHost) h.channel.close();
      else h.closePlugins?.();
    }
    this.execution?.browser.close();
    this.execution?.models.close();
    this.execution?.harnesses?.close();
    fs.unwatchFile(configurationFile(this.baseDir, path.join));
    this.closeWorkspaces();
    this.libraries?.close();
    this.wss.close();
    this.httpServer.close();
  }
}
