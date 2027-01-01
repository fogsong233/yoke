import type { FingerprintProgressListener } from "yoke-wire/protocol/usage";
import { LibraryUsage } from "../../core/usage/panel";
import type { usageLibraryRequest } from "yoke-wire/protocol/usage";
import { bindSearch } from "../../core/search/delegate";
import type { SearchFilter, SearchBinding } from "yoke-wire/protocol/task-search";
import type { TransferEndpoint } from "yoke-wire/protocol/transfer";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "fs";
import * as path from "path";
import { Workspace, WorkspaceCallbacks, type WorkspaceState } from "../../core/workspace/workspace";
import { historyOf, loadSettings, libraryIndex } from "../workspace/state";
import { loadConfig } from "../config/config";
import type { Host } from "yoke-wire/protocol/host";
import {
  pluginClientReply,
  type PluginClientReply,
  type PluginClientRequest,
} from "yoke-wire/protocol/plugin";

import { LocalWorkspaces } from "../workspace/local";
import type { LibraryDevices } from "./devices";
import type { LibraryDevice, librarySessionFrame } from "yoke-wire/protocol/library";
import { DeviceWorkspaces } from "../../core/workspace/devices";
import { bindSurfaceAgent } from "../../core/surface/delegate";
import type { DelegateSurface } from "yoke-wire/protocol/surface";
export const libraryWrites = new Set([
  "create_task",
  "promote_task",
  "bind_project_folder",
  "add_project_folder",
  "remove_project_folder",
  "create_workspace",
  "create_project",
  "rename_project",
  "delete_project",
  "delete_workspace",
  "add_agent",
  "remove_agent",
  "send_message",
  "abort",
  "interrupt",
  "cancel_wakeup",
  "mark_seen",
  "archive_workspace",
  "unarchive_workspace",
  "purge_archived",
  "archive_project",
  "set_reporting",
  "set_workspace_cwd",
  "refresh_workspace_git",
  "cancel_queued",
  "cancel_subagent",
  "clear_context",
  "forward_message",
]);
const reads = new Set([
  "load_messages",
  "load_message_details",
  "load_subagent_events",
  "list_worktrees",
  "search",
]);
const projectActions = new Set([
  "rename_project",
  "bind_project_folder",
  "add_project_folder",
  "remove_project_folder",
  "archive_project",
  "delete_project",
]);

export type LibraryFiles = (
  cwd: string,
  scope: AbortSignal,
  id?: string,
  principal?: string,
) => TransferEndpoint;

export class Library extends LocalWorkspaces {
  private closed = false;
  private readonly core = new DeviceWorkspaces({
    workspaces: this.workspaces,
    projects: this.projects,
    publishGit: (w) =>
      this.broadcastUI({ type: "workspace_git_update", workspaceId: w.id, git: w.git, pr: w.pr }),
  });
  private readonly usage = new LibraryUsage(
    this.usageAccess(),
    () => new Set(this.workspaces.keys()),
  );

