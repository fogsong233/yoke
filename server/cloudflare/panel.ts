import { backendForModel } from "yoke-wire/presets";
import { probeRemoteSession, syncRemoteFingerprint, UsagePanel } from "../core/usage/panel";
import { PanelClients } from "../core/panel-clients";
import type { GitInfo } from "yoke-wire/protocol/git";
import { PluginStore, ProjectPlugins } from "../core/project/plugins";
import { TaskSearches } from "../core/search/tasks";
import { History } from "./history";
import { Libraries } from "../core/libraries";
import { remoteLibraryTarget } from "../core/library-execution";
import { hostedCache } from "./cache";
import { ServerCore } from "../core/center";
import { SurfaceSessions } from "../core/surface/sessions";
import type { SurfaceClientAccess } from "../core/surface/router";
import { Projects } from "./projects";
import { Receipts } from "./receipts";
import type { Uploads } from "./uploads";
import type { WebSocket as WorkerSocket } from "@cloudflare/workers-types";
import { z } from "zod";
import { mergeLocalCommands } from "../core/workspace/commands";
import { WorkspaceCwdTracker } from "../core/workspace/cwd-tracker";
import type { RemoteHost } from "../core/remote";
import type { Store } from "./store";
import { Workspace, type Message, type WorkspaceCallbacks } from "../core/workspace/workspace";

const string = z.string().max(4096);
const message = z.object({
  type: z.string(),
  query: string.optional(),
  includeAgents: z.boolean().optional(),
  hostId: string.optional(),
  workspaceId: string.optional(),
  clientId: z.uuid().optional(),
  agentId: string.optional(),
  taskId: string.optional(),
  name: string.optional(),
  prefix: string.optional(),
  path: string.optional(),
  model: string.optional(),
  account: string.nullish(),
  targetAgentId: string.optional(),
  avatar: string.optional(),
  color: string.optional(),
  effort: string.optional(),
  target: string.optional(),
  content: z.string().max(500000).optional(),
  messageId: string.optional(),
  images: z.array(z.unknown()).optional(),
  quote: z
    .object({ messageId: string, agentId: string.nullable(), content: z.string() })
    .optional(),
  delivery: z.enum(["steer", "queue"]).optional(),
  before: z.number().nullish(),
  limit: z.number().int().positive().optional(),
});

