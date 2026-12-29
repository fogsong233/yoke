import type { ProjectPlugins } from "../core/project/plugins";
import { initializeTask } from "../core/workspace/tasks";
import { type TaskModel } from "agent-team-wire/protocol/task";
import type { WorkspaceView } from "agent-team-wire/protocol/plugin";
import { randomUUID } from "node:crypto";
import type { Store } from "./store";
import { z } from "zod";
import { MODEL_OPTIONS, backendForModel, effortLevelsForModel } from "agent-team-wire/presets";
import { ProjectManager, type ProjectHost, type TaskFolderTarget } from "../core/project/manager";
import { RemoteHost } from "../core/remote";
import { remoteEndpoint } from "../core/transfer/copy";
import { Workspace, type WorkspaceCallbacks, type ProjectLink } from "../core/workspace/workspace";
import { ProjectData } from "./project-store";
import { historyToolDescriptions } from "./history";

type Emit = (body: { type: string; workspaceId?: string; [key: string]: unknown }) => void;
const id = z.string().min(1).max(4096);
const action = z.object({
  type: z.enum([
    "create_task",
    "promote_task",
    "bind_project_folder",
    "add_project_folder",
    "remove_project_folder",
    "set_workspace_cwd",
    "create_workspace",
    "create_project",
    "delete_project",
    "rename_project",
    "archive_project",
    "archive_workspace",
    "unarchive_workspace",
    "delete_workspace",
    "purge_archived",
    "set_reporting",
    "add_agent",
  ]),
  hostId: id.optional(),
  projectId: id.nullish(),
  workspaceId: id.optional(),
  path: z.string().max(4096).optional(),
  projectName: z.string().max(4096).optional(),
  name: z.string().max(4096).optional(),
  model: z.string().optional(),
  avatar: z.string().optional(),
  color: z.string().optional(),
  account: z.string().optional(),
  effort: z.string().optional(),
  archived: z.boolean().optional(),
  reports: z.boolean().optional(),
});

