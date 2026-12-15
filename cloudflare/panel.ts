import { History } from "./history";
import { Libraries } from "../service/src/portable/hub";
import { hostedCache } from "./cache";
import { FolderScanner } from "../service/src/repo/folder-scanner";
import { Projects } from "./projects";
import { Receipts } from "./receipts";
import type { Uploads } from "./uploads";
import type { WebSocket as WorkerSocket } from "@cloudflare/workers-types";
import { z } from "zod";
import { AGENT_PRESETS, MODEL_OPTIONS, effortLevelsForModel } from "../service/src/config/presets";
import { mergeLocalCommands } from "../service/src/server/commands";
import type { RemoteHost } from "../service/src/session/remote";
import type { Store } from "./store";
import {
  Workspace,
  type Message,
  type WorkspaceCallbacks,
} from "../service/src/workspace/workspace";

const string = z.string().max(4096);
const message = z.object({
  type: z.string(),
  query: string.optional(),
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
  before: z.number().nullish(),
  limit: z.number().int().positive().optional(),
});

export class Panel {
  private clients = new Set<WorkerSocket>();
  private workspaces: Map<string, Workspace>;
  private checkpoint = new Map<string, number>();
  private scanners = new Map<string, FolderScanner<Workspace>>();
  private online = new Set<string>();
  private history: History;
  private receipts: Receipts;
  readonly projects: Projects;
  readonly libraries: Libraries;
  constructor(
    readonly hosts: Map<string, RemoteHost>,
    private store: Store,
    private uploads?: Uploads,
    private authorized: (socket: WorkerSocket) => boolean = () => true,
  ) {
    this.receipts = new Receipts(store.state);
    this.workspaces = store.restore(hosts, this.callbacks);
    this.history = new History(store, this.workspaces);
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
    );
    this.projects.initialize();
    this.libraries = new Libraries(
      hostedCache(store.state),
      (body) => this.broadcast(body),
      (key) => this.workspaces.has(key) || !!this.projects.get(key),
      (images) => {
        if (!this.uploads) throw Error("Uploads unavailable");
        return this.uploads.forDevice(images);
      },
    );
    for (const host of this.hosts.values()) this.libraries.attach(host);
  }

  private send(socket: WorkerSocket, body: object | string) {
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
    if (!this.clients.size || !host.connected) return;
    let scanner = this.scanners.get(host.id);
    if (!scanner) {
      scanner = new FolderScanner<Workspace>(
        () => [...this.workspaces.values()].filter((w) => !w.isArchived && w.hostId === host.id),
        (w) => {
          if (host.connected && this.workspaces.get(w.id) === w)
            this.broadcast({
              type: "workspace_git_update",
              workspaceId: w.id,
              git: w.git,
              pr: w.pr,
            });
        },
        (cwd) => host.request("git", { cwd }),
        (cwd, branch) => host.request("pr", { cwd, branch }),
      );
      this.scanners.set(host.id, scanner);
    }
    void scanner.scan().catch(() => {});
  }
  private info() {
    return [...this.hosts.values()].map((h) => h.getInfo());
  }
  changed(host: RemoteHost) {
    this.libraries.changed(host);
    if (!host.connected) this.online.delete(host.id);
    else if (!this.online.has(host.id)) {
      this.online.add(host.id);
      for (const w of this.workspaces.values()) {
        if (w.hostId !== host.id) continue;
        for (const [id, entry] of w.agents) {
          if (
            !entry.session.wakeDue &&
            !w.messages.some((m) => m.queuedFor === id && m.status === "queued")
          )
            continue;
          w.resumeAfter(id, host.hasStarted(id) ? 0 : this.projects.manager.takeStartSlot(250));
        }
      }
    }
    this.scan(host);
    this.broadcast({ type: "hosts_update", hosts: this.info() });
  }
  disconnect(socket: WorkerSocket) {
    this.clients.delete(socket);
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
    this.clients.add(socket);
    if (resumed) return;
    for (const host of this.hosts.values()) this.scan(host);
    const devices = this.libraries.view();
    this.send(socket, {
      type: "init",
      workspaces: [
        ...[...this.workspaces.values()].map((w) => ({
          ...w.getInfo(false),
          awaitsUser: this.projects.manager.awaitsUser(w),
        })),
        ...devices.workspaces,
      ],
      config: {
        capabilities: { sendAck: true },
        presets: AGENT_PRESETS,
        models: MODEL_OPTIONS.map((m) => ({ ...m, effortLevels: effortLevelsForModel(m.id) })),
        commands: mergeLocalCommands([]),
        hosts: {},
      },
      hosts: this.info(),
      projects: [...this.projects.manager.list(), ...devices.projects],
      issues: { ...this.projects.manager.issueSets(), ...devices.issues },
    });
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
    const routed = this.libraries.route(raw, (body) => this.send(socket, body));
    if (routed) return routed;
    if (raw && typeof raw === "object" && "type" in raw && raw.type === "send_message") {
      const envelope = z.object({ workspaceId: string.min(1), clientId: z.uuid() }).safeParse(raw);
      if (!envelope.success) return this.submit(message.parse(raw));
      const ack = { type: "send_ack", ...envelope.data };
      try {
        await this.submit(message.parse(raw));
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
      if (m.type === "create_workspace" || m.type === "create_project")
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
      default:
        throw Error("Unsupported workspace action");
    }
  }
  private submit(m: z.infer<typeof message>) {
    const w = this.workspaces.get(m.workspaceId ?? "");
    if (!w) throw Error("Unknown workspace");
    const content = z.string().parse(m.content);
    if (m.images?.length && !this.uploads) throw Error("Attachments unavailable");
    const images = this.uploads?.resolve(m.images);
    if (!content.trim() && !images?.length) throw Error("Empty message");
    const run = async (beforePublish?: (message: Message) => void) => {
      this.projects.restore(w);
      await w.sendMessage(content, m.target, images, m.quote, beforePublish);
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
      },
      run,
    );
  }
  private callbacks: WorkspaceCallbacks = {
    lookupMessage: (workspaceId, messageId) => this.store.message(workspaceId, messageId),
    onNewMessage: (workspaceId, message) =>
      this.broadcast({ type: "new_message", workspaceId, message }),
    onStreamEvent: (workspaceId, msg, event) =>
      this.broadcast({ type: "stream_event", workspaceId, messageId: msg.id, event }),
    onMessageDone: (workspaceId, messageId, status, content, events, patch) =>
      this.broadcast({
        type: "message_done",
        workspaceId,
        messageId,
        status,
        content,
        events,
        ...patch,
      }),
    onAgentBusy: (workspaceId, agentId) =>
      this.broadcast({ type: "agent_busy", workspaceId, agentId }),
    onAgentIdle: (workspaceId, agentId) => {
      this.broadcast({ type: "agent_idle", workspaceId, agentId });
      const w = this.workspaces.get(workspaceId);
      if (w) this.projects.manager.workerIdle(w);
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