export class Panel {
  readonly surfaces = new SurfaceSessions<WorkerSocket>();
  private readonly clients: PanelClients<WorkerSocket>;
  private workspaces: Map<string, Workspace>;
  private checkpoint = new Map<string, number>();
  private readonly searches: TaskSearches;
  private readonly core: ServerCore;
  private readonly cwdTracker: WorkspaceCwdTracker;
  private history: History;
  private receipts: Receipts;
  private plugins: ProjectPlugins;
  readonly projects: Projects;
  readonly libraries: Libraries;
  constructor(
    readonly hosts: Map<string, RemoteHost>,
    private store: Store,
    private uploads?: Uploads,
    private authorized: (socket: WorkerSocket) => boolean = () => true,
    private resourceChanged: () => void = () => {},
    private bindSurface?: (socket: WorkerSocket) => SurfaceClientAccess["bindPeer"],
    private canConfirm: (socket: WorkerSocket) => boolean = () => false,
    private delegationAccess?: (socket: WorkerSocket) => () => boolean,
  ) {
    this.receipts = new Receipts(store.state);
    this.workspaces = store.restore(hosts, this.callbacks);
    this.history = new History(store, this.workspaces);
    const data = new PluginStore((sql, ...args) =>
      store.state.storage.sql.exec<{ body?: string }>(sql, ...args),
    );
    this.plugins = new ProjectPlugins(() => data, {
      host: (id) => this.hosts.get(id),
      project: (id) => this.projects.manager.get(id),
      workspace: (id) => this.workspaces.get(id),
      load: (w) => w.messagesLoaded,
      lookup: (w, id) => store.message(w.id, id),
      patchCold: (w, id, widget) => store.patchPluginMessage(w.id, id, widget),
      save: (w) => store.save(w),
      changed: (w) =>
        this.broadcast({
          type: "workspace_updated",
          workspace: { ...w.getInfo(false), awaitsUser: this.projects.manager.awaitsUser(w) },
        }),
      emit: (body) => this.broadcast(body),
      rolesChanged: (id) => this.projects.manager.refreshPluginRoles(id),
    });
    this.projects = new Projects(
      store,
      hosts,
      this.workspaces,
      this.callbacks,
      (w) => {
        if (this.workspaces.get(w.id) === w) store.save(w);
      },
      (id) => {
        store.delete(id, () => {
          this.receipts.delete(id);
          this.plugins.forgetWorkspace(id);
          this.uploads?.delete(id);
        });
        const w = this.workspaces.get(id);
        this.workspaces.delete(id);
        this.checkpoint.delete(id);
        w?.dispose();
        this.broadcast({ type: "workspace_deleted", workspaceId: id });
      },
      (msg) => this.broadcast(msg),
      this.history,
      this.plugins,
      (w) => this.scanWorkspace(w, true),
    );
    this.searches = new TaskSearches({
      projects: this.projects.manager,
      tasks: this.workspaces,
      remote: (id) => this.hosts.get(id),
      library: () => this.libraries,
    });
    this.clients = new PanelClients<WorkerSocket>({
      usage: new UsagePanel(
        {
          ledger: () => store.usage(),
          workspace: (id) => this.workspaces.get(id),
          project: (id) => this.projects.get(id),
          probe: (target, runId, signal, onProgress) => {
            const w = this.workspaces.get(target.workspaceId);
            const entry = w?.agents.get(target.agentId);
            const model = entry?.info.model;
            const host = w && this.hosts.get(w.hostId);
            if (!model || !entry || !host || w.isArchived)
              return Promise.resolve({ status: "unsupported" });
            if (model !== target.expectedModel) return Promise.resolve({ status: "model-changed" });
            const config = entry.session.getState().config;
            return probeRemoteSession(
              host,
              target.agentId,
              model,
              runId,
              signal,
              {
                ...(target.count !== undefined && { count: target.count }),
                ...(target.strict !== undefined && { strict: target.strict }),
                backend: config.backend ?? backendForModel(model, host.settings.models),
                fast: config.fast,
              },
              onProgress,
            );
          },
          syncFingerprint: (target, force, runId, signal, onProgress) => {
            const w = this.workspaces.get(target.workspaceId);
            const host = w && this.hosts.get(w.hostId);
            if (!w || !host || w.isArchived || !w.agents.has(target.agentId))
              return Promise.resolve({ status: "unsupported" as const });
            return syncRemoteFingerprint(host, force, runId, signal, target.agentId, onProgress);
          },
        },
        () => this.libraries,
      ),
      projects: this.projects.manager,
      workspaces: this.workspaces,
      plugins: this.plugins,
      surfaces: this.surfaces,
      searches: this.searches,
      library: () => this.libraries,
      resource: (id) => this.resource(id, false),
      resourcesChanged: this.resourceChanged,
      store,
    });
    this.projects.initialize();
    for (const w of this.workspaces.values()) this.plugins.restore(w);
    this.core = new ServerCore({
      workspaces: this.workspaces,
      projects: this.projects.manager,
      describe: (w) => ({ ...w.getInfo(false), awaitsUser: this.projects.manager.awaitsUser(w) }),
      publishGit: (w) =>
        this.broadcast({ type: "workspace_git_update", workspaceId: w.id, git: w.git, pr: w.pr }),
    });
    this.cwdTracker = new WorkspaceCwdTracker({
      workspace: (id) => this.workspaces.get(id),
      projectRoot: (w) => this.projects.manager.projectRootFor(w),
      resolveDir: async (w, dir) => {
        const h = this.hosts.get(w.hostId);
        if (!h?.connected) return null;
        return h.request<{ cwd: string; root?: string }>("resolve", { cwd: dir }).catch(() => null);
      },
      listTrees: async (w, root) => {
        const h = this.hosts.get(w.hostId);
        if (!h?.connected) return [];
        return h.request<string[]>("trees", { cwd: root }).catch(() => []);
      },
      gitStatus: async (w, cwd) => {
        const h = this.hosts.get(w.hostId);
        if (!h?.connected) return null;
        return h.request<GitInfo | null>("git", { cwd }).catch(() => null);
      },
      applyCwd: (w, cwd) => {
        if (!w.setCwd(cwd)) return;
        this.store.save(w);
        this.broadcast({
          type: "workspace_updated",
          workspace: { ...w.getInfo(false), awaitsUser: this.projects.manager.awaitsUser(w) },
        });
        this.scanWorkspace(w, true);
      },
    });
    this.libraries = new Libraries(
      hostedCache(store.state),
      (body) => this.broadcast(body),
      (key) => this.workspaces.has(key) || !!this.projects.get(key),
      (images) => {
        if (!this.uploads) throw Error("Uploads unavailable");
        return this.uploads.forDevice(images);
      },
      () => new Map([...this.hosts].map(([id, host]) => [id, remoteLibraryTarget(host)])),
      () => this.projects.manager.permissions,
    );
    for (const host of this.hosts.values()) {
      host.attachSurfaces(this.surfaces.router, store.recordNodeMessage);
      this.searches.attach(host);
      this.libraries.attach(host);
      this.plugins.attach(host);
      this.plugins.resume(host, () => this.projects.manager.pluginProjects());
    }
  }

