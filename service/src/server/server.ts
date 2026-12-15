import { sessionEnvironment } from "../session/environment";
import { RemoteHost } from "../session/remote";
import { createHash, timingSafeEqual, randomUUID } from "node:crypto";
import { scopedSettings } from "./settings";
import * as http from "http";
import type { AddressInfo } from "net";
import * as os from "os";
import * as fs from "fs";
import * as path from "path";
import { execFile, spawn } from "child_process";
import { promisify } from "util";
import { WebSocketServer, WebSocket } from "ws";
import {
  Workspace,
  WorkspaceCallbacks,
  normalizeEvents,
  type Message,
  type ProjectLink,
  type WorkspaceInfo,
} from "../workspace/workspace";
import {
  saveWorkspace,
  deleteWorkspaceState,
  saveIndex,
  loadAll,
  libraryIndex,
  loadWorkspaceMessages,
  historyOf,
  historyFile,
  historyIndexFile,
  closeHistory,
  appendLog,
  isLoggedEvent,
  loadSettings,
  saveSettings,
  RuntimeSettings,
} from "../workspace/state";
import { loadConfig, AppConfig, effectiveAccount, pickFailoverAccount } from "../config/config";
import {
  AGENT_PRESETS,
  MODEL_OPTIONS,
  backendForModel,
  effortLevelsForModel,
} from "../config/presets";
import { CommandInfo, StreamEvent } from "../session/claude";
import { type Host, HostRegistry, LocalHost } from "../session/host";
import { completeDirs, resolveWorkspacePath } from "../repo/dirs";
import { GitScanner } from "../repo/scanner";
import { HistoryService, sidebarHits, type SearchHit } from "../workspace/history-service";
import { summarizeMessages } from "../workspace/summary";
import { ProjectManager, type ProjectHost } from "../project/manager";
import { BrowserController } from "../browser/setup";
import { Auth } from "./auth";
import { mergeLocalCommands } from "./commands";
import { HttpHandler } from "./http";
import { QuotaMonitor } from "./quota";
import { SystemMonitor } from "./system";
import { Libraries } from "../portable/hub";
import { diskCache } from "../portable/disk";

function stripEventsInnerEvents(events: StreamEvent[]): StreamEvent[] {
  return events.map((e) => {
    if (!e.subagent?.events?.length) return e;
    return {
      ...e,
      subagent: { ...e.subagent, eventCount: e.subagent.events.length, events: undefined },
    };
  });
}

const execFileAsync = promisify(execFile);

// Protocol-level ping cadence; a client that misses one round is dropped.
const HEARTBEAT_INTERVAL_MS = 30_000;
const DORMANT_HISTORY_MS = 30 * 60_000;

type SaveAction = "archive" | "unload";
type Peer = WebSocket | ((reply: unknown) => void);
type LibraryMode = {
  host: Host;
  publish: (body: Record<string, unknown>) => void;
  pollGit: boolean;
};

