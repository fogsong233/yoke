import type { FingerprintProgressListener } from "yoke-wire/protocol/usage";
import type {
  FingerprintSyncOutcome,
  FingerprintTarget,
  ProbeOutcome,
  ProbeTarget,
} from "yoke-wire/protocol/usage";
import { probeRemoteSession, syncRemoteFingerprint, UsagePanel } from "../../core/usage/panel";
import type { Libraries } from "../../core/libraries";
import { ProjectPlugins } from "../../core/project/plugins";
import { initializeTask } from "../../core/workspace/tasks";
import { type TaskModel } from "yoke-wire/protocol/task";
import type { WorkspaceView } from "yoke-wire/protocol/plugin";
import { providerNameForModel, sessionEnvironment } from "yoke-wire/environment";
import type { RemoteDevice } from "yoke-wire/protocol/device";
import * as fs from "fs";
import * as path from "path";
import { setImmediate } from "node:timers/promises";
import {
  Workspace,
  WorkspaceCallbacks,
  normalizeEvents,
  type Message,
  type MessageDelivery,
  type ProjectLink,
  type WorkspaceInfo,
  type WorkspaceState,
} from "../../core/workspace/workspace";
import {
  saveWorkspace,
  deleteWorkspaceState,
  saveIndex,
  checkProjectMembership,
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
} from "./state";
import { loadConfig, AppConfig, pickFailoverAccount } from "../config/config";
import { effectiveAccount } from "yoke-wire/config";
import {
  MODEL_OPTIONS,
  backendForModel,
  effortLevelsForModel,
  type ModelOption,
} from "yoke-wire/presets";
import type { CommandInfo, SessionConfig, StreamEvent } from "yoke-wire/protocol/session";
import type { GitInfo } from "yoke-wire/protocol/git";
import { Host, HostRegistry } from "yoke-wire/protocol/host";
import { resolveWorkspacePath } from "../repo/dirs";
import { readFileView } from "../repo/files";
import { gitStatus, gitWorktrees, repositoryRoot } from "../repo/git";
import { GitScanner } from "../repo/scanner";
import { WorkspaceCwdTracker } from "../../core/workspace/cwd-tracker";
import { HistoryService, sidebarHits } from "./history-service";
import type { HistoryDb } from "./history-db";
import { summarizeMessages } from "../../core/workspace/summary";
import { localProjects } from "../project/local";
import type { TransferEndpoint } from "yoke-wire/protocol/transfer";
import { remoteEndpoint } from "../../core/transfer/copy";
import type { ProjectManager, ProjectHost, TaskFolderTarget } from "../../core/project/manager";
import { mergeLocalCommands } from "../../core/workspace/commands";
import type { LibraryRecordOwner } from "yoke-wire/protocol/library";

function stripEventsInnerEvents(events: StreamEvent[]): StreamEvent[] {
  return events.map((e) => {
    if (!e.subagent?.events?.length) return e;
    return {
      ...e,
      subagent: { ...e.subagent, eventCount: e.subagent.events.length, events: undefined },
    };
  });
}

const DORMANT_HISTORY_MS = 30 * 60_000;