export class Projects {
  readonly manager: ProjectManager;
  private data: ProjectData;
  constructor(
    store: Store,
    private hosts: Map<string, RemoteHost>,
    private workspaces: Map<string, Workspace>,
    private callbacks: WorkspaceCallbacks,
    private save: (w: Workspace) => void,
    private remove: (id: string) => void,
    private emit: Emit,
    history: ProjectHost["history"],
    plugins?: ProjectPlugins,
    onGitRefresh?: (w: Workspace) => void,
  ) {
    this.data = new ProjectData(store);
    // A retired device is offline. Undefined would select the manager's local Git and filesystem paths.
    const missing = new RemoteHost("offline", "Offline", undefined, () => {});
    class HostedManager extends ProjectManager {
      override create(...args: Parameters<ProjectManager["create"]>) {
        return store.state.storage.transactionSync(() => super.create(...args));
      }
      override promoteTask(id: string, name: string, root?: string) {
        return store.state.storage.transactionSync(() => super.promoteTask(id, name, root));
      }
      override bindFolder(id: string, root: string) {
        return store.state.storage.transactionSync(() => super.bindFolder(id, root));
      }
      override delete(id: string) {
        store.state.storage.transactionSync(() => super.delete(id));
      }
    }
    this.manager = new HostedManager(this.data, {
      plugins,
      workspace: (id) => workspaces.get(id),
      workspaces: () => workspaces.values(),
      createTask: (name, device, selection, link) => this.create(name, "", link, device, selection),
      createWorkspace: (name, cwd, link, device, view) =>
        this.create(name, cwd, link, id.parse(device), undefined, view),
      remote: (device) => hosts.get(device ?? "") ?? missing,
      transferEndpoint: (w, principal) => {
        const node = this.target(id.parse(w.hostId));
        return remoteEndpoint(
          node,
          w.cwd,
          node.settings.peerPool === 1 ? w.id : undefined,
          principal,
        );
      },
      deviceTransferEndpoint: (hostId, cwd, ownerId, principal) => {
        const node = this.target(id.parse(hostId));
        return remoteEndpoint(
          node,
          cwd,
          node.settings.peerPool === 1 ? ownerId : undefined,
          principal,
        );
      },
      listDeviceDir: async (hostId, dirPath) => {
        const node = this.target(id.parse(hostId));
        const { cwd } = await node.request<{ cwd: string }>("resolve", { cwd: dirPath });
        if (!cwd) throw Error(`Not a directory: ${dirPath}`);
        const view = await node.request<{
          kind?: string;
          path?: string;
          entries?: Array<{ name: string; dir: boolean; size?: number }>;
          truncated?: boolean;
        }>("file", { op: "/api/file", cwd, query: { path: "" } });
        if (view?.kind !== "dir" || !Array.isArray(view.entries))
          throw Error(`Not a directory: ${dirPath}`);
        return { path: view.path || cwd, entries: view.entries, truncated: view.truncated };
      },
      devices: () => Array.from(hosts.values(), (h) => h.getInfo()),
      projectDefaults: (device) => hosts.get(device ?? "")?.settings.projects ?? {},
      addAgent: (...args) => this.add(...args),
      removeWorkspace: remove,
      archiveWorkspace: (w) => this.archive(w),
      restoreWorkspace: (w) => this.restore(w),
      loadWorkspace: (w) => w.messagesLoaded,
      resumeInterrupted: false,
      messages: (w) => store.messages(w.id),
      history,
      toolDescriptions: historyToolDescriptions,
      persistWorkspace: save,
      saveWorkspaceNow: save,
      workspaceChanged: (w) => {
        save(w);
        emit({
          type: "workspace_updated",
          workspace: { ...w.getInfo(false), awaitsUser: this.manager.awaitsUser(w) },
        });
      },
      workspaceGitRefresh: (w) => onGitRefresh?.(w),
      broadcast: (msg) => emit(msg as Parameters<Emit>[0]),
    });
  }
  initialize() {
    const leads = [];
    for (const w of this.workspaces.values()) {
      const link = w.projectLink;
      if (link?.role !== "lead") continue;
      leads.push({
        id: link.projectId,
        name: w.name.replace(/ · lead$/, ""),
        root: w.cwd,
        ...(w.task && { taskProject: true as const }),
        hostId: w.hostId,
        leadWorkspaceId: w.id,
        createdAt: w.createdAt,
        archivedAt: w.archivedAt,
      });
    }
    this.data.restore(leads);
    for (const w of this.workspaces.values()) this.manager.installTools(w);
    this.manager.archiveShelved();
    this.manager.recheckWorkers();
  }
  get(projectId: string) {
    const p = this.manager.get(projectId);
    return p?.hostId ? { root: p.root, hostId: p.hostId } : undefined;
  }
  note(projectId: string, path: string) {
    return this.data.note(projectId, path);
  }
  member(w: Workspace, agentId: string) {
    if (this.workspaces.get(w.id) !== w || !w.agents.has(agentId))
      throw Error("Agent is not a member of this workspace");
    return w.agents.get(agentId)!;
  }
  private target(device?: string) {
    const h = device
      ? this.hosts.get(device)
      : this.hosts.size === 1
        ? [...this.hosts.values()][0]
        : undefined;
    if (!h?.connected) throw Error("Select an online device");
    return h;
  }
  private create(
    name: string,
    cwd: string,
    link: ProjectLink | undefined,
    device: string,
    taskModel?: TaskModel,
    view?: WorkspaceView,
  ) {
    const host = this.target(device);
    const w = new Workspace(
      randomUUID(),
      name,
      cwd.split(/[\\/]/).at(-1) || name,
      device,
      cwd,
      this.hosts,
      this.callbacks,
    );
    w.projectLink = link;
    w.view = view;
    this.workspaces.set(w.id, w);
    try {
      if (taskModel) {
        initializeTask(w, taskModel, undefined, host.settings.models);
        this.manager.installTools(w);
      }
      this.save(w);
    } catch (e) {
      this.workspaces.delete(w.id);
      w.dispose();
      throw e;
    }
    this.emit({ type: "workspace_created", workspace: w.getInfo() });
    return w;
  }
  private add(
    w: Workspace,
    name: string,
    model: string,
    avatar: string,
    color: string,
    effort?: string,
    account?: string,
  ) {
    const host = this.target(w.hostId);
    const hostModels = host.settings.models ?? MODEL_OPTIONS;
    const preset = hostModels.find((m) => m.id === model);
    if (!preset) throw Error("Unknown model");
    if (effort && !effortLevelsForModel(model, hostModels).includes(effort))
      throw Error(`${model} has no effort ${effort}`);
    if (account && !host.settings.accounts.includes(account)) throw Error("Unknown account");
    const backend = backendForModel(model, hostModels);
    const info = w.addAgent(
      name,
      model,
      avatar,
      color,
      {
        backend,
        effort: effort || preset.effort,
        permissionMode: backend === "claude" ? "bypassPermissions" : undefined,
      },
      account,
    );
    const entry = this.member(w, info.id);
    this.manager.installTools(w, info.id);
    this.emit({ type: "agent_added", workspaceId: w.id, agent: w.agentInfo(entry) });
  }
  private archive(w: Workspace) {
    if (w.isArchived) return true;
    if (!w.isIdle) return false;
    w.abortAll();
    w.settleForArchive();
    w.archivedAt = Date.now();
    this.emit({ type: "workspace_archived", workspaceId: w.id, archivedAt: w.archivedAt });
    return true;
  }
  restore(w: Workspace) {
    if (!w.isArchived) return true;
    w.archivedAt = null;
    this.emit({ type: "workspace_unarchived", workspaceId: w.id });
    this.manager.restored(w);
    this.manager.showAwaiting(w);
    return true;
  }
  private delete(w: Workspace) {
    const link = w.projectLink;
    if (link?.role === "lead" && this.manager.get(link.projectId))
      return this.manager.delete(link.projectId);
    this.manager.forget(w);
    this.remove(w.id);
  }
  handle(raw: unknown, live: () => boolean) {
    if (!action.shape.type.safeParse((raw as { type: string }).type).success) return false;
    const m = action.parse(raw);
    switch (m.type) {
      case "create_task":
        this.manager.createTask(m);
        break;
      case "promote_task": {
        const wsId = id.parse(m.workspaceId);
        const name = id.parse(m.name);
        const folder = m.path?.trim();
        if (folder) return this.bindTaskFolder({ workspaceId: wsId, name }, folder, live);
        this.manager.promoteTask(wsId, name);
        break;
      }
      case "bind_project_folder":
        return this.bindTaskFolder({ projectId: id.parse(m.projectId) }, id.parse(m.path), live);
      case "add_project_folder":
      case "remove_project_folder":
        return this.manager
          .editFolder(
            id.parse(m.projectId),
            id.parse(m.hostId),
            id.parse(m.path),
            m.type === "add_project_folder",
            live,
          )
          .then(() => true);
      case "set_workspace_cwd":
        return this.manager
          .setWorkingDir(id.parse(m.workspaceId), id.parse(m.path), false)
          .then(() => true);
      case "create_workspace":
      case "create_project":
        return this.resolve(m, live);
      case "delete_project":
        this.manager.delete(id.parse(m.projectId));
        break;
      case "rename_project":
        this.manager.rename(id.parse(m.projectId), id.parse(m.name));
        break;
      case "archive_project":
        this.manager.setArchived(id.parse(m.projectId), m.archived !== false);
        break;
      case "purge_archived":
        for (const w of [...this.workspaces.values()]) {
          if (!w.isArchived || w.projectLink?.role === "lead") continue;
          if (m.projectId !== undefined && (w.projectLink?.projectId ?? null) !== m.projectId)
            continue;
          this.delete(w);
        }
        break;
      default: {
        const w = this.workspaces.get(id.parse(m.workspaceId));
        if (!w) throw Error("Unknown workspace");
        switch (m.type) {
          case "add_agent":
            this.add(
              w,
              id.parse(m.name),
              id.parse(m.model),
              m.avatar ?? "",
              m.color ?? "",
              m.effort,
              m.account,
            );
            break;
          case "set_reporting":
            this.manager.setReporting(w.id, z.boolean().parse(m.reports));
            break;
          case "archive_workspace":
            if (w.projectLink?.role === "lead") throw Error("Archive the project with its lead");
            if (!this.archive(w)) throw Error("Workspace is still busy");
            break;
          case "unarchive_workspace":
            this.restore(w);
            break;
          case "delete_workspace":
            this.delete(w);
            break;
        }
      }
    }
    return true;
  }
  private async resolve(m: z.infer<typeof action>, live: () => boolean) {
    const host = this.target(m.hostId);
    const targetProject =
      m.type === "create_workspace" && m.projectId
        ? this.manager.targetForWorkspace(m.projectId)
        : undefined;
    const { cwd, root } = await host.request<{ cwd: string; root: string }>("resolve", {
      cwd: m.path ?? "",
      ...(m.type === "create_project" && { createIfMissing: true }),
    });
    if (!cwd || !host.connected || !live()) throw Error("Device or browser disconnected");
    const name = m.name?.trim() || cwd.split(/[\\/]/).at(-1) || cwd;
    if (m.type === "create_project") this.manager.create(name, cwd, m.model || undefined, host.id);
    else {
      const project = targetProject
        ? this.manager.targetForWorkspace(targetProject.id)
        : this.manager.ensureFor(cwd, m.projectName, host.id, root || cwd);
      this.create(name, cwd, { projectId: project.id, role: "worker", unreported: true }, host.id);
    }
    return true;
  }
  private async bindTaskFolder(target: TaskFolderTarget, pathInput: string, live: () => boolean) {
    await this.manager.resolveTaskFolder(
      target,
      pathInput,
      async (hostId, path) => {
        const { cwd } = await this.target(hostId).request<{ cwd: string }>("resolve", {
          cwd: path,
          createIfMissing: true,
        });
        return cwd;
      },
      live,
    );
    return true;
  }
}
