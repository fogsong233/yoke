import { History } from "./history";
import { FolderScanner } from "../service/src/repo/folder-scanner";
import { Projects } from "./projects";
import type { WebSocket as WorkerSocket } from "@cloudflare/workers-types";
import { z } from "zod";
import { AGENT_PRESETS, MODEL_OPTIONS, effortLevelsForModel } from "../service/src/config/presets";
import { mergeLocalCommands } from "../service/src/server/commands";
import type { RemoteHost } from "../service/src/session/remote";
import type { Store } from "./store";
import { Workspace, type WorkspaceCallbacks } from "../service/src/workspace/workspace";

const string = z.string().max(4096);
const message = z.object({
  type: z.string(),
  query: string.optional(),
  hostId: string.optional(),
  workspaceId: string.optional(),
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

function send(socket: WorkerSocket, body: object) {
  if (socket.readyState === 1) socket.send(JSON.stringify(body));
}

export class Panel {
  private clients = new Set<WorkerSocket>();
  private workspaces: Map<string, Workspace>;
  private checkpoint = new Map<string, number>();
  private scanners = new Map<string, FolderScanner<Workspace>>();
  private online = new Set<string>();
  private history: History;
  readonly projects: Projects;
  constructor(
    readonly hosts: Map<string, RemoteHost>,
    private store: Store,
    allowEphemeral = false,
  ) {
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
        store.delete(id);
        const w = this.workspaces.get(id);
        this.workspaces.delete(id);
        this.checkpoint.delete(id);
        w?.dispose();
        this.broadcast({ type: "workspace_deleted", workspaceId: id });
      },
      (msg) => this.broadcast(msg),
      this.history,
      allowEphemeral,
    );
    this.projects.initialize();
  }

  private broadcast<T extends { type: string; workspaceId?: string }>(body: T) {
    const w = body.workspaceId && this.workspaces.get(body.workspaceId);
    if (
      w &&
      body.type !== "workspace_git_update" &&
      (body.type !== "stream_event" || Date.now() >= (this.checkpoint.get(w.id) ?? 0))
    ) {
      this.store.save(w);
      this.checkpoint.set(w.id, Date.now() + 2000);
    }
    for (const socket of this.clients) send(socket, body);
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
    if (!this.clients.has(socket)) return;
    if (typeof data !== "string") return socket.close(1003, "Text only");
    try {
      await this.handle(socket, data);
    } catch (e) {
      send(socket, {
        type: "error",
        message: e instanceof Error && !(e instanceof z.ZodError) ? e.message : "Invalid request",
      });
    }
  }
  connect(socket: WorkerSocket, resumed = false) {
    this.clients.add(socket);
    if (resumed) return;
    for (const host of this.hosts.values()) this.scan(host);
    send(socket, {
      type: "init",
      workspaces: [...this.workspaces.values()].map((w) => ({
        ...w.getInfo(false),
        awaitsUser: this.projects.manager.awaitsUser(w),
      })),
      config: {
        presets: AGENT_PRESETS,
        models: MODEL_OPTIONS.map((m) => ({ ...m, effortLevels: effortLevelsForModel(m.id) })),
        commands: mergeLocalCommands([]),
        hosts: {},
      },
      hosts: this.info(),
      projects: this.projects.manager.list(),
      issues: this.projects.manager.issueSets(),
    });
  }
  resource(id: string, project: boolean) {
    if (project) {
      const p = this.projects.get(id);
      if (p) return { cwd: p.root, hostId: p.hostId, projectId: id };
      return;
    }
    const w = this.workspaces.get(id);
    if (w)
      return {
        cwd: w.cwd,
        base: w.pr?.base,
        hostId: w.hostId,
        projectId: w.projectLink?.projectId,
      };
  }
  note(id: string, ref: string) {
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
    const m = message.parse(raw);
    const handled = this.projects.handle(raw, () => this.clients.has(socket));
    if (handled !== false) {
      await handled;
      if (m.type === "create_workspace" || m.type === "create_project")
        for (const host of this.hosts.values()) this.scan(host);
      return;
    }
    if (m.type === "ping") return send(socket, { type: "pong" });
    if (m.type === "list_dirs") {
      const host = this.target(m.hostId);
      const prefix = m.prefix ?? "";
      const dirs = await host.request("dirs", { cwd: prefix });
      return send(socket, { type: "dirs", hostId: host.id, prefix, dirs });
    }
    if (m.type === "set_default_account") {
      await this.target(m.hostId).request("account", { account: m.account ?? null });
      return;
    }
    if (m.type === "search") {
      const query = m.query ?? "";
      return send(socket, {
        type: "search_results",
        query,
        hits: await this.history.sidebar(query),
      });
    }
    const w = this.workspaces.get(m.workspaceId ?? "");
    if (!w) throw Error("Unavailable on this preview center");
    const workspaceId = w.id;
    switch (m.type) {
      case "load_messages": {
        return send(socket, {
          type: "workspace_messages",
          workspaceId,
          ...this.store.page(workspaceId, m.before, m.limit),
          before: m.before ?? null,
        });
      }
      case "load_message_details": {
        const msg = m.messageId && this.store.message(workspaceId, m.messageId);
        if (!msg) return;
        return send(socket, {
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
        return send(socket, {
          type: "subagent_events",
          workspaceId,
          messageId: m.messageId,
          taskId: m.taskId,
          events: sub?.events ?? [],
        });
      }
      case "send_message":
        if (m.images?.length) throw Error("Attachments unavailable on this preview center");
        this.projects.restore(w);
        return w.sendMessage(z.string().parse(m.content), m.target, undefined, m.quote);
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
        throw Error("Unavailable on this preview center");
    }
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