type SaveAction = "archive" | "unload";
export type Reply = (reply: unknown) => void;
export abstract class LocalWorkspaces {
  protected readonly transferScope = new AbortController();
  protected localFiles?: (cwd: string, id?: string, principal?: string) => TransferEndpoint;
  private readonly excludedIds: string[] = [];
  protected workspaces = new Map<string, Workspace>();
  private dormantHistories = new Set<string>();
  private historyAccess = new Map<string, number>();
  protected config: AppConfig;
  protected baseDir: string;
  protected branchTimer: ReturnType<typeof setInterval> | null = null;
  protected commands: CommandInfo[] = mergeLocalCommands([]);
  private persistTimers = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; delay: number; action?: SaveAction }
  >();
  private sendOrder = new Map<string, Promise<void>>();
  protected uploadsDir: string;
  protected hostRegistry: HostRegistry;
  protected defaultAccount: string | null = null;
  private retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private startupUnreadable = new Set<string>();
  private lastAccountSwitchAt = new Map<string, number>();
  private archiveTimer: ReturnType<typeof setInterval> | null = null;
  protected git: GitScanner<Workspace>;
  protected cwdTracker: WorkspaceCwdTracker;
  protected projects: ProjectManager;
  protected readonly plugins: ProjectPlugins;
  protected history: HistoryService;
  protected constructor(
    baseDir: string,
    private readonly noteQuota?: WorkspaceCallbacks["onCodexQuota"],
    include?: Parameters<typeof localProjects>[2],
    private readonly recordOwner?: LibraryRecordOwner,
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
    this.hostRegistry = new HostRegistry();
    this.git = new GitScanner(
      () =>
        [...this.workspaces.values()].filter(
          (w) => !w.task && !w.isArchived && !this.remote(w.hostId),
        ),
      (w) =>
        this.broadcastUI({ type: "workspace_git_update", workspaceId: w.id, git: w.git, pr: w.pr }),
    );
    this.plugins = new ProjectPlugins(() => historyOf(this.baseDir).plugins(), {
      host: (id) => this.hostRegistry.get(id),
      project: (id) => this.projects.get(id),
      workspace: (id) => this.workspaces.get(id),
      load: (w) => this.ensureLoaded(w),
      save: (w) => this.persistWorkspaceNow(w.id),
      changed: (w) => this.broadcastUI({ type: "workspace_updated", workspace: this.listInfo(w) }),
      rolesChanged: (id) => this.projects.refreshPluginRoles(id),
      emit: (body) => this.broadcastUI(body),
    });
    this.projects = localProjects(baseDir, this.projectHost(), include);
    this.cwdTracker = new WorkspaceCwdTracker({
      workspace: (id) => this.workspaces.get(id),
      projectRoot: (w) => this.projects.projectRootFor(w),
      resolveDir: async (w, dir) => {
        const remote = this.remote(w.hostId);
        if (remote) {
          if (!remote.connected) return null;
          return remote
            .request<{ cwd: string; root?: string }>("resolve", { cwd: dir })
            .catch(() => null);
        }
        const resolved = resolveWorkspacePath(dir);
        return resolved ? { cwd: resolved, root: repositoryRoot(resolved) } : null;
      },
      listTrees: async (w, root) => {
        const remote = this.remote(w.hostId);
        if (remote) {
          if (!remote.connected) return [];
          return remote.request<string[]>("trees", { cwd: root }).catch(() => []);
        }
        return gitWorktrees(root).catch(() => []);
      },
      gitStatus: async (w, cwd) => {
        const remote = this.remote(w.hostId);
        if (remote) {
          if (!remote.connected) return null;
          return remote.request<GitInfo | null>("git", { cwd }).catch(() => null);
        }
        return gitStatus(cwd).catch(() => null);
      },
      applyCwd: (w, cwd) => {
        if (!w.setCwd(cwd)) return;
        this.persistWorkspaceNow(w.id);
        this.broadcastUI({ type: "workspace_updated", workspace: this.listInfo(w) });
        this.scanWorkspaceGit(w, true);
      },
    });
  }
  hasLocalAgents(backend: "agy" | "qoder"): boolean {
    for (const ws of this.workspaces.values()) {
      if (ws.isArchived || this.remote(ws.hostId)) continue;
      const hostModels = this.modelsForHost(ws.hostId);
      for (const a of ws.agents.values())
        if (backendForModel(a.info.model, hostModels) === backend) return true;
    }
    return false;
  }

  protected refreshQuotaIfStale?(): void;
  protected abstract broadcastUI(msg: unknown): void;
  protected abstract remote(id: string): RemoteDevice | undefined;
  protected abstract refreshPr(w: Workspace): void;
  protected scanWorkspaceGit(w: Workspace, refreshPr = false): void {
    if (w.task || w.isArchived || !w.cwd) return;
    if (refreshPr) this.refreshPr(w);
    if (!this.remote(w.hostId)) void this.git.scanTarget(w).catch(() => {});
  }
  protected startMaintenance() {
    this.sweepArchives();
    this.archiveTimer = setInterval(() => {
      this.sweepArchives();
      void this.releaseIdleHistories();
    }, 3600_000);
  }
  protected target(id?: string) {
    const h = id ? this.hostRegistry.get(id) : this.hostRegistry.getDefault();
    if (!h?.connected) throw Error("Device unavailable: " + (id ?? "default"));
    return h;
  }
  protected async route(ws: Reply, job: () => Promise<unknown>) {
    try {
      await job();
    } catch (e) {
      ws({
        type: "error",
        message: e instanceof Error ? e.message : "Device unavailable",
      });
    }
  }
  protected clearGitState(): void {
    this.git.clear();

    for (const w of this.workspaces.values()) {
      w.git = null;
      w.pr = null;
    }
  }

  // settings.json holds several independent values; patch rather than
  // overwrite so one writer does not wipe the others.
  protected updateSettings(patch: Partial<RuntimeSettings>): void {
    saveSettings(this.baseDir, { ...loadSettings(this.baseDir), ...patch });
  }

  protected handleWorkspaceMessage(
    ws: Reply,
    msg: Record<string, unknown>,
    live: () => boolean,
  ): void | Promise<void> {
    switch (msg.type) {
      case "load_messages": {
        const workspace = this.workspaces.get(msg.workspaceId as string);
        if (!workspace) return;
        const before = (msg.before as number) ?? Infinity;
        const limit = Math.min((msg.limit as number) ?? 50, 200);
        const page = this.messagePage(workspace, before, limit);
        if (!page) return;
        ws({
          type: "workspace_messages",
          workspaceId: workspace.id,
          messages: summarizeMessages(page.messages),
          ...(before === Infinity &&
            msg.includeAgents === true && { agents: workspace.getInfo(false).agents }),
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
        ws({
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
          ws({
            type: "subagent_events",
            workspaceId: msg.workspaceId,
            messageId: msg.messageId,
            taskId: msg.taskId,
            events: ev?.subagent?.events ?? [],
          });
        }
        return;
      }

      case "create_task":
        this.projectAction(ws, () => this.projects.createTask(msg));
        return;
      case "promote_task":
        if (typeof msg.path === "string" && msg.path.trim()) {
          return this.route(ws, () =>
            this.bindTaskFolder(
              { workspaceId: msg.workspaceId as string, name: msg.name as string },
              msg.path as string,
              live,
            ),
          );
        }
        this.projectAction(ws, () =>
          this.projects.promoteTask(msg.workspaceId as string, msg.name as string),
        );
        return;
      case "bind_project_folder":
        return this.route(ws, () =>
          this.bindTaskFolder({ projectId: msg.projectId as string }, msg.path as string, live),
        );
      case "add_project_folder":
      case "remove_project_folder":
        return this.route(ws, () =>
          this.projects.editFolder(
            msg.projectId as string,
            msg.hostId as string,
            msg.path as string,
            msg.type === "add_project_folder",
            live,
          ),
        );
      case "set_workspace_cwd":
        return this.route(ws, () =>
          this.projects.setWorkingDir(msg.workspaceId as string, msg.path as string, false),
        );
      case "list_worktrees":
        return this.route(ws, async () => {
          const workspace = this.workspaces.get(msg.workspaceId as string);
          if (!workspace) throw Error("Unknown workspace");
          const result = await this.cwdTracker.listWorktrees(workspace);
          ws({ type: "workspace_worktrees", workspaceId: workspace.id, ...result });
        });
      case "refresh_workspace_git": {
        const workspace = this.workspaces.get(msg.workspaceId as string);
        if (workspace) this.scanWorkspaceGit(workspace, true);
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
            msg.projectId as string | undefined,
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
        if (this.workspaces.get(String(msg.workspaceId))?.view?.mode === "standalone") {
          ws({ type: "error", message: "This view-only workspace has no conversation agent" });
          return;
        }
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
        const rawDelivery = msg.delivery;
        if (rawDelivery !== undefined && rawDelivery !== "steer" && rawDelivery !== "queue") {
          ws({ type: "error", message: "Invalid delivery mode" });
          return;
        }
        const delivery: MessageDelivery = rawDelivery ?? "steer";
        const send = () =>
          this.sendMessage(
            msg.workspaceId as string,
            msg.content as string,
            msg.target as string | undefined,
            images,
            quote,
            delivery,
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
            ws({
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
        if (refused) ws({ type: "error", message: refused });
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
        if (!(
          this.config.server.debug ??
          this.config.node.debug ??
          (process.env.YOKE_DEBUG ?? process.env.AGENT_TEAM_DEBUG) === "1"
        ))
          return;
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
          ws({ type: "error", message: "Workspace not found" });
          return;
        }
        try {
          workspace.cancelSubagent(msg.agentId as string, msg.taskId as string);
        } catch (e) {
          ws({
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

      default:
        ws({ type: "error", message: `Unknown message type: ${String(msg.type)}` });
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
    ws: Reply,
    name: string,
    pathInput: string,
    hostId?: string,
    projectName?: string,
    projectId?: string,
  ): Promise<void> {
    hostId = this.target(hostId).id;
    const targetProject = projectId ? this.projects.targetForWorkspace(projectId) : undefined;
    const remote = this.remote(hostId);
    const resolved = remote
      ? await remote.request<{ cwd: string; root: string }>("resolve", { cwd: pathInput })
      : undefined;
    const cwd = resolved ? resolved.cwd : resolveWorkspacePath(pathInput ?? "");
    if (!cwd) {
      ws({ type: "error", message: `Not a directory: ${pathInput}` });
      return;
    }
    // When opened from a specific project, always attach directly to that
    // project instead of creating a separate project for a subfolder or host.
    this.projectAction(ws, () => {
      const project = targetProject
        ? this.projects.targetForWorkspace(targetProject.id)
        : this.projects.ensureFor(cwd, projectName, hostId, resolved?.root);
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
    taskModel?: TaskModel,
    view?: WorkspaceView,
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
    const cached = taskModel || this.remote(resolvedHostId) ? undefined : this.git.cached(cwd);
    if (cached) {
      workspace.git = cached.git;
      workspace.pr = cached.pr;
    }
    workspace.projectLink = projectLink;
    workspace.view = view;
    this.workspaces.set(id, workspace);
    try {
      if (taskModel) {
        initializeTask(
          workspace,
          taskModel,
          this.remote(resolvedHostId) ? undefined : this.sessionEnv(taskModel.model),
          this.modelsForHost(resolvedHostId),
        );
        this.projects.installTools(workspace);
      }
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
    this.historyAccess.delete(workspaceId);
    this.plugins.forgetWorkspace(workspaceId);
    deleteWorkspaceState(this.baseDir, workspaceId);
    this.history.changed();
    this.persistIndex();
    this.broadcastUI({ type: "workspace_deleted", workspaceId });
  }

  private addAgent(
    ws: Reply,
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
      ws({ type: "error", message: "Workspace not found" });
      return;
    }

    try {
      if (
        account &&
        !(
          this.remote(workspace.hostId)?.settings.accounts ?? Object.keys(this.config.accounts)
        ).includes(account)
      ) {
        ws({ type: "error", message: `Unknown account: ${account}` });
        return;
      }
      const hostModels = this.modelsForHost(workspace.hostId);
      if (effort && !effortLevelsForModel(model, hostModels).includes(effort)) {
        ws({ type: "error", message: `${model} has no effort ${effort}` });
        return;
      }
      this.addAgentTo(workspace, name, model, avatar, color, permissionMode, account, effort);
    } catch (e) {
      ws({
        type: "error",
        message: `${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  protected modelsForHost(hostId?: string): readonly ModelOption[] {
    const host = hostId ? this.hostRegistry.get(hostId) : this.hostRegistry.getDefault();
    return host?.getInfo().models ?? MODEL_OPTIONS;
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
    const hostModels = this.modelsForHost(workspace.hostId);
    const preset = hostModels.find((m) => m.id === model);
    const backend = backendForModel(model, hostModels);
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
    if (backend === "qoder") this.refreshQuotaIfStale?.();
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
  private sessionEnv(model: string, account?: string, backend?: SessionConfig["backend"]) {
    return sessionEnvironment(this.config, this.defaultAccount, model, account, backend);
  }
  // Re-resolve credentials for every live session (after a config reload or a
  // default-account switch). Idle Claude sessions restart their query on the
  // next message, resuming the same session id under the new account.
  protected reapplyAccountEnv(): void {
    for (const ws of this.workspaces.values()) {
      for (const entry of ws.agents.values()) {
        entry.session.setProviderEnv?.(this.sessionEnv(entry.info.model, entry.info.account));
      }
    }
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
          const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = Buffer.from(await response.arrayBuffer());
          await fs.promises.mkdir(path.dirname(img.path), { recursive: true });
          await fs.promises.writeFile(img.path, data);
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
    delivery: MessageDelivery = "steer",
  ): Promise<void> {
    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) {
      this.broadcastUI({ type: "error", message: "Workspace not found" });
      return;
    }
    try {
      workspace.assertConversation();
      if (!this.unarchiveWorkspace(workspace)) return;
      await workspace.sendMessage(content, target, images, quote, undefined, delivery);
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

  protected persistWorkspace(workspaceId: string, delay = 500, action?: SaveAction): void {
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
        this.historyAccess.delete(ws.id);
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
      const state = ws.getState();
      if (this.recordOwner) state.recordOwner = this.recordOwner;
      if (saveWorkspace(this.baseDir, state, all ? "all" : changed)) {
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

  protected persistAll(): void {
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

  protected restoreState({
    index,
    missing,
    ownsRemote,
  }: {
    index?: ReturnType<typeof libraryIndex>;
    missing?: (id: string) => Host;
    ownsRemote?: (state: WorkspaceState) => boolean;
  }): void {
    const before = Date.now() - DORMANT_HISTORY_MS;
    const contexts = new Map<string, Array<ReturnType<HistoryDb["lastContext"]>>>();
    const states = loadAll(
      this.baseDir,
      (id) => this.hostRegistry.get(id)?.type === "local",
      (id, state) => {
        const local = (state?.hostId || "local") === "local";
        const include = index
          ? state?.id === id &&
            (local || (state.projectLink && ownsRemote?.(state))) &&
            (!state.projectLink || this.projects.get(state.projectLink.projectId))
          : !state?.recordOwner || local;
        if (include) return true;
        this.excludedIds.push(id);
        return false;
      },
      index?.headers,
      (state) => {
        const link = state.projectLink;
        if (
          this.hostRegistry.get(state.hostId || "local")?.type !== "local" ||
          Math.max(state.createdAt, state.lastActivityAt ?? 0) > before ||
          (link && !this.projects.get(link.projectId)) ||
          (link?.role === "worker" && link.unreported !== true) ||
          state.agents.some(
            (a) => a.pausedUntil !== undefined || a.session.pendingTaskNotes?.length || a.delivered,
          )
        )
          return false;
        try {
          const history = historyOf(this.baseDir);
          const last = history.dormantAt(state.id, before);
          if (last === undefined) return false;
          contexts.set(
            state.id,
            state.agents.map((a) => history.lastContext(state.id, a.id)),
          );
          state.lastActivityAt = Math.max(state.lastActivityAt ?? 0, last);
          return true;
        } catch {
          // Let the regular loader report the disk error and protect the history.
          return false;
        }
      },
    );
    if (states.length === 0) return;

    for (const wsState of states) {
      const id = wsState.hostId || "local";
      if (!this.hostRegistry.get(id) && missing) this.hostRegistry.register(missing(id));
      if (!this.remote(id))
        for (const agent of wsState.agents) {
          agent.session.config.providerEnv = this.sessionEnv(agent.model, agent.account);
        }
      const workspace = Workspace.fromState(wsState, this.hostRegistry, this.makeCallbacks());
      const savedContexts = contexts.get(workspace.id);
      if (savedContexts) {
        this.dormantHistories.add(workspace.id);
        wsState.agents.forEach(({ id }, n) => {
          workspace.agents.get(id)!.lastContext = savedContexts[n];
        });
      } else if (workspace.isArchived) workspace.unloadMessages();
      else if (!workspace.messagesLoaded) this.startupUnreadable.add(workspace.id);
      this.workspaces.set(workspace.id, workspace);
      this.plugins.restore(workspace);
      // Turns the stop cut short are written (and searchable) right away.
      if (workspace.hasChanges()) this.persistWorkspaceNow(workspace.id);
      this.projects.installTools(workspace);
    }
    try {
      this.projects.adoptAll();
    } catch (e) {
      console.error("[projects] workspaces from before projects stay on their own", e);
    }
    // Messages still queued when the server went down, and retries of turns
    // a rate limit paused; spaced out so a restart does not start many CLI
    // sessions at once.
    for (const workspace of this.workspaces.values()) {
      if (workspace.isArchived) continue;
      for (const [agentId, entry] of workspace.agents) {
        if (
          entry.retryPending ||
          (this.startupUnreadable.has(workspace.id) && !this.remote(workspace.hostId))
        ) {
          const delay = workspace.messagesLoaded ? (entry.pausedUntil ?? 0) - Date.now() : 1000;
          this.scheduleRetry(workspace.id, agentId, delay);
        } else if (
          !this.remote(workspace.hostId) &&
          workspace.messages.some((m) => m.status === "queued" && m.queuedFor === agentId)
        ) {
          this.scheduleRetry(workspace.id, agentId, 1000);
        }
      }
    }

    this.projects.archiveShelved();
    this.projects.recheckWorkers();
    const archived = [...this.workspaces.values()].filter((w) => w.isArchived).length;
    console.log(`Restored ${this.workspaces.size} workspace(s), ${archived} archived`);
  }

  private canReleaseHistory(w: Workspace, before: number): boolean {
    return (
      !w.isArchived &&
      w.messagesLoaded &&
      this.hostRegistry.get(w.hostId)?.type === "local" &&
      Math.max(w.lastActivityAt, this.historyAccess.get(w.id) ?? 0) <= before &&
      !w.hasChanges() &&
      !this.persistTimers.has(w.id) &&
      (w.projectLink?.role !== "worker" || w.projectLink.unreported === true) &&
      w.isQuiet &&
      ![...w.agents.values()].some(({ session }) => session.getState().pendingTaskNotes?.length)
    );
  }

  private releaseHistory(w: Workspace): void {
    w.getInfo(false);
    w.unloadMessages();
    historyOf(this.baseDir).release(w.id);
    this.dormantHistories.add(w.id);
    this.historyAccess.delete(w.id);
  }

  private async releaseIdleHistories(): Promise<void> {
    const before = Date.now() - DORMANT_HISTORY_MS;
    for (const w of this.workspaces.values()) {
      if (!this.archiveTimer) return;
      if (
        !w.messages.length ||
        [...w.agents.values()].some(
          ({ currentMsg, resumeTimer, session }) =>
            currentMsg?.status === "streaming" ||
            resumeTimer ||
            session.canReleaseHistory !== true ||
            session.wake ||
            session.wakeDue ||
            session.backgroundTaskList?.length,
        ) ||
        !this.canReleaseHistory(w, before)
      )
        continue;
      try {
        this.persistWorkspaceNow(w.id, "unload");
        this.releaseHistory(w);
      } catch (e) {
        console.error(`[state] ${w.id}: history stays loaded`, e);
      }
      await setImmediate();
    }
  }

  // ---- Projects ---------------------------------------------------------

  private async createProject(
    ws: Reply,
    name: string,
    pathInput: string,
    model?: string,
    hostId?: string,
  ): Promise<void> {
    hostId = this.target(hostId).id;
    const remote = this.remote(hostId);
    const root = remote
      ? (
          await remote.request<{ cwd: string }>("resolve", {
            cwd: pathInput,
            createIfMissing: true,
          })
        ).cwd
      : resolveWorkspacePath(pathInput ?? "", { createIfMissing: true });
    if (!root) {
      ws({ type: "error", message: `Not a directory: ${pathInput}` });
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

  private async resolveProjectRoot(hostId: string, pathInput: string): Promise<string | null> {
    const resolvedHostId = this.target(hostId).id;
    const remote = this.remote(resolvedHostId);
    return remote
      ? (
          await remote.request<{ cwd: string }>("resolve", {
            cwd: pathInput,
            createIfMissing: true,
          })
        ).cwd
      : resolveWorkspacePath(pathInput ?? "", { createIfMissing: true });
  }

  private async bindTaskFolder(
    target: TaskFolderTarget,
    pathInput: string,
    live: () => boolean,
  ): Promise<void> {
    const hostId = await this.projects.resolveTaskFolder(
      target,
      pathInput,
      (host, path) => this.resolveProjectRoot(host, path),
      live,
    );
    if (this.branchTimer && !this.remote(hostId)) void this.git.scan();
  }

  private projectAction(ws: Reply, action: () => unknown): void {
    try {
      action();
    } catch (e) {
      ws({ type: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }

  protected searchLocal(query: string) {
    const sessions = [...this.workspaces.values()].map((w) => ({ id: w.id, name: w.name }));
    return sidebarHits(this.history, query, sessions, 50);
  }
  // A workspace as the list shows it: no history.
  protected listInfo(w: Workspace): WorkspaceInfo {
    const info = w.getInfo(false);
    return this.projects.awaitsUser(w) ? { ...info, awaitsUser: true } : info;
  }

  private projectHost(): ProjectHost {
    return {
      plugins: this.plugins,
      workspaces: () => this.workspaces.values(),
      workspace: (id) => this.workspaces.get(id),
      createTask: (name, id, selection, link) => this.makeWorkspace(name, "", id, link, selection),
      createWorkspace: (name, cwd, link, id, view) =>
        this.makeWorkspace(name, cwd, id, link, undefined, view),
      remote: (id) => this.remote(id ?? "local"),
      deviceAlias: (id) => this.deviceAlias(id),
      resolveDevice: (id) => this.resolveDevice(id),
      transferEndpoint: (w, principal) => {
        if (w.task) throw Error("Conversation files unavailable");
        const device = this.hostRegistry.get(w.hostId);
        if (device?.type === "local" && this.localFiles)
          return this.localFiles(w.cwd, w.id, principal);
        const remote = this.remote(w.hostId);
        if (!remote?.connected) throw Error("Device unavailable");
        return remoteEndpoint(
          remote,
          w.cwd,
          remote.settings.peerPool === 1 ? w.id : undefined,
          principal,
        );
      },
      deviceTransferEndpoint: (hostId, cwd, ownerId, principal) => {
        const device = this.hostRegistry.get(hostId);
        if (device?.type === "local" && this.localFiles)
          return this.localFiles(cwd, ownerId, principal);
        const remote = this.remote(hostId);
        if (!remote?.connected) throw Error("Device unavailable");
        return remoteEndpoint(
          remote,
          cwd,
          remote.settings.peerPool === 1 ? ownerId : undefined,
          principal,
        );
      },
      listDeviceDir: async (hostId, dirPath) => {
        const resolvedHost = this.target(hostId);
        const remote = this.remote(resolvedHost.id);
        if (remote) {
          if (!remote.connected) throw Error("Device unavailable");
          const { cwd } = await remote.request<{ cwd: string }>("resolve", { cwd: dirPath });
          if (!cwd) throw Error(`Not a directory: ${dirPath}`);
          const view = await remote.request<{
            kind?: string;
            path?: string;
            entries?: Array<{ name: string; dir: boolean; size?: number }>;
            truncated?: boolean;
          }>("file", { op: "/api/file", cwd, query: { path: "" } });
          if (view?.kind !== "dir" || !Array.isArray(view.entries))
            throw Error(`Not a directory: ${dirPath}`);
          return { path: view.path || cwd, entries: view.entries, truncated: view.truncated };
        }
        const cwd = resolveWorkspacePath(dirPath);
        if (!cwd) throw Error(`Not a directory: ${dirPath}`);
        const view = await readFileView(cwd);
        if (view.kind !== "dir") throw Error(`Not a directory: ${dirPath}`);
        return { path: view.path, entries: view.entries, truncated: view.truncated };
      },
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
      checkProjectMembership: (id) =>
        checkProjectMembership(
          this.baseDir,
          id,
          (workspaceId) => this.workspaces.get(workspaceId)?.projectLink,
        ),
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
      workspaceGitRefresh: (w) => this.scanWorkspaceGit(w, true),
      broadcast: (msg) => this.broadcastUI(msg),
    };
  }

  protected deviceAlias(id: string) {
    return id;
  }
  protected resolveDevice(id: string) {
    return id;
  }

  // ---- Archiving -------------------------------------------------------
  // An archived workspace stays in the list but costs nothing: its history
  // is on disk only, its idle CLI child processes are gone, and the branch
  // scanner skips it. Browsing reads from disk without loading the transcript.

  // False when the history on disk cannot be read; the workspace then stays
  // unloaded so nothing saves an empty history over it.
  private ensureLoaded(ws: Workspace): boolean {
    if (ws.messagesLoaded) {
      this.historyAccess.set(ws.id, Date.now());
      return true;
    }
    try {
      const messages = loadWorkspaceMessages(this.baseDir, ws.id);
      if (this.startupUnreadable.delete(ws.id)) ws.releaseRestoredSteering(messages);
      ws.setMessages(messages);
      this.dormantHistories.delete(ws.id);
      this.historyAccess.set(ws.id, Date.now());
      this.projects.reconcileRestored(ws);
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

  protected unarchiveWorkspace(ws: Workspace): boolean {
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
  private scheduleRetry(wsId: string, agentId: string, delay: number, takeSlot = true): void {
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
          const entry = w.agents.get(agentId);
          const remaining = (entry?.pausedUntil ?? 0) - Date.now();
          if (entry?.retryPending && remaining > 0) {
            // A timer that wakes slightly early still owns its current start slot;
            // only claim a new future slot if pausedUntil genuinely moved further out.
            this.scheduleRetry(wsId, agentId, remaining, remaining > 1000);
            return;
          }
          if (!w.retryLast(agentId)) w.dequeueNext(agentId);
          this.persistWorkspace(wsId);
          this.projects.workerIdle(w);
        },
        takeSlot
          ? this.projects.takeStartSlot(
              Math.max(delay, 1000),
              this.workspaces.get(wsId)?.agents.get(agentId),
            )
          : delay,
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
    const codex = backendForModel(entry.info.model, this.modelsForHost(ws.hostId)) === "codex";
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

  protected usageAccess() {
    return {
      ledger: () => historyOf(this.baseDir).usage(),
      workspace: (id: string) => this.workspaces.get(id),
      project: (id: string) => this.projects.get(id),
      pricing: () => ({
        overrides: this.config.usagePricing,
        relayForModel: (model: string) => providerNameForModel(this.config.providers, model),
      }),
      probe: (
        target: ProbeTarget,
        runId: string,
        signal: AbortSignal,
        onProgress?: FingerprintProgressListener,
      ) => this.probeWorkspace(target, runId, signal, onProgress),
      syncFingerprint: (
        target: FingerprintTarget,
        force: boolean | undefined,
        runId: string,
        signal: AbortSignal,
        onProgress?: FingerprintProgressListener,
      ) => this.syncWorkspaceFingerprint(target, force, runId, signal, onProgress),
    };
  }

  protected usagePanel(libraries: () => Libraries | undefined) {
    return new UsagePanel(this.usageAccess(), libraries);
  }

  private async syncWorkspaceFingerprint(
    target: FingerprintTarget,
    force: boolean | undefined,
    runId: string,
    signal: AbortSignal,
    onProgress?: FingerprintProgressListener,
  ): Promise<FingerprintSyncOutcome> {
    const workspace = this.workspaces.get(target.workspaceId);
    if (!workspace || workspace.isArchived || !workspace.agents.has(target.agentId))
      return { status: "unsupported" };
    const remote = this.remote(workspace.hostId);
    if (remote) {
      return syncRemoteFingerprint(remote, force, runId, signal, target.agentId, onProgress);
    }
    const host = this.hostRegistry.get(workspace.hostId);
    if (!host?.syncFingerprintData) return { status: "unsupported" };
    return host.syncFingerprintData({ force }, signal, onProgress);
  }

  private async probeWorkspace(
    target: ProbeTarget,
    runId: string,
    signal: AbortSignal,
    onProgress?: FingerprintProgressListener,
  ): Promise<ProbeOutcome> {
    const workspace = this.workspaces.get(target.workspaceId);
    const entry = workspace?.agents.get(target.agentId);
    const model = entry?.info.model;
    if (!workspace || workspace.isArchived || !entry || !model) return { status: "unsupported" };
    if (model !== target.expectedModel) return { status: "model-changed" };
    const config = entry.session.getState().config;
    const backend = config.backend ?? backendForModel(model, this.modelsForHost(workspace.hostId));
    const fast = config.fast;
    const remote = this.remote(workspace.hostId);
    if (remote) {
      return probeRemoteSession(
        remote,
        target.agentId,
        model,
        runId,
        signal,
        {
          ...(target.count !== undefined && { count: target.count }),
          ...(target.strict !== undefined && { strict: target.strict }),
          backend,
          fast,
        },
        onProgress,
      );
    }
    const host = this.hostRegistry.get(workspace.hostId);
    if (!host?.probeModel) return { status: "unsupported" };
    const probes = this.config.modelProbes;
    const endpoint = probes && Object.hasOwn(probes, model) ? probes[model] : undefined;
    return host.probeModel(
      {
        agentId: target.agentId,
        backend,
        model,
        fast,
        providerEnv: this.sessionEnv(model, entry.info.account, backend),
        endpoint,
        ...(target.count !== undefined && { count: target.count }),
        ...(target.strict !== undefined && { strict: target.strict }),
      },
      signal,
      onProgress,
    );
  }

  private makeCallbacks(): WorkspaceCallbacks {
    return {
      onTurnTelemetry: (workspaceId, projectId, agentId, turn, pricing) => {
        const ledger = historyOf(this.baseDir).usage();
        if (ledger.record(workspaceId, projectId, agentId, turn, pricing))
          this.broadcastUI(ledger.update({ ...turn, workspaceId, projectId, agentId }));
      },
      onSessionActivity: (id) => {
        const w = this.workspaces.get(id);
        return !w || !this.dormantHistories.has(id) || this.ensureLoaded(w);
      },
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
        const w = this.workspaces.get(wsId);
        if (w) this.cwdTracker.observe(w, event);
        // A finished message changed later (a background task's end): its
        // turn will not save it.
        if (agentMsg.status !== "streaming") this.persistWorkspace(wsId);
      },
      onMessageDone: (wsId, msgId, status, content, events, patch) => {
        this.historyAccess.set(wsId, Date.now());
        this.broadcastUI({
          type: "message_done",
          workspaceId: wsId,
          messageId: msgId,
          status,
          content,
          events: events ? stripEventsInnerEvents(events) : undefined,
          ...patch,
        });
        const w = this.workspaces.get(wsId);
        if (w) this.scanWorkspaceGit(w, false);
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
        if (ws) {
          this.scanWorkspaceGit(ws, true);
          this.projects.workerIdle(ws);
        }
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
      onCodexQuota: this.noteQuota,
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

  protected closeWorkspaces(): void {
    this.transferScope.abort();
    this.projects.close();
    if (this.branchTimer) clearInterval(this.branchTimer);
    for (const t of this.retryTimers.values()) clearTimeout(t);
    if (this.archiveTimer) clearInterval(this.archiveTimer);
    this.archiveTimer = null;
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
  }
}
function genId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}