  readUsage(
    request: ReturnType<typeof usageLibraryRequest.parse>,
    signal: AbortSignal,
    onProgress?: FingerprintProgressListener,
  ) {
    if (this.closed) throw Error("Library closed");
    return this.usage.request(request, signal, onProgress);
  }
  constructor(
    base: string,
    private readonly publish: (frame: Record<string, unknown>) => void,
    host: Host,
    files: LibraryFiles,
    private readonly devices: LibraryDevices,
    libraryId: string,
    pollGit = true,
    noteQuota?: WorkspaceCallbacks["onCodexQuota"],
  ) {
    if (host.type !== "local" || host.id !== "local") throw Error("Local host required");
    const ownsRemote = (state: WorkspaceState) =>
      state.recordOwner?.kind === "library" &&
      state.recordOwner.libraryId === libraryId &&
      devices.has(state.hostId);
    const index = libraryIndex(base, ownsRemote);
    const unlinkedTasks = new Set<string>();
    const linkedProjects = new Set<string>();
    for (const { id, state } of index.headers) {
      if (state?.projectLink) linkedProjects.add(state.projectLink.projectId);
      else if (state?.task && state.id === id && (state.hostId || "local") === "local")
        unlinkedTasks.add(id);
    }
    super(
      base,
      noteQuota,
      (p) =>
        (p.hostId || "local") === "local" &&
        !p.folders?.some((folder) => folder.hostId !== "local" && !devices.has(folder.hostId)) &&
        !!p.leadWorkspaceId &&
        (index.leads.get(p.id) === p.leadWorkspaceId ||
          (p.taskProject === true &&
            p.root === "" &&
            !p.archivedAt &&
            !linkedProjects.has(p.id) &&
            unlinkedTasks.has(p.leadWorkspaceId))),
      { kind: "library", libraryId },
    );
    this.localFiles = (cwd, id, principal) => {
      const endpoint = files(cwd, this.transferScope.signal, id, principal);
      const peer = endpoint.peer;
      if (peer) endpoint.peer = { ...peer, ice: (route) => devices.ice(route, peer.ice) };
      return endpoint;
    };
    this.hostRegistry.register(host);
    this.plugins.attach(host);
    this.projects.setToolPermissions({
      authorize: (subject, signal) => devices.authorize(subject, signal),
    });
    this.restoreState({ index, ownsRemote, missing: (id) => devices.host(id, this.uploadsDir) });
    this.plugins.resume(host, () => this.projects.pluginProjects());
    this.setGitPolling(pollGit);
    this.startMaintenance();
  }
  protected remote(id: string) {
    return this.devices.get(id);
  }
  protected override deviceAlias(id: string) {
    const alias = this.devices.published(id);
    return alias === "local" ? id : alias;
  }
  protected override resolveDevice(id: string) {
    return id === "local" ? id : this.devices.lookup(id);
  }
  connectDevices(
    devices: LibraryDevice[],
    call: (method: string, payload: unknown, timeoutMs?: number) => Promise<unknown>,
  ) {
    this.devices.update(devices, call, this.uploadsDir, (host) => this.hostRegistry.register(host));
    for (const host of this.hostRegistry.getAll()) {
      const remote = this.remote(host.id);
      if (remote) this.core.connectionChanged(remote);
    }
  }
  disconnectDevices() {
    this.devices.disconnect();
    for (const host of this.hostRegistry.getAll()) {
      const remote = this.remote(host.id);
      if (remote) this.core.connectionChanged(remote);
    }
  }
  session(frame: ReturnType<typeof librarySessionFrame.parse>) {
    return this.devices.receive(frame);
  }
  bindSurface(request: DelegateSurface, runId: string) {
    return bindSurfaceAgent(this.workspaces, this.projects, request, runId);
  }
  protected override unarchiveWorkspace(workspace: Workspace) {
    const archived = workspace.isArchived;
    if (!super.unarchiveWorkspace(workspace)) return false;
    if (archived) this.remote(workspace.hostId)?.restoreWorkspace(workspace.id);
    return true;
  }
  protected refreshPr(w: Workspace) {
    if (w.task) return;
    const host = this.remote(w.hostId);
    if (host) this.core.scanWorkspace(host, w, true);
    else this.git.requestPrRefresh(w.cwd);
  }
  protected broadcastUI(msg: unknown) {
    if (!this.closed) this.publish(msg as Record<string, unknown>);
  }
  setGitPolling(enabled: boolean): void {
    if (this.closed) return;
    if (enabled && !this.branchTimer) {
      void this.git.scan();
      this.branchTimer = setInterval(() => {
        void this.git.scan();
        for (const host of this.hostRegistry.getAll()) {
          const remote = this.remote(host.id);
          if (remote?.connected) this.core.scan(remote);
        }
      }, 3000);
    } else if (!enabled && this.branchTimer) {
      clearInterval(this.branchTimer);
      this.branchTimer = null;
      this.clearGitState();
      this.core.clearGit();
    }
  }

  bindSearch(
    binding: SearchBinding,
    invoke: (filter: SearchFilter) => Promise<string>,
    end: () => void,
  ) {
    if (this.closed) throw Error("Library closed");
    return bindSearch(this.projects, (id) => this.workspaces.get(id), binding, invoke, end);
  }
  snapshot() {
    if (this.closed) throw Error("Library closed");
    return {
      workspaces: [...this.workspaces.values()].map((w) => {
        const info = this.listInfo(w);
        if (w.hostId === "local") return info;
        return {
          ...info,
          executionHostId: this.devices.published(w.hostId),
          agents: info.agents.map((agent) => ({
            ...agent,
            executionCwd: w.task ? "" : w.agents.get(agent.id)?.session.getState().config.cwd,
          })),
        };
      }),
      projects: this.projects.list().map((project) => ({
        ...project,
        folders: project.folders?.map((folder) => ({
          ...folder,
          ...(folder.hostId !== "local" && {
            executionHostId: this.devices.published(folder.hostId),
          }),
        })),
      })),
      issues: this.projects.issueSets(),
    };
  }

  apply() {
    if (this.closed) return;
    this.config = loadConfig(this.baseDir);
    this.defaultAccount = loadSettings(this.baseDir).defaultAccount ?? null;
    if (this.defaultAccount && !Object.hasOwn(this.config.accounts, this.defaultAccount))
      this.defaultAccount = null;
    this.reapplyAccountEnv();
  }

  private async dispatch(msg: Record<string, unknown>) {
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
      return { type: "search_results", query, hits: await this.searchLocal(query) };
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
    await this.handleWorkspaceMessage(reply, msg, () => !this.closed);
    return response;
  }