  private send(socket: WorkerSocket, body: unknown) {
    if (!this.clients.has(socket) || !this.authorized(socket)) return;
    if (socket.readyState !== 1) return this.disconnect(socket);
    const payload = typeof body === "string" ? body : JSON.stringify(body);
    try {
      socket.send(payload);
    } catch {
      this.disconnect(socket);
      try {
        socket.close(1011, "Delivery failed");
      } catch {
        // The peer may have finished closing between readyState and send.
      }
    }
  }
  private broadcast<
    T extends { type: string; workspaceId?: string; message?: Message; messageId?: string },
  >(body: T) {
    this.clients.changed(body);
    const w = body.workspaceId && this.workspaces.get(body.workspaceId);
    if (
      w &&
      body.type !== "workspace_git_update" &&
      (body.type !== "stream_event" || Date.now() >= (this.checkpoint.get(w.id) ?? 0))
    ) {
      const added = body.type === "new_message" ? body.message : undefined;
      this.store.save(w, () => {
        if (added) {
          if (added.images?.length) this.uploads?.bind(w.id, added.id, added.images);
          this.receipts.record(added);
        }
        if (body.type === "message_removed" && body.messageId)
          this.uploads?.cancel(w.id, body.messageId);
      });
      if (added) this.receipts.confirm(added);
      this.checkpoint.set(w.id, Date.now() + 2000);
    }
    if (!this.clients.size) return;
    const payload = JSON.stringify(body);
    for (const socket of this.clients) this.send(socket, payload);
  }
  private scan(host: RemoteHost) {
    if (this.clients.size) this.core.scan(host);
  }
  private scanWorkspace(w: Workspace, refreshPr: boolean) {
    if (!this.clients.size || w.task || w.isArchived || !w.cwd) return;
    const host = this.hosts.get(w.hostId);
    if (host?.connected) this.core.scanWorkspace(host, w, refreshPr);
  }
  private info() {
    return [...this.hosts.values()].map((h) => h.getInfo());
  }
  changed(host: RemoteHost) {
    this.plugins.resume(host, () => this.projects.manager.pluginProjects());
    this.searches.changed(host);
    this.libraries.changed(host);
    this.core.connectionChanged(host);
    this.scan(host);
    this.broadcast({ type: "hosts_update", hosts: this.info() });
  }
  addHost(host: RemoteHost) {
    this.hosts.set(host.id, host);
    host.attachSurfaces(this.surfaces.router, this.store.recordNodeMessage);
    this.searches.attach(host);
    this.libraries.attach(host);
    this.plugins.attach(host);
    this.plugins.resume(host, () => this.projects.manager.pluginProjects());
    this.libraries.changed(host);
    this.broadcast({ type: "hosts_update", hosts: this.info() });
  }
  removeHost(id: string) {
    const host = this.hosts.get(id);
    if (!host) return;
    this.hosts.delete(id);
    host.onTaskSearch = undefined;
    host.onPluginEvent = undefined;
    host.channel.close(false);
    this.searches.changed(host);
    this.libraries.detach(host);
    this.core.connectionChanged(host);
    this.resourceChanged();
    this.broadcast({ type: "hosts_update", hosts: this.info() });
  }
  disconnect(socket: WorkerSocket) {
    this.clients.disconnect(socket);
  }
  async receive(socket: WorkerSocket, data: string | ArrayBuffer) {
    if (!this.clients.has(socket) || !this.authorized(socket)) return;
    if (typeof data !== "string") return socket.close(1003, "Text only");
    try {
      await this.handle(socket, data);
    } catch (e) {
      this.send(socket, {
        type: "error",
        message: e instanceof Error && !(e instanceof z.ZodError) ? e.message : "Invalid request",
      });
    }
  }
  connect(socket: WorkerSocket, resumed = false) {
    const { capabilities } = this.clients.connect(socket, {
      owner: true,
      allowed: () => this.authorized(socket),
      canConfirm: () => this.canConfirm(socket),
      delegationAllowed: this.delegationAccess?.(socket),
      bindPeer: this.bindSurface?.(socket),
      reply: (body) => this.send(socket, body),
      writeSurface: (message) => {
        socket.send(JSON.stringify(message));
      },
      closeSurface: () => socket.close(1011, "Surface delivery failed"),
    });
    if (resumed) return;
    for (const host of this.hosts.values()) this.scan(host);
    this.send(
      socket,
      this.core.init(
        this.info(),
        {
          capabilities: { sendAck: true, ...capabilities },
          commands: mergeLocalCommands([]),
          hosts: {},
        },
        this.libraries,
      ),
    );
  }
  resource(id: string, project: boolean) {
    const source = this.libraries.resource(id, project);
    if (source) return source;
    if (project) {
      const p = this.projects.get(id);
      if (p) return { cwd: p.root, hostId: p.hostId, projectId: id };
      return;
    }
    const w = this.workspaces.get(id);
    if (w)
      return {
        cwd: w.cwd,
        base: w.git ? (w.pr?.base ?? null) : w.pr?.base,
        hostId: w.hostId,
        projectId: w.projectLink?.projectId,
        archivedAt: w.archivedAt,
      };
  }
  note(id: string, ref: string) {
    if (this.libraries.resource(id, true)) return this.libraries.note(id, ref);
    return this.projects.note(id, ref);
  }
  private target(id?: string) {
    const host = id
      ? this.hosts.get(id)
      : this.hosts.size === 1
        ? [...this.hosts.values()][0]
        : undefined;
    if (!host?.connected) throw Error("Select an online device");
    return host;
  }
  private async handle(socket: WorkerSocket, data: string) {
    const raw: unknown = JSON.parse(data);
    const routed = this.clients.route(socket, raw);
    if (routed === true) return;
    if (routed) return routed;
    if (raw && typeof raw === "object" && "type" in raw && raw.type === "send_message") {
      const envelope = z.object({ workspaceId: string.min(1), clientId: z.uuid() }).safeParse(raw);
      if (!envelope.success) return this.submit(socket, message.parse(raw));
      const ack = { type: "send_ack", ...envelope.data };
      try {
        await this.submit(socket, message.parse(raw));
        this.send(socket, { ...ack, ok: true });
      } catch (e) {
        const error =
          e instanceof Error && !(e instanceof z.ZodError) ? e.message : "Invalid message";
        this.send(socket, { ...ack, ok: false, error });
      }
      return;
    }
    const m = message.parse(raw);
    const handled = this.projects.handle(raw, () => this.clients.has(socket));
    if (handled !== false) {
      await handled;
      if (
        m.type === "create_workspace" ||
        m.type === "create_project" ||
        m.type === "bind_project_folder" ||
        (m.type === "promote_task" && !!m.path?.trim())
      )
        for (const host of this.hosts.values()) this.scan(host);
      return;
    }
    if (m.type === "ping") return this.send(socket, { type: "pong" });
    if (m.type === "list_dirs") {
      const host = this.target(m.hostId);
      const prefix = m.prefix ?? "";
      const dirs = await host.request("dirs", { cwd: prefix });
      return this.send(socket, { type: "dirs", hostId: host.id, prefix, dirs });
    }
    if (m.type === "set_default_account") {
      await this.target(m.hostId).request("account", { account: m.account ?? null });
      return;
    }
    if (m.type === "refresh_models") {
      let resolvedHostId = m.hostId;
      try {
        const host = this.target(m.hostId);
        resolvedHostId = host.id;
        await host.request("refresh_models", {});
        this.send(socket, { type: "models_refreshed", hostId: host.id, ok: true });
      } catch (e) {
        this.send(socket, {
          type: "models_refreshed",
          hostId: resolvedHostId,
          ok: false,
          error: e instanceof Error ? e.message : "Failed to refresh models",
        });
        throw e;
      }
      return;
    }
    if (m.type === "search") {
      const query = m.query ?? "";
      const results = await Promise.all([
        this.history.sidebar(query),
        this.libraries.search(query),
      ]);
      return this.send(socket, {
        type: "search_results",
        query,
        hits: results
          .flat()
          .sort((a, b) => b.timestamp - a.timestamp)
          .slice(0, 50),
      });
    }
    const w = this.workspaces.get(m.workspaceId ?? "");
    if (!w) throw Error(m.workspaceId ? "Unknown workspace" : "Unsupported center action");
    const workspaceId = w.id;
    switch (m.type) {
      case "load_messages": {
        return this.send(socket, {
          type: "workspace_messages",
          workspaceId,
          ...this.store.page(workspaceId, m.before, m.limit),
          ...(m.before == null && m.includeAgents && { agents: w.getInfo(false).agents }),
          before: m.before ?? null,
        });
      }
      case "load_message_details": {
        const msg = m.messageId && this.store.message(workspaceId, m.messageId);
        if (!msg) return;
        return this.send(socket, {
          type: "message_details",
          workspaceId,
          messageId: msg.id,
          events: (msg.events ?? []).map((e) =>
            e.subagent?.events?.length
              ? {
                  ...e,
                  subagent: {
                    ...e.subagent,
                    eventCount: e.subagent.events.length,
                    events: undefined,
                  },
                }
              : e,
          ),
        });
      }
      case "load_subagent_events": {
        const msg = m.messageId ? this.store.message(workspaceId, m.messageId) : undefined;
        const sub = msg?.events?.find((e) => e.subagent?.taskId === m.taskId)?.subagent;
        return this.send(socket, {
          type: "subagent_events",
          workspaceId,
          messageId: m.messageId,
          taskId: m.taskId,
          events: sub?.events ?? [],
        });
      }
      case "cancel_queued":
        if (m.messageId && w.cancelQueued(m.messageId))
          this.broadcast({ type: "message_removed", workspaceId, messageId: m.messageId });
        return;
      case "clear_context":
        this.projects.member(w, string.parse(m.agentId));
        w.clearContext(string.parse(m.agentId));
        this.store.save(w);
        return;
      case "cancel_wakeup": {
        const refused = w.cancelWake(string.parse(m.agentId));
        if (refused) throw Error(refused);
        return;
      }
      case "forward_message":
        this.projects.member(w, string.parse(m.targetAgentId));
        this.projects.restore(w);
        return w.forwardMessage(string.parse(m.messageId), string.parse(m.targetAgentId));
      case "abort":
        if (m.agentId) w.abortAgent(m.agentId);
        else w.abortAll();
        return;
      case "interrupt":
        return m.agentId ? w.interruptAgent(m.agentId) : w.interruptAll();
      case "cancel_subagent":
        return w.cancelSubagent(string.parse(m.agentId), string.parse(m.taskId));
      case "remove_agent": {
        const agentId = string.parse(m.agentId);
        const dropped = w.removeAgent(agentId);
        if (dropped) {
          for (const messageId of dropped)
            this.broadcast({ type: "message_removed", workspaceId, messageId });
          this.broadcast({ type: "agent_removed", workspaceId, agentId });
        }
        return;
      }
      case "mark_seen":
        w.unseen = 0;
        return this.broadcast({ type: "workspace_seen", workspaceId });
      case "list_worktrees": {
        const result = await this.cwdTracker.listWorktrees(w);
        return this.send(socket, { type: "workspace_worktrees", workspaceId, ...result });
      }
      case "refresh_workspace_git":
        this.scanWorkspace(w, true);
        return;
      default:
        throw Error("Unsupported workspace action");
    }
  }
  private async submit(socket: WorkerSocket, m: z.infer<typeof message>) {
    const w = this.workspaces.get(m.workspaceId ?? "");
    if (!w) throw Error("Unknown workspace");
    w.assertConversation();
    const content = z.string().parse(m.content);
    if (m.images?.length && !this.uploads) throw Error("Attachments unavailable");
    const images = this.uploads?.resolve(m.images);
    if (!content.trim() && !images?.length) throw Error("Empty message");
    if (
      !images?.length &&
      !m.quote &&
      (await this.plugins.slash(
        w,
        content,
        m.clientId,
        () => this.clients.has(socket) && this.authorized(socket),
      ))
    )
      return;
    const run = async (beforePublish?: (message: Message) => void) => {
      w.assertConversation();
      this.projects.restore(w);
      await w.sendMessage(content, m.target, images, m.quote, beforePublish, m.delivery);
    };
    if (!m.clientId) return run();
    return this.receipts.submit(
      w.id,
      m.clientId,
      {
        content,
        target: m.target,
        quote: m.quote,
        images: images?.map(({ name, sha256 }) => ({ name, sha256 })),
        ...(m.delivery === "queue" ? { delivery: m.delivery } : {}),
      },
      run,
    );
  }
  private callbacks: WorkspaceCallbacks = {
    onTurnTelemetry: (workspaceId, projectId, agentId, turn, pricing) => {
      const ledger = this.store.usage();
      if (ledger.record(workspaceId, projectId, agentId, turn, pricing))
        this.broadcast(ledger.update({ ...turn, workspaceId, projectId, agentId }));
    },
    lookupMessage: (workspaceId, messageId) => this.store.message(workspaceId, messageId),
    onNewMessage: (workspaceId, message) =>
      this.broadcast({ type: "new_message", workspaceId, message }),
    onStreamEvent: (workspaceId, msg, event) => {
      this.broadcast({ type: "stream_event", workspaceId, messageId: msg.id, event });
      const w = this.workspaces.get(workspaceId);
      if (w) this.cwdTracker.observe(w, event);
    },
    onMessageDone: (workspaceId, messageId, status, content, events, patch) => {
      this.broadcast({
        type: "message_done",
        workspaceId,
        messageId,
        status,
        content,
        events,
        ...patch,
      });
      const w = this.workspaces.get(workspaceId);
      if (w) this.scanWorkspace(w, false);
    },
    onAgentBusy: (workspaceId, agentId) =>
      this.broadcast({ type: "agent_busy", workspaceId, agentId }),
    onAgentIdle: (workspaceId, agentId) => {
      this.broadcast({ type: "agent_idle", workspaceId, agentId });
      const w = this.workspaces.get(workspaceId);
      if (w) {
        this.scanWorkspace(w, true);
        this.projects.manager.workerIdle(w);
      }
    },
    onAgentState: (workspaceId, agentId, state) => {
      this.broadcast({ type: "agent_state", workspaceId, agentId, state });
      const w = this.workspaces.get(workspaceId);
      if (w && state === "idle") this.projects.manager.workerIdle(w);
    },
    onAgentUpdated: (workspaceId, agent) =>
      this.broadcast({ type: "agent_updated", workspaceId, agent }),
    onAgentContext: (workspaceId, agentId, context, messageId) =>
      this.broadcast({ type: "agent_context", workspaceId, agentId, context, messageId }),
    onAgentActivity: (workspaceId, agentId, activity) =>
      this.broadcast({ type: "agent_activity", workspaceId, agentId, activity }),
    onMessageRemoved: (workspaceId, messageId) =>
      this.broadcast({ type: "message_removed", workspaceId, messageId }),
  };
}