export class Server {
  private libraries?: Libraries;
  private readonly excludedIds: string[] = [];
  private httpServer!: http.Server;
  // The port it listens on, once it does: the one the system chose for 0.
  readonly listening: Promise<number>;
  private wss!: WebSocketServer;
  private workspaces = new Map<string, Workspace>();
  private dormantHistories = new Set<string>();
  private uiClients = new Set<WebSocket>();
  private config: AppConfig;
  private baseDir: string;
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private branchTimer: ReturnType<typeof setInterval> | null = null;
  private commands: CommandInfo[] = mergeLocalCommands([]);
  private persistTimers = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; delay: number; action?: SaveAction }
  >();
  private sendOrder = new Map<string, Promise<void>>();
  private uploadsDir: string;
  private hostRegistry: HostRegistry;
  private quotaTimer: ReturnType<typeof setInterval> | null = null;
  private defaultAccount: string | null = null;
  private retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private lastAccountSwitchAt = new Map<string, number>();
  private archiveTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  // Clients that answered the last protocol-level ping. Mobile browsers drop
  // sockets without a close frame (screen off, network switch); without this
  // the server keeps writing into a dead socket forever.
  private alive = new WeakSet<WebSocket>();
  private auth!: Auth;
  private http!: HttpHandler;
  private quota: QuotaMonitor;
  private system = new SystemMonitor();
  private git: GitScanner<Workspace>;
  private scanners = new Map<string, GitScanner<Workspace>>();
  private projects: ProjectManager;
  private history: HistoryService;
  private browser!: BrowserController;

  constructor(
    port: number,
    baseDir: string,
    webDir: string,
    private readonly library?: LibraryMode,
  ) {
    this.baseDir = baseDir;
    this.history = new HistoryService(historyIndexFile(baseDir), historyFile(baseDir));
    this.uploadsDir = path.join(baseDir, "uploads");
    if (!fs.existsSync(this.uploadsDir)) fs.mkdirSync(this.uploadsDir, { recursive: true });
    this.config = loadConfig(baseDir);
    const settings = loadSettings(baseDir);
    this.defaultAccount = settings.defaultAccount ?? null;
    if (this.defaultAccount && !this.config.accounts[this.defaultAccount]) {
      this.defaultAccount = null;
    }
    // The SDK only reports its slash commands once a Claude session runs a
    // turn; until then (and forever on codex-only teams) the list would be
    // empty, so start from the last one seen.
    this.commands = mergeLocalCommands(settings.commands ?? []);
    this.hostRegistry = this.initHosts();
    this.quota = new QuotaMonitor(
      () => this.config.accounts,
      undefined,
      () => this.hasAgyAgents(),
    );
    this.git = new GitScanner(
      () => [...this.workspaces.values()].filter((w) => !w.isArchived && !this.remote(w.hostId)),
      (w) =>
        this.broadcastUI({ type: "workspace_git_update", workspaceId: w.id, git: w.git, pr: w.pr }),
    );
    const index = library ? libraryIndex(baseDir) : undefined;
    this.projects = new ProjectManager(
      baseDir,
      this.projectHost(),
      index
        ? (p) =>
            (p.hostId || "local") === "local" &&
            !!p.leadWorkspaceId &&
            index.leads.get(p.id) === p.leadWorkspaceId
        : undefined,
    );
    if (library) {
      this.listening = Promise.resolve(0);
      this.restoreState(index);
      this.history.changed();
      this.setLibraryGitPolling(library.pollGit);
      this.sweepArchives();
      this.archiveTimer = setInterval(() => this.sweepArchives(), 3600_000);
      return;
    }
    this.auth = new Auth(() => this.config.auth);
    this.browser = new BrowserController(baseDir, {
      skipGlobalSideEffects: Boolean(process.env.VITEST),
    });
    if (this.config.node.enabled)
      void this.browser.init(this.config.browser).catch((e: unknown) => {
        console.error("[browser] setup failed:", e instanceof Error ? e.message : String(e));
      });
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
        if (id === null)
          return scopedSettings(
            baseDir,
            this.hostRegistry.getAll().some((h) => h.type === "remote") || !this.config.node.enabled
              ? "center"
              : "all",
            body,
          );
        const h = this.target(id);
        const remote = this.remote(h.id);
        return remote
          ? remote.request("settings", { body })
          : scopedSettings(baseDir, "device", body);
      },
      () => this.libraries,
      (id) => this.cachedDiffBase(this.workspaces.get(id)),
    );
    this.httpServer = http.createServer((req, res) => this.http.handle(req, res));
    this.wss = new WebSocketServer({
      noServer: true,
      // History pages and stream events are highly repetitive JSON; deflate
      // cuts them several-fold, which matters most on mobile links.
      perMessageDeflate: { threshold: 1024 },
    });
    this.httpServer.on("upgrade", (req, socket, head) => {
      const node = req.url === "/api/node";
      const id = String(req.headers["x-agent-node"] ?? "");
      const remote = node ? this.remote(id) : undefined;
      const hash = Object.hasOwn(this.config.nodes, id) && this.config.nodes[id].tokenHash;
      const token = /^Bearer ([-_a-zA-Z0-9]{43,})$/.exec(req.headers.authorization ?? "")?.[1];
      const allowed = node
        ? remote &&
          hash &&
          token &&
          !req.headers.origin &&
          timingSafeEqual(Buffer.from(hash, "hex"), createHash("sha256").update(token).digest())
        : !req.headers["x-agent-node"] &&
          !req.headers.authorization &&
          this.auth.isAuthenticated(req) &&
          (!req.headers.origin ||
            ["https://", "http://"].some((s) => req.headers.origin === s + req.headers.host));
      if (!allowed) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        if (remote) remote.channel.attach(ws);
        else this.onConnect(ws);
      });
    });
    this.restoreState();
    for (const id of Object.keys(this.config.nodes)) this.attachLibrary(this.remote(id)!);
    // The search index catches up with the history in the background.
    this.history.changed();
    this.sweepArchives();
    this.archiveTimer = setInterval(() => this.sweepArchives(), 3600_000);

    const host = process.env.AGENT_TEAM_HOST || "0.0.0.0";
    this.listening = new Promise((resolve) =>
      this.httpServer.listen(port, host, () => {
        const bound = (this.httpServer.address() as AddressInfo).port;
        console.log(`Agent Team server listening on http://${host}:${bound}`);
        resolve(bound);
      }),
    );
  }

  setLibraryGitPolling(enabled: boolean): void {
    if (!this.library) throw Error("No local library");
    if (enabled && !this.branchTimer) {
      void this.git.scan();
      this.branchTimer = setInterval(() => void this.git.scan(), 3000);
    } else if (!enabled && this.branchTimer) {
      clearInterval(this.branchTimer);
      this.branchTimer = null;
      this.clearGitState();
    }
  }

  librarySnapshot() {
    if (!this.library) throw Error("No local library");
    return {
      workspaces: [...this.workspaces.values()].map((w) => this.listInfo(w)),
      projects: this.projects.list(),
      issues: this.projects.issueSets(),
    };
  }

  applyLibrarySettings() {
    if (!this.library) throw Error("No local library");
    this.config = loadConfig(this.baseDir);
    this.defaultAccount = loadSettings(this.baseDir).defaultAccount ?? null;
    if (this.defaultAccount && !Object.hasOwn(this.config.accounts, this.defaultAccount))
      this.defaultAccount = null;
    this.reapplyAccountEnv();
  }

  async libraryRequest(msg: Record<string, unknown>) {
    if (!this.library) throw Error("No local library");
    if (
      msg.workspaceId !== undefined &&
      (typeof msg.workspaceId !== "string" || !this.workspaces.has(msg.workspaceId))
    )
      throw Error("Unknown workspace");
    if (
      msg.projectId != null &&
      (typeof msg.projectId !== "string" || !this.projects.get(msg.projectId))
    )
      throw Error("Unknown project");
    if (msg.type === "search") {
      const query = typeof msg.query === "string" ? msg.query : "";
      return { type: "search_results", query, hits: await this.search(query) };
    }
    if (msg.type === "send_message") {
      await this.submitLibraryMessage(msg);
      return null;
    }
    let response: Record<string, unknown> | null = null;
    const reply = (v: unknown) => {
      const body = v as Record<string, unknown>;
      if (body.type === "error") throw Error(String(body.message));
      response = body;
    };
    await this.handleMessage(reply, msg);
    return response;
  }

  private async submitLibraryMessage(msg: Record<string, unknown>) {
    const w = this.workspaces.get(msg.workspaceId as string);
    if (!w) throw Error("Unknown workspace");
    const content = msg.content;
    const target = msg.target as string | undefined;
    const quote = msg.quote as Parameters<Workspace["sendMessage"]>[3];
    const images = (msg.images as { name: string; url: string }[] | undefined)?.map(
      ({ name, url }) => {
        const file = path.join(this.uploadsDir, path.basename(url));
        const sha256 = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
        return { name, url, path: file, sha256 };
      },
    );
    if (typeof content !== "string" || (!content.trim() && !images?.length))
      throw Error("Empty message");
    const db = historyOf(this.baseDir);
    const receipts = db.sendReceipts();
    await receipts.submit(
      w.id,
      typeof msg.clientId === "string" ? msg.clientId : randomUUID(),
      {
        content,
        target,
        quote,
        images: images?.length ? images.map(({ name, sha256 }) => ({ name, sha256 })) : undefined,
      },
      async (publishing) => {
        if (!this.unarchiveWorkspace(w)) throw Error("Could not load workspace");
        await w.sendMessage(content, target, images, quote, (m) => {
          if (this.workspaces.get(w.id) !== w || !w.messagesLoaded)
            throw Error("Workspace no longer available");
          publishing(m);
          // Commit before pushMessage makes this visible or starts the CLI.
          db.save(w.id, [...w.messages, m], new Set(), m);
          receipts.confirm(m);
          this.history.changed();
          this.persistWorkspace(w.id);
        });
      },
    );
  }

  private initHosts(): HostRegistry {
    const registry = new HostRegistry();
    if (this.library) {
      registry.register(this.library.host);
      return registry;
    }
    for (const [id, cfg] of Object.entries(this.config.hosts)) {
      registry.register(new LocalHost(id, cfg.label));
    }
    for (const [id, c] of Object.entries(this.config.nodes))
      registry.register(this.newRemote(id, c.label));
    console.log(
      `Hosts: ${registry
        .getAll()
        .map((h) => `${h.id} (${h.type})`)
        .join(", ")}`,
    );
    return registry;
  }

  private remote(id: string) {
    const h = this.hostRegistry.get(id);
    return h instanceof RemoteHost ? h : undefined;
  }
  private newRemote(id: string, label: string) {
    let online = false;
    const h = new RemoteHost(id, label, this.uploadsDir, () => {
      this.libraries?.changed(h);
      this.broadcastUI({ type: "hosts_update", hosts: this.hostRegistry.getAllInfo() });
      const resume = !online && h.connected;
      online = h.connected;
      if (resume)
        for (const w of this.workspaces.values())
          if (w.hostId === id && !w.isArchived)
            for (const [agentId, a] of w.agents) {
              if (
                !a.retryPending &&
                !a.session.wakeDue &&
                !w.messages.some((m) => m.status === "queued" && m.queuedFor === agentId)
              )
                continue;
              w.resumeAfter(agentId, h.hasStarted(agentId) ? 0 : this.projects.takeStartSlot(250));
            }
    });
    return h;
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
    );
    this.libraries.attach(h);
  }
  private target(id?: string) {
    const h = id ? this.hostRegistry.get(id) : this.hostRegistry.getDefault();
    if (!h?.connected) throw Error("Device unavailable: " + (id ?? "default"));
    return h;
  }
  private async route(ws: Peer, job: () => Promise<unknown>) {
    try {
      await job();
    } catch (e) {
      this.sendJson(ws, {
        type: "error",
        message: e instanceof Error ? e.message : "Device unavailable",
      });
    }
  }
  private hasAgyAgents(): boolean {
    for (const ws of this.workspaces.values()) {
      if (ws.isArchived || this.remote(ws.hostId)) continue;
      for (const a of ws.agents.values()) if (backendForModel(a.info.model) === "agy") return true;
    }
    return false;
  }

  private refreshQuotaIfStale(): void {
    if (this.config.node.enabled && this.uiClients.size > 0) this.quota.refreshIfStale();
  }

  private getSystemStatus(): Record<string, unknown> {
    return { type: "system_status", ...this.system.snapshot(), quota: this.quota.entries };
  }

  private broadcastSystemStatus(): void {
    if (this.uiClients.size === 0) return;
    this.broadcastUI(this.getSystemStatus());
  }

  private scanVisibleGit(): void {
    void this.git.scan();
    for (const h of this.hostRegistry.getAll()) {
      if (!(h instanceof RemoteHost) || !h.connected) continue;
      void this.remoteScanner(h)
        .scan()
        .catch(() => {});
    }
  }

  private remoteScanner(h: RemoteHost): GitScanner<Workspace> {
    const existing = this.scanners.get(h.id);
    if (existing) return existing;
    const scanner = new GitScanner(
      () => [...this.workspaces.values()].filter((w) => !w.isArchived && w.hostId === h.id),
      (w) =>
        this.broadcastUI({
          type: "workspace_git_update",
          workspaceId: w.id,
          git: w.git,
          pr: w.pr,
        }),
      (cwd) => h.request("git", { cwd }),
      (cwd, branch) => h.request("pr", { cwd, branch }),
    );
    this.scanners.set(h.id, scanner);
    return scanner;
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
    this.quotaTimer = setInterval(() => this.refreshQuotaIfStale(), 60_000);
    this.scanVisibleGit();
  }

  private stopClientPolling(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.statusTimer) clearInterval(this.statusTimer);
    if (this.branchTimer) {
      clearInterval(this.branchTimer);
      this.clearGitState();
    }
    if (this.quotaTimer) clearInterval(this.quotaTimer);
    this.heartbeatTimer = this.statusTimer = this.branchTimer = this.quotaTimer = null;
  }

  private clearGitState(): void {
    this.git.clear();
    for (const scanner of this.scanners.values()) scanner.clear();
    for (const w of this.workspaces.values()) {
      w.git = null;
      w.pr = null;
    }
  }

  // settings.json holds several independent values; patch rather than
  // overwrite so one writer does not wipe the others.
  private updateSettings(patch: Partial<RuntimeSettings>): void {
    saveSettings(this.baseDir, { ...loadSettings(this.baseDir), ...patch });
  }

  private sendJson(ws: Peer, msg: unknown): void {
    if (typeof ws === "function") return ws(msg);
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  private broadcastUI(msg: unknown): void {
    if (this.library) return this.library.publish(msg as Record<string, unknown>);
    if (this.uiClients.size === 0) return;
    const data = JSON.stringify(msg);
    for (const ws of this.uiClients) {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    }
  }

  private sweepDeadClients(): void {
    for (const ws of this.uiClients) {
      if (!this.alive.has(ws)) {
        ws.terminate();
        continue;
      }
      this.alive.delete(ws);
      ws.ping();
    }
  }

  private onConnect(ws: WebSocket): void {
    this.uiClients.add(ws);
    if (this.uiClients.size === 1) this.history.warm();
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
        const routed = this.libraries?.route(msg, (body) => this.sendJson(ws, body));
        if (routed) void this.route(ws, () => routed);
        else void this.handleMessage(ws, msg);
      } catch (e) {
        this.sendJson(ws, { type: "error", message: `Invalid message: ${String(e)}` });
      }
    });

    ws.on("close", () => {
      this.uiClients.delete(ws);
      if (this.uiClients.size === 0) this.stopClientPolling();
    });

    this.projects.showAllAwaiting();
    const devices = this.libraries?.view();
    this.sendJson(ws, {
      type: "init",
      // Identifies the served bundle; a client that reconnects and sees a
      // different id reloads itself (home-screen apps never reload on their own).
      buildId: this.http.buildId(),
      workspaces: [
        ...[...this.workspaces.values()].map((w) => this.listInfo(w)),
        ...(devices?.workspaces ?? []),
      ],
      config: {
        accounts: Object.keys(this.config.accounts),
        defaultAccount: this.defaultAccount,
        presets: AGENT_PRESETS,
        // Each with the effort levels /effort and add_agent accept for it.
        models: MODEL_OPTIONS.map((m) => ({ ...m, effortLevels: effortLevelsForModel(m.id) })),
        commands: this.commands,
        hosts: this.config.hosts,
        archiveAfterDays: this.config.workspace.archive_after_days,
      },
      hosts: this.hostRegistry.getAllInfo(),
      projects: [...this.projects.list(), ...(devices?.projects ?? [])],
      issues: { ...this.projects.issueSets(), ...devices?.issues },
    });
    this.sendJson(ws, this.getSystemStatus());
    this.refreshQuotaIfStale();
    if (this.uiClients.size === 1) this.startClientPolling();
  }

  private handleMessage(ws: Peer, msg: Record<string, unknown>): void | Promise<void> {
    switch (msg.type) {
      case "load_messages": {
        const workspace = this.workspaces.get(msg.workspaceId as string);
        if (!workspace) return;
        const before = (msg.before as number) ?? Infinity;
        const limit = Math.min((msg.limit as number) ?? 50, 200);
        const page = this.messagePage(workspace, before, limit);
        if (!page) return;
        this.sendJson(ws, {
          type: "workspace_messages",
          workspaceId: workspace.id,
          messages: summarizeMessages(page.messages),
          hasMore: page.hasMore,
          // Echoed so the client can tell an older page from a resync of
          // the newest one (the latter replaces, the former prepends).
          before: before === Infinity ? null : before,
        });
        return;
      }

      case "load_message_details": {
        const workspace = this.workspaces.get(msg.workspaceId as string);
        if (!workspace) return;
        const message = this.readMessage(workspace, msg.messageId);
        if (!message) return;
        this.sendJson(ws, {
          type: "message_details",
          workspaceId: workspace.id,
          messageId: message.id,
          events: stripEventsInnerEvents(message.events ?? []),
        });
        return;
      }

      case "load_subagent_events": {
        const workspace = this.workspaces.get(msg.workspaceId as string);
        if (workspace) {
          const message = this.readMessage(workspace, msg.messageId);
          if (message === null) return;
          const ev = message?.events?.find((e) => e.subagent?.taskId === msg.taskId);
          this.sendJson(ws, {
            type: "subagent_events",
            workspaceId: msg.workspaceId,
            messageId: msg.messageId,
            taskId: msg.taskId,
            events: ev?.subagent?.events ?? [],
          });
        }
        return;
      }

      case "create_workspace":
        return this.route(ws, () =>
          this.createWorkspace(
            ws,
            msg.name as string,
            msg.path as string,
            msg.hostId as string | undefined,
            msg.projectName as string | undefined,
          ),
        );

      case "create_project":
        return this.route(ws, () =>
          this.createProject(
            ws,
            msg.name as string,
            msg.path as string,
            msg.model as string | undefined,
            msg.hostId as string | undefined,
          ),
        );

      case "rename_project":
        this.projectAction(ws, () =>
          this.projects.rename(msg.projectId as string, msg.name as string),
        );
        return;

      case "delete_project":
        this.projectAction(ws, () => this.projects.delete(msg.projectId as string));
        return;

      case "list_dirs":
        void this.route(ws, async () => {
          const h = this.target(msg.hostId as string | undefined);
          const remote = this.remote(h.id);
          const prefix = typeof msg.prefix === "string" ? msg.prefix : "";
          this.sendJson(ws, {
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
          .then((hits) => this.sendJson(ws, { type: "search_results", query, hits }))
          .catch(() => {});
        return;
      }

      case "delete_workspace":
        this.deleteWorkspace(msg.workspaceId as string);
        return;

      case "add_agent":
        this.addAgent(
          ws,
          msg.workspaceId as string,
          msg.name as string,
          msg.model as string,
          msg.avatar as string,
          msg.color as string,
          msg.permissionMode as string | undefined,
          msg.account as string | undefined,
          (msg.effort as string | undefined) || undefined,
        );
        return;

      case "remove_agent":
        this.removeAgent(msg.workspaceId as string, msg.agentId as string);
        return;

      case "send_message": {
        const rawImages = msg.images as Array<{ name: string; url: string }> | undefined;
        const images = rawImages?.length
          ? rawImages.map((img) => ({
              name: img.name,
              url: img.url,
              path: path.join(this.uploadsDir, path.basename(img.url)),
            }))
          : undefined;
        const quote = msg.quote as
          { messageId: string; agentId: string | null; content: string } | undefined;
        const send = () =>
          this.sendMessage(
            msg.workspaceId as string,
            msg.content as string,
            msg.target as string | undefined,
            images,
            quote,
          );
        // Sends keep their order even when one waits on an image download.
        const wsId = msg.workspaceId as string;
        const missing = images?.filter((img) => !fs.existsSync(img.path)) ?? [];
        const prev = this.sendOrder.get(wsId);
        if (!prev && missing.length === 0) {
          void send();
          return;
        }
        const next = (prev ?? Promise.resolve())
          .then(() => (missing.length ? this.fetchRemoteImages(missing) : undefined))
          .then(() => {
            void send();
          });
        this.sendOrder.set(wsId, next);
        void next.finally(() => {
          if (this.sendOrder.get(wsId) === next) this.sendOrder.delete(wsId);
        });
        return;
      }

      case "abort":
        this.abortAgent(msg.workspaceId as string, msg.agentId as string | undefined);
        return;

      // Stop the running turn only; background tasks and wake-ups go on.
      case "interrupt": {
        const workspace = this.workspaces.get(msg.workspaceId as string);
        const agentId = msg.agentId as string | undefined;
        if (!workspace) return;
        return (agentId ? workspace.interruptAgent(agentId) : workspace.interruptAll())
          .then(() => undefined)
          .catch((e: unknown) =>
            this.sendJson(ws, {
              type: "error",
              message: `Stop failed: ${e instanceof Error ? e.message : String(e)}`,
            }),
          );
      }

      case "cancel_wakeup": {
        const workspace = this.workspaces.get(msg.workspaceId as string);
        const refused = workspace
          ? workspace.cancelWake(msg.agentId as string)
          : "No wake-up to cancel";
        if (refused) this.sendJson(ws, { type: "error", message: refused });
        return;
      }

      // A client showed the session: its messages are read on every device.
      case "mark_seen": {
        const workspace = this.workspaces.get(msg.workspaceId as string);
        if (!workspace) return;
        if (workspace.unseen) {
          workspace.unseen = 0;
          this.persistWorkspace(workspace.id);
        }
        this.broadcastUI({ type: "workspace_seen", workspaceId: workspace.id });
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

      case "archive_workspace":
        this.archiveWorkspace(msg.workspaceId as string, false);
        return;

      case "unarchive_workspace": {
        const workspace = this.workspaces.get(msg.workspaceId as string);
        if (workspace) this.unarchiveWorkspace(workspace);
        return;
      }

      case "purge_archived": {
        // One project's archived sessions, those in no project (null), or
        // every one (no projectId). A project goes with its lead: only an
        // explicit delete does that.
        const scope = msg.projectId as string | null | undefined;
        for (const w of [...this.workspaces.values()]) {
          if (!w.isArchived) continue;
          const link = w.projectLink && this.projects.get(w.projectLink.projectId) && w.projectLink;
          if (scope === null && link) continue;
          if (scope && link?.projectId !== scope) continue;
          if (link?.role === "lead") continue;
          this.deleteWorkspace(w.id);
        }
        return;
      }

      case "archive_project":
        this.projectAction(ws, () =>
          this.projects.setArchived(msg.projectId as string, msg.archived !== false),
        );
        return;

      case "set_reporting": {
        const id = msg.workspaceId as string;
        const workspace = this.workspaces.get(id);
        if (workspace && this.dormantHistories.has(id) && !this.ensureLoaded(workspace)) return;
        this.projectAction(ws, () => this.projects.setReporting(id, msg.reports === true));
        return;
      }

      case "cancel_queued": {
        const workspace = this.workspaces.get(msg.workspaceId as string);
        if (!workspace || !this.ensureLoaded(workspace)) return;
        if (workspace.cancelQueued(msg.messageId as string)) {
          this.persistWorkspaceNow(workspace.id);
          this.broadcastUI({
            type: "message_removed",
            workspaceId: workspace.id,
            messageId: msg.messageId,
          });
        }
        return;
      }

      case "debug_rate_limit": {
        if (process.env.AGENT_TEAM_DEBUG !== "1") return;
        const workspace = this.workspaces.get(msg.workspaceId as string);
        if (workspace && this.dormantHistories.has(workspace.id) && !this.ensureLoaded(workspace))
          return;
        const entry = workspace?.agents.get(msg.agentId as string);
        entry?.session.simulateRateLimit?.({
          rateLimitType: msg.rateLimitType as string | undefined,
          resetsAt: msg.resetsAt as number | undefined,
        });
        return;
      }

      case "cancel_subagent": {
        const workspace = this.workspaces.get(msg.workspaceId as string);
        if (!workspace) {
          this.sendJson(ws, { type: "error", message: "Workspace not found" });
          return;
        }
        try {
          workspace.cancelSubagent(msg.agentId as string, msg.taskId as string);
        } catch (e) {
          this.sendJson(ws, {
            type: "error",
            message: `${e instanceof Error ? e.message : String(e)}`,
          });
        }
        return;
      }

      case "clear_context": {
        const workspace = this.workspaces.get(msg.workspaceId as string);
        if (workspace && this.ensureLoaded(workspace)) {
          workspace.clearContext(msg.agentId as string);
          this.persistWorkspace(workspace.id);
        }
        return;
      }

      case "forward_message":
        void this.forwardMessage(
          msg.workspaceId as string,
          msg.messageId as string,
          msg.targetAgentId as string,
        );
        return;

      case "restart_server":
        this.restartServer();
        return;

      // Application-level liveness probe: browsers cannot see ws ping/pong
      // frames, so the client sends its own and expects a reply.
      case "ping":
        this.sendJson(ws, { type: "pong" });
        return;

      default:
        this.sendJson(ws, { type: "error", message: `Unknown message type: ${String(msg.type)}` });
    }
  }

  private messagePage(
    w: Workspace,
    before: number,
    limit: number,
  ): { messages: Message[]; hasMore: boolean } | undefined {
    if (
      (w.isArchived || this.dormantHistories.has(w.id)) &&
      !w.messagesLoaded &&
      (before === Infinity || Number.isFinite(before)) &&
      Number.isInteger(limit) &&
      limit > 0
    ) {
      try {
        const page = historyOf(this.baseDir).page(w.id, before, limit);
        for (const message of page.messages) {
          if (message.events) normalizeEvents(message.events);
        }
        return page;
      } catch (e) {
        this.reportHistoryReadError(w, e);
        return;
      }
    }
    if (!this.ensureLoaded(w)) return;
    const all = w.getMessages();
    const older = before === Infinity ? all : all.filter((m) => m.timestamp < before);
    // A prompt and its reply often share a millisecond. Include every
    // message at the cursor so the client can deduplicate them by id.
    const tied = before === Infinity ? [] : all.filter((m) => m.timestamp === before);
    return { messages: [...older.slice(-limit), ...tied], hasMore: older.length > limit };
  }

  private readMessage(w: Workspace, id: unknown): Message | null | undefined {
    if (typeof id !== "string") return;
    if (w.messagesLoaded || (!w.isArchived && !this.dormantHistories.has(w.id))) {
      if (this.ensureLoaded(w)) return w.getMessages().find((m) => m.id === id);
      return null;
    }
    try {
      const message = historyOf(this.baseDir).message(w.id, id);
      if (message?.events) normalizeEvents(message.events);
      return message;
    } catch (e) {
      this.reportHistoryReadError(w, e);
      return null;
    }
  }

  private async createWorkspace(
    ws: Peer,
    name: string,
    pathInput: string,
    hostId?: string,
    projectName?: string,
  ): Promise<void> {
    hostId = this.target(hostId).id;
    const remote = this.remote(hostId);
    const resolved = remote
      ? await remote.request<{ cwd: string; root: string }>("resolve", { cwd: pathInput })
      : undefined;
    const cwd = resolved ? resolved.cwd : resolveWorkspacePath(pathInput ?? "");
    if (!cwd) {
      this.sendJson(ws, { type: "error", message: `Not a directory: ${pathInput}` });
      return;
    }
    // A workspace is a session of its folder's project (made, with its lead,
    // if the folder has none yet).
    this.projectAction(ws, () => {
      const project = this.projects.ensureFor(cwd, projectName, hostId, resolved?.root);
      this.makeWorkspace(name, cwd, hostId, {
        projectId: project.id,
        role: "worker",
        unreported: true,
      });
    });
  }

  private makeWorkspace(
    name: string,
    cwd: string,
    hostId?: string,
    projectLink?: ProjectLink,
  ): Workspace {
    const resolvedHostId = this.target(hostId).id;
    const id = genId("ws");
    const workspace = new Workspace(
      id,
      name,
      path.win32.basename(cwd),
      resolvedHostId,
      cwd,
      this.hostRegistry,
      this.makeCallbacks(),
    );

    // Same-folder workspaces share the scanner's cache; seed from it so the
    // header has branch/PR info from the first frame.
    const cached = this.remote(resolvedHostId) ? undefined : this.git.cached(cwd);
    if (cached) {
      workspace.git = cached.git;
      workspace.pr = cached.pr;
    }
    workspace.projectLink = projectLink;
    this.workspaces.set(id, workspace);
    try {
      this.persistWorkspaceNow(id);
      this.persistIndex();
    } catch (e) {
      this.workspaces.delete(id);
      workspace.dispose();
      throw e;
    }
    this.broadcastUI({ type: "workspace_created", workspace: workspace.getInfo() });
    return workspace;
  }

  // Deleting a project's lead deletes the project; a worker leaves its
  // objectives.
  private deleteWorkspace(workspaceId: string): void {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return;
    const link = ws.projectLink;
    if (link?.role === "lead" && this.projects.get(link.projectId)) {
      this.projects.delete(link.projectId);
      return;
    }
    this.projects.forget(ws);
    this.removeWorkspace(workspaceId);
  }

  private removeWorkspace(workspaceId: string): void {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return;
    ws.dispose();
    const timer = this.persistTimers.get(workspaceId);
    if (timer) clearTimeout(timer.timer);
    this.persistTimers.delete(workspaceId);
    this.workspaces.delete(workspaceId);
    this.dormantHistories.delete(workspaceId);
    deleteWorkspaceState(this.baseDir, workspaceId);
    this.history.changed();
    this.persistIndex();
    this.broadcastUI({ type: "workspace_deleted", workspaceId });
  }

  private addAgent(
    ws: Peer,
    workspaceId: string,
    name: string,
    model: string,
    avatar: string,
    color: string,
    permissionMode?: string,
    account?: string,
    effort?: string,
  ): void {
    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) {
      this.sendJson(ws, { type: "error", message: "Workspace not found" });
      return;
    }

    try {
      if (
        account &&
        !(
          this.remote(workspace.hostId)?.settings.accounts ?? Object.keys(this.config.accounts)
        ).includes(account)
      ) {
        this.sendJson(ws, { type: "error", message: `Unknown account: ${account}` });
        return;
      }
      if (effort && !effortLevelsForModel(model).includes(effort)) {
        this.sendJson(ws, { type: "error", message: `${model} has no effort ${effort}` });
        return;
      }
      this.addAgentTo(workspace, name, model, avatar, color, permissionMode, account, effort);
    } catch (e) {
      this.sendJson(ws, {
        type: "error",
        message: `${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  private addAgentTo(
    workspace: Workspace,
    name: string,
    model: string,
    avatar: string,
    color: string,
    permissionMode?: string,
    account?: string,
    effort?: string,
  ): void {
    if (!this.ensureLoaded(workspace))
      throw Error(`History of "${workspace.name}" could not be read`);
    const preset = MODEL_OPTIONS.find((m) => m.id === model);
    const backend = backendForModel(model);
    const agent = workspace.addAgent(
      name,
      model,
      avatar,
      color,
      {
        backend,
        effort: effort ?? preset?.effort,
        permissionMode: backend === "claude" ? (permissionMode ?? "bypassPermissions") : undefined,
        providerEnv: this.remote(workspace.hostId) ? undefined : this.sessionEnv(model, account),
      },
      account,
    );
    this.projects.installTools(workspace, agent.id);
    this.persistWorkspaceNow(workspace.id);
    // With its runtime state (effort, the levels it takes), as agent_updated sends it.
    const entry = workspace.agents.get(agent.id);
    this.broadcastUI({
      type: "agent_added",
      workspaceId: workspace.id,
      agent: entry ? workspace.agentInfo(entry) : agent,
    });
  }

  // Long-lived OAuth token (from `claude setup-token`) for a named account;
  // the env var takes precedence over the locally logged-in credentials in
  // the spawned session, which is exactly the multi-account switch we want.
  private sessionEnv(model: string, account?: string) {
    return sessionEnvironment(this.config, this.defaultAccount, model, account);
  }
  // Re-resolve credentials for every live session (after a config reload or a
  // default-account switch). Idle Claude sessions restart their query on the
  // next message, resuming the same session id under the new account.
  private reapplyAccountEnv(): void {
    for (const ws of this.workspaces.values()) {
      for (const entry of ws.agents.values()) {
        entry.session.setProviderEnv?.(this.sessionEnv(entry.info.model, entry.info.account));
      }
    }
  }

  private setDefaultAccount(ws: Peer, account: string | null): void {
    if (account && !this.config.accounts[account]) {
      this.sendJson(ws, { type: "error", message: `Unknown account: ${account}` });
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
    const configPath = path.join(this.baseDir, "config.toml");
    fs.watchFile(configPath, { interval: 2000 }, () => {
      try {
        const next = loadConfig(this.baseDir);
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
        this.config = next;
        this.broadcastUI({ type: "hosts_update", hosts: this.hostRegistry.getAllInfo() });
      } catch (e) {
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
      if (this.config.node.enabled)
        void this.browser.apply(this.config.browser).catch((e: unknown) => {
          console.error("[browser] reload failed:", e instanceof Error ? e.message : String(e));
        });
      this.quota.invalidate();
      this.refreshQuotaIfStale();
      this.broadcastUI({
        type: "config_update",
        accounts: Object.keys(this.config.accounts),
        defaultAccount: this.defaultAccount,
      });
      console.log("[config] reloaded config.toml");
    });
  }

  private removeAgent(workspaceId: string, agentId: string): void {
    const workspace = this.workspaces.get(workspaceId);
    if (!workspace || !this.ensureLoaded(workspace)) return;

    const dropped = workspace.removeAgent(agentId);
    if (!dropped) return;
    this.persistWorkspaceNow(workspaceId);
    for (const messageId of dropped) {
      this.broadcastUI({ type: "message_removed", workspaceId, messageId });
    }
    this.broadcastUI({ type: "agent_removed", workspaceId, agentId });
  }

  private async fetchRemoteImages(
    images: Array<{ name: string; url: string; path: string }>,
  ): Promise<void> {
    const remoteBase = this.config.server.remote_uploads_url;
    if (!remoteBase) return;
    await Promise.all(
      images.map(async (img) => {
        const filename = path.basename(img.url);
        if (!/^[\w.-]+$/.test(filename)) return;
        const url = `${remoteBase}/${filename}`;
        try {
          await execFileAsync(
            "curl",
            ["-sfL", "--connect-timeout", "10", "--max-time", "30", "-o", img.path, url],
            { windowsHide: true, timeout: 35000 },
          );
          console.log(`[fetchRemoteImages] ${url} → ${img.path}`);
        } catch (e) {
          console.error(`[fetchRemoteImages] failed to download ${url}:`, e);
        }
      }),
    );
  }

  private async sendMessage(
    workspaceId: string,
    content: string,
    target?: string,
    images?: Array<{ name: string; url: string; path: string }>,
    quote?: { messageId: string; agentId: string | null; content: string },
  ): Promise<void> {
    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) {
      this.broadcastUI({ type: "error", message: "Workspace not found" });
      return;
    }
    if (!this.unarchiveWorkspace(workspace)) return;

    try {
      await workspace.sendMessage(content, target, images, quote);
    } catch (e) {
      this.broadcastUI({
        type: "error",
        message: `${e instanceof Error ? e.message : String(e)}`,
      });
    }

    this.persistWorkspace(workspaceId);
  }

  private async forwardMessage(
    workspaceId: string,
    messageId: string,
    targetAgentId: string,
  ): Promise<void> {
    const workspace = this.workspaces.get(workspaceId);
    if (!workspace || !this.unarchiveWorkspace(workspace)) return;
    try {
      await workspace.forwardMessage(messageId, targetAgentId);
    } catch (e) {
      this.broadcastUI({ type: "error", message: `${e instanceof Error ? e.message : String(e)}` });
    }
    this.persistWorkspace(workspaceId);
  }

  private abortAgent(workspaceId: string, agentId?: string): void {
    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) return;
    if (agentId) {
      workspace.abortAgent(agentId);
    } else {
      workspace.abortAll();
    }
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
systemctl --user restart agent-team-server
`;
    const tmpScript = path.join(os.tmpdir(), "agent-team-restart.sh");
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

  private persistWorkspace(workspaceId: string, delay = 500, action?: SaveAction): void {
    const pending = this.persistTimers.get(workspaceId);
    if (pending && pending.delay <= delay) return;
    if (pending) clearTimeout(pending.timer);
    const timer = setTimeout(() => {
      try {
        this.persistWorkspaceNow(workspaceId);
      } catch (e) {
        console.error(`[state] ${workspaceId}: not saved, trying again`, e);
      }
    }, delay);
    this.persistTimers.set(workspaceId, { timer, delay, action: action ?? pending?.action });
  }

  private persistWorkspaceNow(workspaceId: string, action?: SaveAction): void {
    const pending = this.persistTimers.get(workspaceId);
    if (pending) {
      clearTimeout(pending.timer);
      this.persistTimers.delete(workspaceId);
      if (action !== "archive") action = pending.action ?? action;
    }
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return;
    try {
      this.save(ws, action !== undefined);
    } catch (e) {
      this.persistWorkspace(workspaceId, 5000, action);
      throw e;
    }
    if (action && ws.isArchived) {
      if (ws.isIdle) {
        ws.unloadMessages();
        this.dormantHistories.delete(ws.id);
      }
      if (action === "archive") {
        this.broadcastUI({
          type: "workspace_archived",
          workspaceId: ws.id,
          archivedAt: ws.archivedAt,
        });
      }
    }
  }

  // Writes the messages that changed; with `all`, compares every one, which
  // is done before a history leaves memory.
  private save(ws: Workspace, all = false): void {
    const changed = ws.takeChanged();
    try {
      if (saveWorkspace(this.baseDir, ws.getState(), all ? "all" : changed)) {
        this.history.changed();
      }
    } catch (e) {
      ws.touch(changed);
      throw e;
    }
  }

  private persistIndex(): void {
    saveIndex(this.baseDir, [...this.workspaces.keys(), ...this.excludedIds]);
  }

  private persistAll(): void {
    const pending = new Set(this.persistTimers.keys());
    for (const { timer } of this.persistTimers.values()) clearTimeout(timer);
    this.persistTimers.clear();
    for (const ws of this.workspaces.values()) {
      if (!ws.messagesLoaded && !pending.has(ws.id)) continue;
      try {
        this.save(ws, true);
      } catch (e) {
        console.error(`[state] ${ws.id}: not saved`, e);
      }
    }
    this.persistIndex();
  }

  private restoreState(index?: ReturnType<typeof libraryIndex>): void {
    const states = loadAll(
      this.baseDir,
      (id) => this.hostRegistry.get(id)?.type === "local",
      index
        ? (id, state) => {
            if (
              state?.id === id &&
              (state.hostId || "local") === "local" &&
              (!state.projectLink || this.projects.get(state.projectLink.projectId))
            )
              return true;
            this.excludedIds.push(id);
            return false;
          }
        : undefined,
      index?.headers,
    );
    if (states.length === 0) return;

    for (const wsState of states) {
      const id = wsState.hostId || "local";
      if (!this.hostRegistry.get(id)) this.hostRegistry.register(this.newRemote(id, id));
      if (!this.remote(id))
        for (const agent of wsState.agents) {
          agent.session.config.providerEnv = this.sessionEnv(agent.model, agent.account);
        }
      const workspace = Workspace.fromState(wsState, this.hostRegistry, this.makeCallbacks());
      if (workspace.isArchived) workspace.unloadMessages();
      this.workspaces.set(workspace.id, workspace);
      // Turns the stop cut short are written (and searchable) right away.
      if (workspace.hasChanges()) this.persistWorkspaceNow(workspace.id);
      this.projects.installTools(workspace);
    }
    // Messages still queued when the server went down, and retries of turns
    // a rate limit paused; spaced out so a restart does not start many CLI
    // sessions at once.
    for (const workspace of this.workspaces.values()) {
      if (workspace.isArchived) continue;
      for (const [agentId, entry] of workspace.agents) {
        if (entry.retryPending) {
          this.scheduleRetry(workspace.id, agentId, (entry.pausedUntil ?? 0) - Date.now());
        } else if (
          !this.remote(workspace.hostId) &&
          workspace.messages.some((m) => m.status === "queued" && m.queuedFor === agentId)
        ) {
          setTimeout(() => workspace.dequeueNext(agentId), this.projects.takeStartSlot(1000));
        }
      }
    }

    try {
      this.projects.adoptAll();
    } catch (e) {
      console.error("[projects] workspaces from before projects stay on their own", e);
    }
    this.projects.archiveShelved();
    this.projects.recheckWorkers();
    const dormantBefore = Date.now() - DORMANT_HISTORY_MS;
    for (const state of states) {
      if (
        state.messages?.length &&
        state.messages.every(
          (m) => m.kind && m.status !== "streaming" && m.status !== "queued" && !m.steering,
        )
      ) {
        const workspace = this.workspaces.get(state.id);
        if (workspace) this.releaseDormantHistory(workspace, dormantBefore);
      }
    }
    const archived = [...this.workspaces.values()].filter((w) => w.isArchived).length;
    console.log(`Restored ${this.workspaces.size} workspace(s), ${archived} archived`);
  }

  private releaseDormantHistory(w: Workspace, before: number): void {
    if (
      w.isArchived ||
      this.hostRegistry.get(w.hostId)?.type !== "local" ||
      !w.messagesLoaded ||
      w.lastActivityAt > before ||
      w.hasChanges() ||
      !w.isQuiet ||
      (w.projectLink?.role === "worker" && !w.projectLink.unreported) ||
      [...w.agents.values()].some(({ session }) => session.getState().pendingTaskNotes?.length)
    )
      return;
    w.getInfo(false);
    w.unloadMessages();
    historyOf(this.baseDir).release(w.id);
    this.dormantHistories.add(w.id);
  }

  // ---- Projects ---------------------------------------------------------

  private async createProject(
    ws: Peer,
    name: string,
    pathInput: string,
    model?: string,
    hostId?: string,
  ): Promise<void> {
    hostId = this.target(hostId).id;
    const remote = this.remote(hostId);
    const root = remote
      ? (await remote.request<{ cwd: string }>("resolve", { cwd: pathInput })).cwd
      : resolveWorkspacePath(pathInput ?? "");
    if (!root) {
      this.sendJson(ws, { type: "error", message: `Not a directory: ${pathInput}` });
      return;
    }
    this.projectAction(ws, () =>
      this.projects.create(
        name?.trim() || path.win32.basename(root),
        root,
        model || undefined,
        hostId,
      ),
    );
  }

  private projectAction(ws: Peer, action: () => unknown): void {
    try {
      action();
    } catch (e) {
      this.sendJson(ws, { type: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }

  // What was said, in every history.
  private async search(query: string): Promise<SearchHit[]> {
    const sessions = [...this.workspaces.values()].map((w) => ({ id: w.id, name: w.name }));
    const [local, devices] = await Promise.all([
      sidebarHits(this.history, query, sessions, 50),
      this.libraries?.search(query) ?? [],
    ]);
    return [...local, ...devices].sort((a, b) => b.timestamp - a.timestamp).slice(0, 50);
  }

  // A workspace as the list shows it: no history.
  private listInfo(w: Workspace): WorkspaceInfo {
    const info = w.getInfo(false);
    return this.projects.awaitsUser(w) ? { ...info, awaitsUser: true } : info;
  }

  private projectHost(): ProjectHost {
    return {
      workspaces: () => this.workspaces.values(),
      workspace: (id) => this.workspaces.get(id),
      createWorkspace: (name, cwd, link, id) => this.makeWorkspace(name, cwd, id, link),
      remote: (id) => this.remote(id ?? "local"),
      devices: () => this.hostRegistry.getAllInfo(),
      addAgent: (w, name, model, avatar, color, effort) =>
        this.addAgentTo(w, name, model, avatar, color, undefined, undefined, effort),
      projectDefaults: (id) =>
        this.remote(id ?? "local")?.settings.projects ?? this.config.projects,
      removeWorkspace: (id) => this.removeWorkspace(id),
      archiveWorkspace: (w) => {
        if (!w.isIdle) return false;
        if (!w.isArchived) this.archive(w);
        return true;
      },
      restoreWorkspace: (w) => this.unarchiveWorkspace(w),
      loadWorkspace: (w) => this.ensureLoaded(w),
      lastReply: (w) => {
        if (this.dormantHistories.has(w.id)) {
          try {
            return historyOf(this.baseDir).lastReply(w.id);
          } catch (e) {
            this.reportHistoryReadError(w, e);
          }
        }
      },
      history: this.history,
      persistWorkspace: (w) => this.persistWorkspace(w.id),
      saveWorkspaceNow: (w) => this.persistWorkspaceNow(w.id),
      workspaceChanged: (w) =>
        this.broadcastUI({ type: "workspace_updated", workspace: this.listInfo(w) }),
      broadcast: (msg) => this.broadcastUI(msg),
    };
  }

  // ---- Archiving -------------------------------------------------------
  // An archived workspace stays in the list but costs nothing: its history
  // is on disk only, its idle CLI child processes are gone, and the branch
  // scanner skips it. Browsing reads from disk without loading the transcript.

  // False when the history on disk cannot be read; the workspace then stays
  // unloaded so nothing saves an empty history over it.
  private ensureLoaded(ws: Workspace): boolean {
    if (ws.messagesLoaded) return true;
    try {
      ws.setMessages(loadWorkspaceMessages(this.baseDir, ws.id));
      this.dormantHistories.delete(ws.id);
      return true;
    } catch (e) {
      this.reportHistoryReadError(ws, e);
      return false;
    }
  }

  private reportHistoryReadError(ws: Workspace, error: unknown): void {
    console.error(`[state] ${ws.id}: history unreadable`, error);
    this.broadcastUI({
      type: "error",
      message: `History of "${ws.name}" could not be read: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  private archiveWorkspace(workspaceId: string, auto: boolean): void {
    const ws = this.workspaces.get(workspaceId);
    if (!ws || ws.isArchived) return;
    if (ws.projectLink?.role === "lead") {
      if (!auto) {
        this.broadcastUI({
          type: "error",
          message: "A lead goes with its project: archive the project",
        });
      }
      return;
    }
    if (!ws.isIdle) {
      if (!auto) this.broadcastUI({ type: "error", message: "Workspace is still busy" });
      return;
    }
    this.archive(ws);
  }

  private archive(ws: Workspace): void {
    ws.abortAll();
    ws.settleForArchive();
    ws.archivedAt = Date.now();
    this.persistWorkspaceNow(ws.id, "archive");
  }

  private unarchiveWorkspace(ws: Workspace): boolean {
    if (!this.ensureLoaded(ws)) return false;
    if (!ws.isArchived) return true;
    const archivedAt = ws.archivedAt;
    ws.archivedAt = null;
    try {
      this.persistWorkspaceNow(ws.id);
    } catch (e) {
      ws.archivedAt = archivedAt;
      throw e;
    }
    this.broadcastUI({ type: "workspace_unarchived", workspaceId: ws.id });
    try {
      this.projects.restored(ws);
    } catch (e) {
      console.error(`[projects] ${ws.id} stays outside a project`, e);
    }
    this.projects.showAwaiting(ws);
    return true;
  }

  private sweepArchives(): void {
    const days = this.config.workspace.archive_after_days;
    if (!days) return;
    const cutoff = Date.now() - days * 86400_000;
    for (const ws of this.workspaces.values()) {
      if (ws.isArchived) {
        if (ws.messagesLoaded && ws.isIdle) this.persistWorkspaceNow(ws.id, "unload");
        continue;
      }
      if (ws.lastActivityAt > cutoff || ws.projectLink?.role === "lead") continue;
      this.archiveWorkspace(ws.id, true);
    }
  }

  // Rate-limit recovery policy:
  //  - five_hour: hold the agent's queue and auto-retry the failed prompt
  //    shortly after the window resets ("wait it out"); a turn the CLI
  //    started is no prompt of ours, the agent is told to carry on instead
  //  - weekly-type limits (seven_day / fable pools): fail over the DEFAULT
  //    account to another credential and retry immediately — agents pinned to
  //    an explicit account are left alone (switching under them would be
  //    surprising), they just get the error message.
  // Agents limited in the same window share its reset: their retries take
  // start slots like any start. The pause is saved with the agent, so a
  // restart schedules the retry again.
  private scheduleRetry(wsId: string, agentId: string, delay: number): void {
    const key = `${wsId}:${agentId}`;
    clearTimeout(this.retryTimers.get(key));
    this.retryTimers.set(
      key,
      setTimeout(
        () => {
          this.retryTimers.delete(key);
          const w = this.workspaces.get(wsId);
          if (!w || !w.agents.has(agentId) || w.isArchived) return;
          // A turn whose output could not be saved does not run; try later.
          if (!this.ensureLoaded(w)) {
            this.scheduleRetry(wsId, agentId, 60_000);
            return;
          }
          if (!w.retryLast(agentId)) w.dequeueNext(agentId);
          this.persistWorkspace(wsId);
          this.projects.workerIdle(w);
        },
        this.projects.takeStartSlot(Math.max(delay, 1000)),
      ),
    );
  }

  private handleRateLimit(
    wsId: string,
    agentId: string,
    info: { rateLimitType?: string; resetsAt?: number },
  ): void {
    const ws = this.workspaces.get(wsId);
    const entry = ws?.agents.get(agentId);
    if (!ws || !entry) return;
    const agentName = entry.info.name;
    // A limit on a turn the CLI started itself: no prompt of ours to retry.
    if (!entry.currentMsg && !entry.retryPending) entry.lastPrompt = undefined;

    // The accounts below are Claude logins: a Codex limit of any window
    // waits for its reset.
    const codex = backendForModel(entry.info.model) === "codex";
    if (!info.rateLimitType || info.rateLimitType === "five_hour" || codex) {
      // A wake-up or a task's report the same limit refused while the
      // retry waits: that retry stands, its time and start slot too.
      const now = Date.now();
      if (entry.retryPending && (entry.pausedUntil ?? 0) > now) return;
      // Retry one minute after the reset; a reset already past (clock skew,
      // a limit lifting late) or none named, in half an hour. Never sooner
      // than 1 min, nor later than 6 h from now unless a weekly reset is
      // named: then at that reset, every refused try in between being lost.
      const reset = info.resetsAt ? info.resetsAt * 1000 + 60_000 : 0;
      const retryAt = reset > now ? reset : now + 31 * 60_000;
      const cap = codex && info.rateLimitType === "seven_day" ? 8 * 86400_000 : 6 * 3600_000;
      const delay = Math.min(Math.max(retryAt - now, 60_000), cap);
      ws.pauseAgent(agentId, now + delay, true);
      const at = new Date(now + delay).toLocaleTimeString();
      const limit = info.rateLimitType === "seven_day" ? "weekly" : "5-hour";
      ws.postSystemMessage(
        entry.lastPrompt
          ? `⏳ **${agentName}** hit the ${limit} limit — auto-retrying at ${at}.`
          : `⏳ **${agentName}** hit the ${limit} limit — it will be told to carry on at ${at}.`,
      );
      this.persistWorkspace(wsId);
      this.scheduleRetry(wsId, agentId, delay);
      return;
    }

    // Weekly-type limit.
    if (entry.info.account) {
      ws.postSystemMessage(
        `🚫 **${agentName}** hit the ${info.rateLimitType.replace(/_/g, "-")} limit on its pinned account \`${entry.info.account}\`. Switch its account manually if needed.`,
      );
      return;
    }
    // Debounce: if both credentials are exhausted the rotations would
    // ping-pong; allow one auto-switch per 5 minutes.
    if (Date.now() - (this.lastAccountSwitchAt.get(ws.hostId) ?? 0) < 5 * 60_000) return;

    const device = this.remote(ws.hostId);
    const accounts = device
      ? Object.fromEntries(device.settings.accounts.map((n) => [n, { oauth_token: "" }]))
      : this.config.accounts;
    const current = effectiveAccount(
      undefined,
      device ? device.settings.defaultAccount : this.defaultAccount,
      accounts,
    );
    const next = pickFailoverAccount(current, accounts);
    if (next === undefined) return; // nowhere to go — the error message stands

    this.lastAccountSwitchAt.set(ws.hostId, Date.now());
    if (device) device.channel.notify("account", { account: next });
    else {
      this.defaultAccount = next;
      this.updateSettings({ defaultAccount: next });
      this.reapplyAccountEnv();
      this.broadcastUI({ type: "default_account", account: next });
    }
    ws.postSystemMessage(
      `🔁 ${info.rateLimitType.replace(/_/g, "-")} limit on \`${current ?? "local"}\` — switched the default account to \`${next ?? "local"}\` and retrying.`,
    );
    ws.pauseAgent(agentId, Date.now() + 1000, true);
    setTimeout(() => {
      const w = this.workspaces.get(wsId);
      if (!w) return;
      // The old query was started with the previous account's credentials
      // (setProviderEnv couldn't abort it because the turn was still
      // processing). Kill it so the retry starts a fresh query; unless the
      // retry already went (the user wrote meanwhile) or was dropped.
      const e = w.agents.get(agentId);
      if (!e?.retryPending) return;
      e.session.abort();
      if (!w.retryLast(agentId)) w.dequeueNext(agentId);
    }, 1000);
  }

  private makeCallbacks(): WorkspaceCallbacks {
    return {
      onNewMessage: (wsId, msg) => {
        const w = this.workspaces.get(wsId);
        if (w && this.remote(w.hostId) && (msg.status === "queued" || msg.status === "streaming"))
          this.persistWorkspaceNow(wsId);
        this.broadcastUI({ type: "new_message", workspaceId: wsId, message: msg });
      },
      onStreamEvent: (wsId, agentMsg, event) => {
        if (isLoggedEvent(event)) {
          appendLog(this.baseDir, wsId, { timestamp: Date.now(), messageId: agentMsg.id, event });
        }
        this.broadcastUI({
          type: "stream_event",
          workspaceId: wsId,
          messageId: agentMsg.id,
          event,
        });
        // A finished message changed later (a background task's end): its
        // turn will not save it.
        if (agentMsg.status !== "streaming") this.persistWorkspace(wsId);
      },
      onMessageDone: (wsId, msgId, status, content, events, patch) => {
        this.broadcastUI({
          type: "message_done",
          workspaceId: wsId,
          messageId: msgId,
          status,
          content,
          events: events ? stripEventsInnerEvents(events) : undefined,
          ...patch,
        });
        this.persistWorkspace(wsId);
      },
      onAgentBusy: (wsId, agentId) => {
        this.broadcastUI({ type: "agent_busy", workspaceId: wsId, agentId });
      },
      onAgentIdle: (wsId, agentId) => {
        this.broadcastUI({ type: "agent_idle", workspaceId: wsId, agentId });
        // A finished turn is the moment a PR is likely to have appeared or
        // moved; refresh it on the next scan instead of waiting a minute.
        const ws = this.workspaces.get(wsId);
        if (ws)
          (this.remote(ws.hostId) ? this.scanners.get(ws.hostId) : this.git)?.requestPrRefresh(
            ws.cwd,
          );
        if (ws) this.projects.workerIdle(ws);
      },
      onAgentState: (wsId, agentId, state) => {
        this.broadcastUI({ type: "agent_state", workspaceId: wsId, agentId, state });
        const ws = this.workspaces.get(wsId);
        if (ws && state === "idle") this.projects.workerIdle(ws);
      },
      onCommandsChanged: (wsId, commands) => {
        const remote = this.remote(this.workspaces.get(wsId)?.hostId ?? "local");
        if (remote) {
          remote.commands = mergeLocalCommands(commands);
          this.broadcastUI({ type: "hosts_update", hosts: this.hostRegistry.getAllInfo() });
          return;
        }
        this.commands = mergeLocalCommands(commands);
        this.updateSettings({ commands });
        this.broadcastUI({ type: "commands_update", commands: this.commands });
      },
      onRateLimit: (wsId, agentId, info) => this.handleRateLimit(wsId, agentId, info),
      onCodexQuota: (limits) => this.quota.noteCodex(limits),
      onMessageRemoved: (wsId, messageId) =>
        this.broadcastUI({ type: "message_removed", workspaceId: wsId, messageId }),
      onAgentUpdated: (wsId, agent, transient) => {
        this.broadcastUI({ type: "agent_updated", workspaceId: wsId, agent });
        if (!transient) this.persistWorkspace(wsId);
      },
      onAgentActivity: (wsId, agentId, activity) => {
        this.broadcastUI({ type: "agent_activity", workspaceId: wsId, agentId, activity });
      },
      onAgentContext: (wsId, agentId, context, messageId) => {
        this.broadcastUI({
          type: "agent_context",
          workspaceId: wsId,
          agentId,
          context,
          ...(messageId ? { messageId } : {}),
        });
      },
      onUnhandled: (wsId, agentId, msg) => {
        appendLog(this.baseDir, wsId, { timestamp: Date.now(), agentId, unhandled: msg });
      },
      sessionEnv: (model, account) => this.sessionEnv(model, account),
    };
  }

  close(): void {
    this.stopClientPolling();
    for (const h of this.hostRegistry.getAll()) if (h instanceof RemoteHost) h.channel.close();
    this.browser?.close();
    this.projects.close();
    if (!this.library) fs.unwatchFile(path.join(this.baseDir, "config.toml"));
    for (const t of this.retryTimers.values()) clearTimeout(t);
    if (this.archiveTimer) clearInterval(this.archiveTimer);
    // Turns cut short are saved as such.
    for (const ws of this.workspaces.values()) {
      try {
        ws.abortAll("restart");
      } catch (e) {
        console.error(`[close] ${ws.id}:`, e);
      }
    }
    this.persistAll();
    void this.history.close();
    closeHistory(this.baseDir);
    this.libraries?.close();
    this.wss?.close();
    this.httpServer?.close();
  }
}

function genId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}