  private async submitLibraryMessage(msg: Record<string, unknown>) {
    const w = this.workspaces.get(msg.workspaceId as string);
    if (!w) throw Error("Unknown workspace");
    w.assertConversation();
    const content = msg.content;
    const target = msg.target as string | undefined;
    const quote = msg.quote as Parameters<Workspace["sendMessage"]>[3];
    const rawDelivery = msg.delivery;
    if (rawDelivery !== undefined && rawDelivery !== "steer" && rawDelivery !== "queue")
      throw Error("Invalid delivery mode");
    const delivery = rawDelivery ?? "steer";
    const images = (msg.images as { name: string; url: string }[] | undefined)?.map(
      ({ name, url }) => {
        const file = path.join(this.uploadsDir, path.basename(url));
        const sha256 = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
        return { name, url, path: file, sha256 };
      },
    );
    if (typeof content !== "string" || (!content.trim() && !images?.length))
      throw Error("Empty message");
    const clientId = typeof msg.clientId === "string" ? msg.clientId : randomUUID();
    if (
      !quote &&
      !images?.length &&
      (await this.plugins.slash(w, content, clientId, () => !this.closed))
    )
      return;
    const db = historyOf(this.baseDir);
    const receipts = db.sendReceipts();
    await receipts.submit(
      w.id,
      clientId,
      {
        content,
        target,
        quote,
        images: images?.length ? images.map(({ name, sha256 }) => ({ name, sha256 })) : undefined,
        ...(delivery === "queue" ? { delivery } : {}),
      },
      async (publishing) => {
        w.assertConversation();
        if (!this.unarchiveWorkspace(w)) throw Error("Could not load workspace");
        await w.sendMessage(
          content,
          target,
          images,
          quote,
          (m) => {
            if (this.workspaces.get(w.id) !== w || !w.messagesLoaded)
              throw Error("Workspace no longer available");
            publishing(m);
            // Commit before pushMessage makes this visible or starts the CLI.
            db.save(w.id, [...w.messages, m], new Set(), m);
            receipts.confirm(m);
            this.history.changed();
            this.persistWorkspace(w.id);
          },
          delivery,
        );
      },
    );
  }

  async pluginRequest(
    request: PluginClientRequest,
    allowed: () => boolean,
    canConfirm: () => boolean,
  ) {
    if (this.closed || !this.workspaces.has(request.workspaceId)) throw Error("Unknown workspace");
    const result: { reply: PluginClientReply | null } = { reply: null };
    try {
      await this.plugins.receive(
        request,
        allowed,
        (body) => {
          result.reply = pluginClientReply.parse(body);
        },
        canConfirm,
      );
    } catch (error) {
      if (
        result.reply?.type !== "widget_action_error" &&
        result.reply?.type !== "plugin_fetch_error"
      )
        throw error;
    }
    return result.reply;
  }

  async request(
    body: Record<string, unknown>,
    executionHostId?: string,
  ): Promise<Record<string, unknown> | null> {
    if (this.closed) throw Error("Library closed");
    const type = body.type;
    if (typeof type !== "string" || (!libraryWrites.has(type) && !reads.has(type)))
      throw Error("Unsupported library action");
    if (body.hostId !== undefined && body.hostId !== "local") throw Error("Unknown host");
    if (executionHostId !== undefined) {
      if (
        !body.projectId ||
        ![
          "create_task",
          "create_workspace",
          "add_project_folder",
          "remove_project_folder",
        ].includes(type)
      )
        throw Error("Select a project in this library");
      const hostId =
        type === "remove_project_folder"
          ? this.devices.resolveFolderRemoval(executionHostId)
          : this.devices.resolve(executionHostId);
      body = { ...body, hostId };
    }
    const required = (...names: string[]) => {
      for (const key of names)
        if (typeof body[key] !== "string" || !body[key]) throw Error("Missing " + key);
    };
    if (type === "create_task") required("name", "hostId", "model");
    else if (type === "promote_task") {
      required("workspaceId", "name");
      if (body.path !== undefined && typeof body.path !== "string") throw Error("Invalid path");
    } else if (type === "create_project" || type === "create_workspace") {
      required("name", "path");
      if (
        type === "create_workspace" &&
        body.projectId !== undefined &&
        typeof body.projectId !== "string"
      )
        throw Error("Invalid projectId");
    } else if (projectActions.has(type)) {
      required("projectId");
      if (type === "rename_project") required("name");
      if (type === "bind_project_folder") required("path");
      if (type === "add_project_folder" || type === "remove_project_folder")
        required("hostId", "path");
    } else if (type === "purge_archived") {
      if (body.projectId !== null) required("projectId");
    } else if (type !== "search") {
      required("workspaceId");
      if (type === "set_workspace_cwd") required("path");
      if (type === "add_agent") required("name", "model", "avatar", "color");
      if (
        type === "remove_agent" ||
        type === "cancel_wakeup" ||
        type === "clear_context" ||
        type === "cancel_subagent"
      )
        required("agentId");
      if (type === "cancel_subagent" || type === "load_subagent_events") required("taskId");
      if (
        type === "load_message_details" ||
        type === "load_subagent_events" ||
        type === "forward_message" ||
        type === "cancel_queued"
      )
        required("messageId");
      if (type === "forward_message") required("targetAgentId");
    }
    return this.dispatch(body);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.disconnectDevices();
    this.core.clearGit();
    this.closeWorkspaces();
  }
}
