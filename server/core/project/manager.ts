import {
  pluginTools,
  isPluginTool,
  roleInquiry,
  type WorkspaceView,
} from "yoke-wire/protocol/plugin";
import type { ProjectPlugins } from "./plugins";
import { restrictedProjectTools } from "./task-tools";
import { StartSlots } from "./start-slots";
import { taskConfig, taskName, taskRequest, type TaskModel } from "yoke-wire/protocol/task";
import type { RemoteDevice } from "yoke-wire/protocol/device";
import type { TransferEndpoint } from "yoke-wire/protocol/transfer";
import { copyFile } from "../transfer/copy";
import type { HostInfo } from "yoke-wire/protocol/host";
import type { notesTool } from "./notes";
import { checkToolAccess } from "../permissions/tool-access";
import type { Permissions } from "../permissions/service";
import { bindAgentTools } from "./tool-permissions";
import * as path from "path";
import { randomBytes } from "node:crypto";

import {
  AGENT_PRESETS,
  MODEL_OPTIONS,
  effortLevelsForModel,
  type ModelOption,
} from "yoke-wire/presets";
import type { GitInfo } from "yoke-wire/protocol/git";
import type { EntryKind } from "../workspace/history-entries";
import type { EntryInfo, HistoryAccess, SessionRow, SqlValue } from "../workspace/history";
import {
  originLabel,
  type AgentEntry,
  type Message,
  type MessageOrigin,
  type ProjectLink,
  type TurnInput,
  type Workspace,
} from "../workspace/workspace";
import type { IssueStorage, ObjectiveStorage, ProjectRecords } from "./storage";
import type { Project, ProjectFolder } from "./project";
import {
  LIMITS,
  OBJECTIVE_STATUSES,
  checkId,
  checkLength,
  checkTask,
  dependencies,
  cycleThrough,
  isTombstone,
  type BrokenObjective,
  type Objective,
  type Stamp,
  type Task,
} from "./objectives";
import { locate, type IssueModule, type ModuleEntry } from "./issues";
import { IssueBoard } from "./issue-board";
import {
  fetchDeviceFileTool,
  leadToolset,
  listDeviceDirTool,
  sendFileTool,
  setWorkingDirTool,
  workerToolset,
  type FinishPatch,
  type ItemPatch,
  type ObjectivePatch,
  type PanelApi,
  type HistorySearch,
  type StartSessionArgs,
} from "./tools";
import { type PanelToolset, type PanelTool } from "yoke-wire/protocol/panel-tools";

// Of the history tools' output: characters per line and in all of
// read_entry, per cell of query_history; rows of query_history; entries per
// message of read_session.
const LINE_CAP = 4000;
const OUTPUT_CAP = 60_000;
const CELL_CAP = 1000;
const SQL_ROWS = 200;
const ENTRIES_SHOWN = 60;
// Open issues read_objective lists, and current_task.
const ISSUES_SHOWN = 30;
const TASK_ISSUES_SHOWN = 10;
// Commits whose distance from HEAD one read counts; past them a text shows
// its commit only.
const AGES_COUNTED = 40;

// A long-lived lead has the whole project in its context.
export const LEAD_MODEL = "claude-opus-5-5";

// A lead asked to start everything at once must not spawn a burst of CLI
// sessions on the user's account: starts on one backend go out this far apart.
export const START_SPACING_MS = 15_000;

// A worker has had nothing to run for this long before the lead is told it
// went idle without reporting: a finished background task starts the turn
// that reads its output a second or two after the task is gone.
export const SETTLE_MS = 15_000;

// Two leads can keep answering each other with nobody watching; past this
// many messages between two projects within the window, message_project is
// refused until it calms down.
const PEER_LIMIT = 6;
const PEER_WINDOW_MS = 10 * 60_000;

function devicePath(root: string) {
  return root.startsWith("/") ? path.posix : path.win32;
}
function usesFolder(w: Workspace, hostId: string, cwd: string) {
  return (
    !w.isArchived &&
    !w.task &&
    w.hostId === hostId &&
    !!w.cwd &&
    devicePath(cwd).relative(cwd, w.cwd) === ""
  );
}
function sameDir(a: string, b: string) {
  if (!a || !b) return false;
  return devicePath(a).relative(a, b) === "";
}
function projectFolders(project: Project): ProjectFolder[] {
  return [
    ...(project.root ? [{ hostId: project.hostId ?? "local", path: project.root }] : []),
    ...(project.folders ?? []),
  ];
}
function insideFolder(root: string, cwd: string) {
  const p = devicePath(root),
    r = p.relative(root, cwd);
  return r !== ".." && !r.startsWith(".." + p.sep) && !p.isAbsolute(r);
}
function isBareRootOrHome(raw: string) {
  const s = raw.trim();
  return (
    !s ||
    s === "." ||
    s === ".." ||
    s === "./" ||
    s === "../" ||
    s === "/" ||
    s === "\\" ||
    s === "~" ||
    s === "~/" ||
    s === "~\\" ||
    /^[A-Za-z]:[\\/]*$/.test(s)
  );
}
function isExplicitRemotePath(raw: string) {
  const s = raw.trim();
  return (
    s.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(s) ||
    ((s.startsWith("~/") || s.startsWith("~\\")) && s.length > 2)
  );
}
function splitDeviceFilePath(raw: string): { dir: string; name: string } {
  const trimmed = raw.trim().replace(/[\\/]+$/, "");
  if (!trimmed || trimmed === "~" || trimmed === "/" || /^[A-Za-z]:$/.test(trimmed)) {
    throw new Error("Give a full file path including the filename");
  }
  const posix = trimmed.startsWith("/") || trimmed.startsWith("~/");
  const sepIdx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (sepIdx < 0) throw new Error("Give a full path including directory and filename");
  let dir = trimmed.slice(0, sepIdx);
  const name = trimmed.slice(sepIdx + 1);
  if (!name || name === "." || name === "..") throw new Error("Invalid filename");
  if (!dir) dir = posix ? "/" : "\\";
  else if (/^[A-Za-z]:$/.test(dir)) dir += "\\";
  return { dir, name };
}
function formatDeviceSize(bytes?: number) {
  if (bytes === undefined || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export type TaskFolderTarget = { workspaceId: string; name: string } | { projectId: string };

// What the manager needs from the server that owns the workspaces.
export interface ProjectHost {
  plugins?: ProjectPlugins;
  transferEndpoint(workspace: Workspace, principal?: string): TransferEndpoint;
  deviceTransferEndpoint?(
    hostId: string,
    cwd: string,
    ownerId: string,
    principal: string,
  ): TransferEndpoint;
  listDeviceDir?(
    hostId: string,
    dirPath: string,
  ): Promise<{
    path: string;
    entries: Array<{ name: string; dir: boolean; size?: number }>;
    truncated?: boolean;
  }>;
  workspaces(): Iterable<Workspace>;
  workspace(id: string): Workspace | undefined;
  createTask?(name: string, hostId: string, selection: TaskModel, link?: ProjectLink): Workspace;
  createWorkspace(
    name: string,
    cwd: string,
    link: ProjectLink,
    hostId?: string,
    view?: WorkspaceView,
  ): Workspace;
  remote?(id?: string): Pick<RemoteDevice, "request" | "connected"> | undefined;
  devices?(): HostInfo[];
  deviceAlias?(id: string): string;
  resolveDevice?(id: string): string;
  addAgent(
    workspace: Workspace,
    name: string,
    model: string,
    avatar: string,
    color: string,
    effort?: string,
  ): void;
  // config.toml's [projects]: the model and effort leads default to.
  projectDefaults?(id?: string): { model?: string; effort?: string };
  // Deletes a workspace without the project bookkeeping of a user delete.
  removeWorkspace(id: string): void;
  // False when the workspace is still busy.
  archiveWorkspace(workspace: Workspace): boolean;
  // Unarchives and loads the history; false when it cannot be read.
  restoreWorkspace(workspace: Workspace): boolean;
  loadWorkspace(workspace: Workspace): boolean;
  checkProjectMembership?(projectId: string): void;
  history: HistoryAccess;
  toolDescriptions?: Readonly<Record<string, string>>;
  resumeInterrupted?: boolean;
  messages?(workspace: Workspace): Iterable<Message>;
  lastReply?(workspace: Workspace): Message | undefined;
  persistWorkspace(workspace: Workspace): void;
  saveWorkspaceNow(workspace: Workspace): void;
  // Its name or project link changed.
  workspaceChanged(workspace: Workspace): void;
  workspaceGitRefresh?(workspace: Workspace): void;
  broadcast(msg: unknown): void;
}

export type ProjectInfo = Project & { objectives: Array<Objective | BrokenObjective> };

interface ProjectRepository {
  resolve(cwd: string, root?: string): string | null;
  repositoryRoot(cwd: string): string;
  gitHead(cwd: string): Promise<string | undefined>;
  gitCommitsSince(cwd: string, commit: string): Promise<number | undefined>;
  gitWorktrees(root: string): Promise<string[]>;
  gitStatus(cwd: string): Promise<GitInfo | null>;
}
export interface ProjectStorage extends ProjectRecords {
  isDeleted?(id: string): boolean;
  board(id: string): ObjectiveStorage;
  issues(id: string): IssueStorage;
  notes(id: string, canWrite: boolean): ReturnType<typeof notesTool>;
  notesSize(
    id: string,
  ): { files: number; bytes: number } | Promise<{ files: number; bytes: number }>;
}

// Projects: a lead workspace per repository that starts worker sessions
// through the panel tools, keeps the objectives, and talks to other
// projects' leads. Every message between sessions goes through the normal
// send path, shown with its sender (Message.from).
export class ProjectManager {
  private access?: Permissions;
  get permissions() {
    return this.access;
  }
  private portableAccess?: Pick<Permissions, "authorize">;
  get toolPermissions() {
    return this.access ?? this.portableAccess;
  }
  setToolPermissions(access: Pick<Permissions, "authorize">) {
    this.portableAccess = access;
  }
  setPermissions(permissions: Permissions) {
    this.access = permissions;
  }

  private boards = new Map<string, ObjectiveStorage>();
  private issueStores = new Map<string, IssueStorage>();
  private readonly starts = new StartSlots(START_SPACING_MS);
  private peerLog = new Map<string, number[]>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private settling = new Map<string, ReturnType<typeof setTimeout>>();
  private carrying = new Set<string>();
  private awaiting = new Set<string>();
  private closed = false;

  constructor(
    private readonly store: ProjectStorage,
    private host: ProjectHost,
    private readonly repository?: ProjectRepository,
  ) {}
  private get local() {
    if (!this.repository) throw Error("Local repository unavailable");
    return this.repository;
  }

  get(id: string): Project | undefined {
    return this.store.get(id);
  }

  // Where its board's paths lead: the repository and the notes.
  paths(id: string): { root: string; notesDir: string } | undefined {
    const p = this.store.get(id);
    return p && { root: p.root, notesDir: this.store.notesDir(id) };
  }

  close(): void {
    this.closed = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.settling.clear();
    for (const b of this.boards.values()) b.close();
    this.boards.clear();
    for (const s of this.issueStores.values()) s.close();
    this.issueStores.clear();
  }

  list(): ProjectInfo[] {
    return this.store
      .list()
      .filter((p) => !p.taskProject || this.taskLead(p))
      .map((p) => ({ ...p, objectives: this.board(p.id).list() }));
  }

  pluginProjects(): Project[] {
    return this.store
      .list()
      .filter((project) => project.root && !project.archivedAt && !project.taskProject);
  }

  refreshPluginRoles(projectId: string) {
    for (const workspace of this.members(projectId)) this.installTools(workspace);
  }

  private taskLead(project: Project) {
    const lead = this.leadOf(project.id);
    return lead?.task &&
      lead.projectLink?.role === "lead" &&
      lead.projectLink.projectId === project.id
      ? lead
      : undefined;
  }

  // Each project's issues, for a client that connects; those with none are
  // left out.
  issueSets(): Record<string, ModuleEntry[]> {
    const out: Record<string, ModuleEntry[]> = {};
    for (const p of this.store.list()) {
      // A connect must never fail over one project's files.
      try {
        const modules = this.issues(p.id).list();
        if (modules.length) out[p.id] = modules;
      } catch (e) {
        console.error(`[projects] ${p.id}: issues not read`, e);
      }
    }
    return out;
  }

  private modelsFor(hostId?: string): readonly ModelOption[] {
    const host = hostId ? this.host.devices?.().find((h) => h.id === hostId) : undefined;
    const catalog = host?.models ?? MODEL_OPTIONS;
    return host?.codexOnly ? catalog.filter((option) => option.backend === "codex") : catalog;
  }

  private codexOnly(hostId?: string) {
    return this.host.devices?.().find((device) => device.id === hostId)?.codexOnly;
  }

  // The model leads, and workers started without one, run on: the
  // configured one where a lead may run on it, its effort where it has it.
  private defaultModel(hostId?: string): { model: string; effort?: string } {
    const { model, effort } = this.host.projectDefaults?.(hostId) ?? {};
    const catalog = this.modelsFor(hostId);
    const choices = panelModels(catalog);
    if (!model || !choices.includes(model))
      return { model: choices.includes(LEAD_MODEL) ? LEAD_MODEL : (choices[0] ?? "") };
    return {
      model,
      ...(effort && effortLevelsForModel(model, catalog).includes(effort) && { effort }),
    };
  }

  private taskDevices() {
    return (this.host.devices?.() ?? []).filter((h) => h.connected && h.taskChat);
  }

  createTask(input: unknown, fromLead = false): Workspace {
    const { name, hostId, model, effort, projectId } = taskRequest.parse(input);
    const catalog = this.modelsFor(hostId);
    taskConfig(model, {}, catalog);
    if (effort && !effortLevelsForModel(model, catalog).includes(effort))
      throw Error("Invalid conversation effort");
    const project = projectId ? this.require(projectId) : undefined;
    if (!this.host.createTask || !this.taskDevices().some((h) => h.id === hostId))
      throw Error("Conversation device unavailable");
    let link: ProjectLink | undefined;
    if (project) {
      const lead = this.taskLead(project);
      if (!project.taskProject || project.archivedAt || !lead?.task || lead.isArchived)
        throw Error("This project cannot add a task on that device");
      link = { projectId: project.id, role: "worker", ...(!fromLead && { unreported: true }) };
    }
    return this.host.createTask(name, hostId, { model, effort }, link);
  }

  // Resolving a directory can take a network round trip. Only the conversations
  // and agents present when the user requested it may receive folder access.
  async resolveTaskFolder(
    target: TaskFolderTarget,
    path: string,
    resolve: (hostId: string, path: string) => Promise<string | null>,
    live: () => boolean,
  ) {
    const folder = path.trim();
    if (!folder) throw Error("Directory path is required");
    const lead =
      "workspaceId" in target
        ? this.checkPromoteTask(target.workspaceId, target.name).workspace
        : this.checkBindFolder(target.projectId).lead;
    const project = lead.projectLink && this.require(lead.projectLink.projectId);
    const hostId = project?.hostId ?? lead.hostId;
    const host = this.host.remote?.(hostId);
    const members = project ? this.members(project.id) : [lead];
    const unchanged = members.map((w) => {
      const { hostId, projectLink, archivedAt } = w;
      const agents = [...w.agents].map(([id, entry]) => {
        const { session } = entry;
        return () => w.agents.get(id) === entry && entry.session === session;
      });
      return () =>
        this.host.workspace(w.id) === w &&
        w.task &&
        w.hostId === hostId &&
        w.projectLink === projectLink &&
        w.archivedAt === archivedAt &&
        w.agents.size === agents.length &&
        agents.every((current) => current());
    });
    const connected = () =>
      !this.closed && live() && this.host.remote?.(hostId) === host && (!host || host.connected);
    if (!connected()) throw Error("Device or browser disconnected");
    const root = await resolve(hostId, folder);
    if (!connected()) throw Error("Device or browser disconnected");
    if (!root) throw Error(`Not a directory: ${folder}`);
    if (
      (project &&
        (this.store.get(project.id) !== project ||
          this.taskLead(project) !== lead ||
          this.members(project.id).length !== members.length)) ||
      !unchanged.every((current) => current())
    )
      throw Error(
        "Conversation or project members changed. Review the folder access and try again.",
      );
    if ("workspaceId" in target) this.promoteTask(lead.id, target.name, root);
    else this.bindFolder(target.projectId, root);
    return hostId;
  }

  private checkPromoteTask(id: string, name: string): { workspace: Workspace; title: string } {
    const w = this.host.workspace(id);
    if (!w?.task || w.isArchived || !w.isQuiet || !w.agents.size)
      throw Error("Select an active, idle conversation");
    if (w.projectLink) {
      const current = this.require(w.projectLink.projectId);
      if (current.taskProject && current.leadWorkspaceId === w.id && w.projectLink.role === "lead")
        return { workspace: w, title: taskName.parse(name) };
      throw Error("This task already belongs to a project");
    }
    if (!this.taskDevices().some((h) => h.id === w.hostId))
      throw Error("Conversation device unavailable");
    const title = taskName.parse(name);
    const pending = this.store.list().filter((p) => p.taskProject && p.leadWorkspaceId === w.id);
    if (
      pending.length > 1 ||
      pending.some(
        (p) => p.archivedAt || p.root !== "" || p.hostId !== w.hostId || this.members(p.id).length,
      )
    )
      throw Error("This task already belongs to a project");
    return { workspace: w, title };
  }

  promoteTask(id: string, name: string, root?: string): Project {
    const { workspace: w, title } = this.checkPromoteTask(id, name);
    const trimmedRoot = root?.trim();
    if (w.projectLink) {
      const current = this.require(w.projectLink.projectId);
      if (trimmedRoot) return this.bindFolder(current.id, trimmedRoot);
      return current;
    }
    const pending = this.store.list().filter((p) => p.taskProject && p.leadWorkspaceId === w.id);
    const existing = pending[0];
    if (trimmedRoot) {
      const taken = this.folderOwner(w.hostId, trimmedRoot);
      if (taken) throw new Error(`${trimmedRoot} is already the project "${taken.name}"`);
      w.checkBindFolder(trimmedRoot);
      if (!this.host.loadWorkspace(w)) throw new Error(`History of "${w.name}" could not be read`);
      const project =
        existing ??
        this.store.create(title, trimmedRoot, { hostId: w.hostId, leadWorkspaceId: w.id });
      const prevRoot = project.root;
      const prevTaskProject = project.taskProject;
      const prevName = project.name;
      try {
        project.name = title;
        project.root = trimmedRoot;
        delete project.taskProject;
        this.store.save(project);
        this.issues(project.id);
        w.projectLink = { projectId: project.id, role: "lead" };
        w.bindFolder(trimmedRoot, project.name);
        this.host.saveWorkspaceNow(w);
      } catch (e) {
        w.projectLink = undefined;
        if (existing) {
          project.name = prevName;
          project.root = prevRoot;
          if (prevTaskProject) project.taskProject = true;
          this.store.save(project);
        } else {
          this.removeProject(project.id);
        }
        throw e;
      }
      this.installTools(w);
      this.changed(project.id);
      this.host.workspaceChanged(w);
      return project;
    }
    const project =
      existing ??
      this.store.create(title, "", { taskProject: true, hostId: w.hostId, leadWorkspaceId: w.id });
    try {
      this.store.save(project);
      w.projectLink = { projectId: project.id, role: "lead" };
      this.host.saveWorkspaceNow(w);
    } catch (e) {
      w.projectLink = undefined;
      if (!existing) this.store.remove(project.id);
      throw e;
    }
    this.installTools(w);
    this.changed(project.id);
    this.host.workspaceChanged(w);
    return project;
  }

  private checkBindFolder(projectId: string) {
    const project = this.require(projectId);
    if (!project.taskProject) throw new Error("This project already has a directory");
    if (project.archivedAt) throw new Error("Restore this project before binding a folder");
    const hostId = project.hostId ?? "local";
    const lead = this.taskLead(project);
    if (!lead || lead.isArchived) throw new Error("Project lead is unavailable");
    if (!lead.isQuiet) throw new Error("Wait until the lead is idle before binding a folder");
    const members = this.members(project.id);
    const busy = members.filter((w) => !w.isArchived && !w.isQuiet);
    if (busy.length) {
      throw new Error(
        `Still busy: ${busy.map((w) => `"${w.name}"`).join(", ")}; wait until idle first`,
      );
    }
    return { project, hostId, lead };
  }

  bindFolder(projectId: string, root: string): Project {
    const { project, hostId, lead } = this.checkBindFolder(projectId);
    const trimmedRoot = root.trim();
    if (!trimmedRoot) throw new Error("Directory path is required");
    const taken = this.folderOwner(hostId, trimmedRoot);
    if (taken) throw new Error(`${trimmedRoot} is already the project "${taken.name}"`);
    const members = this.members(project.id);
    const sameHostTasks = members.filter((w) => w.id !== lead.id && w.task && w.hostId === hostId);

    lead.checkBindFolder(trimmedRoot);
    for (const w of sameHostTasks) w.checkBindFolder(trimmedRoot);
    if (!this.host.loadWorkspace(lead))
      throw new Error(`History of "${lead.name}" could not be read`);
    for (const w of sameHostTasks) {
      if (!w.isArchived && !this.host.loadWorkspace(w))
        throw new Error(`History of "${w.name}" could not be read`);
    }

    project.root = trimmedRoot;
    delete project.taskProject;
    this.store.save(project);
    this.issues(project.id);

    lead.bindFolder(trimmedRoot, project.name);
    this.host.saveWorkspaceNow(lead);
    for (const w of sameHostTasks) {
      w.bindFolder(trimmedRoot, project.name);
      this.host.saveWorkspaceNow(w);
    }
    // A folder belongs to one device. Workers elsewhere keep their thread,
    // reporting setting and restricted task tools, even after restoring.
    for (const w of members) this.installTools(w);

    this.changed(project.id);
    this.host.workspaceChanged(lead);
    for (const w of sameHostTasks) this.host.workspaceChanged(w);
    return project;
  }

  private folderOwner(hostId: string, cwd: string) {
    return this.store
      .list()
      .find((p) => projectFolders(p).some((f) => f.hostId === hostId && sameDir(f.path, cwd)));
  }

  projectRootFor(w: Workspace) {
    const project = w.projectLink && this.store.get(w.projectLink.projectId);
    if (!project || w.task) return;
    const match = projectFolders(project)
      .filter((folder) => folder.hostId === w.hostId && insideFolder(folder.path, w.cwd))
      .sort((a, b) => b.path.length - a.path.length)[0];
    return match?.path ?? ((project.hostId ?? "local") === w.hostId ? project.root : undefined);
  }

  // Only the user edits this list. A directory is resolved on its owning
  // device, never created, and never substituted into a running session.
  async editFolder(
    projectId: string,
    hostId: string,
    input: string,
    add: boolean,
    live: () => boolean,
  ) {
    const project = this.targetForWorkspace(projectId);
    const value = typeof input === "string" ? input.trim() : "";
    if (
      typeof hostId !== "string" ||
      !hostId ||
      !value ||
      value.length > 4096 ||
      value.includes("\0")
    )
      throw Error("Choose a device and a directory");
    const before = project.folders;
    const folders = before ?? [];
    if (add) {
      if (folders.length >= 64) throw Error("A project can have up to 64 additional folders");
      const host = this.host.remote?.(hostId);
      const connected = () =>
        this.host.remote?.(hostId) === host &&
        (host
          ? host.connected
          : hostId === "local" &&
            (!this.host.devices ||
              this.host.devices().some((h) => h.id === hostId && h.connected))) &&
        !this.closed &&
        live();
      if (!connected()) throw Error("Select an online device managed by this center");
      const cwd = host
        ? (await host.request<{ cwd: string }>("resolve", { cwd: value })).cwd
        : this.local.resolve(value);
      if (!connected()) throw Error("Device or browser disconnected");
      if (!cwd || typeof cwd !== "string" || cwd.length > 4096 || cwd.includes("\0"))
        throw Error(`Not a directory: ${value}`);
      const owner = this.folderOwner(hostId, cwd);
      if (owner) throw Error(`Folder already belongs to "${owner.name}"`);
      if (this.targetForWorkspace(projectId) !== project || project.folders !== before)
        throw Error("Project folders changed. Review and try again.");
      project.folders = [...folders, { hostId, path: cwd }];
    } else {
      if (this.closed || !live()) throw Error("Browser disconnected");
      const remaining = folders.filter((f) => f.hostId !== hostId || f.path !== value);
      if (remaining.length === folders.length) throw Error("Unknown additional folder");
      if (remaining.length) project.folders = remaining;
      else delete project.folders;
    }
    try {
      this.store.save(project);
    } catch (error) {
      project.folders = before;
      throw error;
    }
    this.changed(project.id);
  }

  // Updates a directory-backed workspace's active working directory (without
  // restarting live CLI sessions or losing --resume context) so Files,
  // Changes, Branch, project_status and send_file reflect where the session
  // is currently working.
  async setWorkingDir(workspaceId: string, pathInput: string, byAgent = false): Promise<string> {
    if (byAgent) checkToolAccess();
    const w = this.host.workspace(workspaceId);
    if (!w || w.isArchived) throw new Error("Workspace unavailable");
    if (w.task) throw new Error("Bind a folder to this conversation first");
    if (w.view?.mode === "standalone")
      throw new Error("This view-only workspace has no working directory");
    if (byAgent && w.projectLink?.isolated)
      throw new Error("Isolated sessions cannot change their working directory");
    const trimmed = pathInput.trim();
    if (!trimmed) throw new Error("Directory path is required");
    const hostId = w.hostId;
    const remote = this.host.remote?.(hostId);
    if (remote && !remote.connected) throw new Error(`Device unavailable: ${hostId}`);
    const resolved = remote
      ? (
          await remote.request<{ cwd: string }>("resolve", {
            cwd: trimmed,
            root: w.cwd || undefined,
          })
        ).cwd
      : this.local.resolve(trimmed, w.cwd || undefined);
    if (byAgent) checkToolAccess();
    const current = this.host.workspace(workspaceId);
    if (!current || current !== w || current.isArchived || current.task)
      throw new Error("Workspace no longer available");
    if (remote && (this.host.remote?.(hostId) !== remote || !remote.connected))
      throw new Error(`Device unavailable: ${hostId}`);
    if (!resolved) throw new Error(`Not a directory: ${trimmed}`);
    const changed = current.setCwd(resolved);
    if (changed) {
      this.host.saveWorkspaceNow(current);
      this.host.workspaceChanged(current);
      this.host.workspaceGitRefresh?.(current);
      return `Working directory set to ${resolved}.`;
    }
    this.host.workspaceGitRefresh?.(current);
    return `Working directory is already ${resolved}.`;
  }

  create(name: string, root: string, model?: string, hostId = "local"): Project {
    const defaults = this.defaultModel(hostId);
    model ??= defaults.model;
    if (!this.workerModels(hostId).includes(model)) {
      throw new Error(`Unknown model for a lead: ${model}`);
    }
    const taken = this.folderOwner(hostId, root);
    if (taken) throw new Error(`${root} is already the project "${taken.name}"`);
    const project = this.store.create(name, root);
    project.hostId = hostId;
    let lead: Workspace | undefined;
    try {
      lead = this.host.createWorkspace(
        `${name} · lead`,
        root,
        {
          projectId: project.id,
          role: "lead",
        },
        hostId,
      );
      project.leadWorkspaceId = lead.id;
      this.store.save(project);
      this.issues(project.id);
      const preset = AGENT_PRESETS[0];
      const effort = model === defaults.model ? defaults.effort : undefined;
      this.host.addAgent(lead, "Lead", model, preset.avatar, preset.color, effort);
      this.changed(project.id);
    } catch (e) {
      try {
        if (lead) this.host.removeWorkspace(lead.id);
      } finally {
        this.removeProject(project.id);
      }
      throw e;
    }
    return project;
  }

  // Resolves an existing folder-backed project that a user explicitly chose
  // to add a workspace to (never silently creates a second project).
  targetForWorkspace(projectId: string): Project {
    const project = this.require(projectId);
    if (project.taskProject) throw new Error("Bind a folder to this project first");
    if (project.archivedAt) throw new Error("Restore this project first");
    return project;
  }

  // Every folder is part of a project, the one of its repository (a git
  // worktree's is the checkout it was added to); the first workspace there
  // brings the project and its lead into being, named `name` or after the
  // folder. The lead runs nothing until it is written to.
  ensureFor(cwd: string, name?: string, hostId = "local", resolved?: string): Project {
    const root = resolved ?? this.local.repositoryRoot(cwd);
    const project =
      this.folderOwner(hostId, cwd) ??
      this.folderOwner(hostId, root) ??
      this.create(name?.trim() || path.win32.basename(root) || root, root, undefined, hostId);
    // Work there again brings an archived project back.
    if (project.archivedAt) this.setArchived(project.id, false);
    return project;
  }

  // Every workspace is a session of its folder's project: those from before
  // projects join theirs (made for them if need be) as archived or live
  // sessions, as they are. A project made only for archived ones starts
  // archived itself.
  adoptAll(): void {
    const byRoot = new Map<string, Workspace[]>();
    const roots = new Map<string, string>();
    for (const w of this.host.workspaces()) {
      if (w.projectLink) {
        this.reconcileRestored(w);
        continue;
      }
      if (w.task || this.host.remote?.(w.hostId)) continue;
      let root = roots.get(w.cwd);
      if (root === undefined) roots.set(w.cwd, (root = this.local.repositoryRoot(w.cwd)));
      const key = JSON.stringify([w.hostId, root]);
      byRoot.set(key, [...(byRoot.get(key) ?? []), w]);
    }
    for (const [, list] of byRoot) {
      const hostId = list[0].hostId;
      const root = roots.get(list[0].cwd)!;
      let project = this.folderOwner(hostId, root);
      if (!project) {
        project = this.create(path.basename(root) || root, root, undefined, hostId);
        if (list.every((w) => w.isArchived)) this.setArchived(project.id, true);
      }
      for (const w of list) {
        w.projectLink = { projectId: project.id, role: "worker", unreported: true };
        this.installTools(w);
        this.host.saveWorkspaceNow(w);
      }
      this.changed(project.id);
    }
  }

  reconcileRestored(w: Workspace): void {
    const link = w.projectLink;
    if (!link) return;
    const deleted = this.store.isDeleted?.(link.projectId);
    if (!deleted && !link.unreported) return;
    if (!w.messagesLoaded && !w.isArchived) return;
    if (deleted) {
      w.projectLink = undefined;
      this.installTools(w);
    }
    const changed = this.dropLeadWork(w);
    if (!deleted && !changed) return;
    try {
      this.host.saveWorkspaceNow(w);
    } catch (error) {
      console.error(`[projects] ${w.id}: could not save reconciled workspace`, error);
    }
    if (deleted) this.host.workspaceChanged(w);
  }

  // A project is archived with its sessions, none of which may be busy, and
  // comes back with its lead; its workers stay archived until opened.
  setArchived(id: string, archived: boolean): void {
    const project = this.require(id);
    const live = this.members(id).filter((w) => !w.isArchived);
    const busy = live.filter((w) => !w.isIdle);
    if (archived && busy.length) {
      throw new Error(`Still busy: ${busy.map((w) => `"${w.name}"`).join(", ")}; stop them first`);
    }
    project.archivedAt = archived ? Date.now() : null;
    this.store.save(project);
    const lead = this.leadOf(id);
    if (archived) for (const w of live) this.host.archiveWorkspace(w);
    else if (lead?.isArchived) this.host.restoreWorkspace(lead);
    this.changed(id);
    for (const w of this.members(id)) this.showAwaiting(w);
  }

  // At startup: an archived project keeps none of its idle sessions live.
  archiveShelved(): void {
    for (const project of this.store.list()) {
      if (!project.archivedAt) continue;
      for (const w of this.members(project.id)) {
        if (!w.isArchived) this.host.archiveWorkspace(w);
      }
    }
  }

  // An unarchived session: one of an archived project brings the project
  // back; a workspace from before projects joins its folder's.
  restored(w: Workspace): void {
    if (w.projectLink) {
      const id = w.projectLink.projectId;
      if (this.store.get(id)?.archivedAt) this.setArchived(id, false);
      return;
    }
    if (w.task || this.host.remote?.(w.hostId)) return;
    const project = this.ensureFor(w.cwd, undefined, w.hostId);
    w.projectLink = { projectId: project.id, role: "worker", unreported: true };
    this.installTools(w);
    this.host.saveWorkspaceNow(w);
    this.host.workspaceChanged(w);
  }

  rename(id: string, name: string): void {
    const project = this.require(id);
    const trimmed = name.trim();
    if (!trimmed) throw new Error("A project needs a name");
    project.name = trimmed;
    this.store.save(project);
    const lead = this.leadOf(id);
    if (lead && !lead.task) {
      lead.name = `${trimmed} · lead`;
      this.host.saveWorkspaceNow(lead);
      this.host.workspaceChanged(lead);
    }
    // The tools' instructions carry the name.
    for (const w of this.members(id)) {
      this.installTools(w);
    }
    this.changed(id);
  }

  delete(id: string): void {
    const project = this.require(id);
    this.host.checkProjectMembership?.(id);
    const members = this.members(id);
    const leads = members.filter((w) => w.projectLink?.role === "lead");
    if (leads.length !== 1 || leads[0].id !== project.leadWorkspaceId)
      throw Error(`Cannot determine the lead of project ${id}`);
    for (const w of members) {
      if (w.projectLink?.role === "worker") this.requireWorkerHistory(w);
    }
    if (project.taskProject)
      members.sort(
        (a, b) =>
          Number(a.id === project.leadWorkspaceId) - Number(b.id === project.leadWorkspaceId),
      );
    for (const w of members) {
      if (!w.task && w.projectLink?.role === "lead") {
        this.host.removeWorkspace(w.id);
        continue;
      }
      w.projectLink = undefined;
      w.view = undefined;
      this.host.plugins?.forgetWorkspace(w.id);
      for (const a of w.agents.values()) {
        a.session.setPluginScope?.();
        a.revokeSearch?.();
        a.session.setPanelTools?.(null);
      }
      this.dropLeadWork(w);
      this.host.saveWorkspaceNow(w);
      this.host.workspaceChanged(w);
    }
    this.removeProject(id);
    this.host.broadcast({ type: "project_deleted", projectId: id });
  }

  private removeProject(id: string): void {
    this.boards.get(id)?.close();
    this.boards.delete(id);
    this.issueStores.get(id)?.close();
    this.issueStores.delete(id);
    this.store.remove(id);
    this.host.plugins?.forgetProject(id);
  }

  // A worker session is being deleted: the objectives stop pointing at it,
  // and what it was doing goes back to todo. Never fails the delete itself.
  forget(workspace: Workspace): void {
    const id = workspace.projectLink?.projectId;
    if (!id || !this.store.get(id)) return;
    this.rewrite(
      id,
      (o) => o.sessions.includes(workspace.id) || o.tasks.some((t) => t.session === workspace.id),
      (o) => ({
        ...o,
        sessions: o.sessions.filter((s) => s !== workspace.id),
        tasks: o.tasks.map((t) =>
          t.session === workspace.id
            ? { ...t, session: undefined, state: t.state === "doing" ? ("todo" as const) : t.state }
            : t,
        ),
      }),
    );
  }

  // Applies `change` to every objective on the board `match` picks, each
  // read fresh from disk right before it is written; one that fails is
  // logged and skipped. Returns the ids written.
  private rewrite(
    projectId: string,
    match: (o: Objective) => boolean,
    change: (o: Objective) => Objective,
  ): string[] {
    const board = this.board(projectId);
    const written: string[] = [];
    for (const listed of this.objectives(projectId)) {
      if (listed.archived || !match(listed)) continue;
      try {
        const fresh = board.get(listed.id);
        if (!fresh || fresh.archived || !match(fresh)) continue;
        board.write({ ...change(fresh), updatedAt: Date.now() });
        written.push(fresh.id);
      } catch (e) {
        console.error(`[projects] ${listed.id}: not updated`, e);
      }
    }
    if (written.length) this.changed(projectId);
    return written;
  }

  // The project's objectives, watched so hand edits reach the board too.
  private board(id: string): ObjectiveStorage {
    let board = this.boards.get(id);
    if (!board) {
      if (this.closed) throw new Error("The server is shutting down");
      // A tool that awaited while its project was deleted must not bring
      // the project's folder back.
      this.require(id);
      board = this.store.board(id);
      try {
        board.watch(() => this.changed(id));
      } catch (error) {
        board.close();
        throw error;
      }
      this.boards.set(id, board);
    }
    return board;
  }

  // The project's issues, watched like its objectives; they go to the
  // clients in messages of their own.
  private issues(id: string): IssueStorage {
    let issues = this.issueStores.get(id);
    if (!issues) {
      if (this.closed) throw new Error("The server is shutting down");
      this.require(id);
      issues = this.store.issues(id);
      try {
        issues.watch(() => this.issuesChanged(id));
      } catch (error) {
        issues.close();
        throw error;
      }
      this.issueStores.set(id, issues);
    }
    return issues;
  }

  private issueBoard(id: string): IssueBoard {
    this.require(id);
    return new IssueBoard(this.issues(id), () => this.objectives(id));
  }

  // When a text is written, and the commit of its writer's folder: a
  // worker's, or the repository for the lead.
  private async stamp(projectId: string, sessionId?: string): Promise<Stamp> {
    const root = this.require(projectId).root;
    const w = sessionId ? this.host.workspace(sessionId) : undefined;
    if (!root) return { at: Date.now() };
    const cwd = w?.cwd ?? root;
    const remote = this.host.remote?.(w?.hostId ?? this.require(projectId).hostId);
    const commit = remote
      ? await remote.request<string>("head", { cwd }).catch(() => undefined)
      : await this.local.gitHead(cwd);
    return { at: Date.now(), ...(commit && { commit }) };
  }

  // How old texts are, "" for one that does not say: how long ago it was
  // written, and how many commits the repository's checkout has had since
  // its commit (`commits`: the ones to be shown).
  private async ages(
    projectId: string,
    commits: Array<string | undefined>,
  ): Promise<(at?: number, commit?: string) => string> {
    const root = this.require(projectId).root;
    const remote = this.host.remote?.(this.require(projectId).hostId);
    const since = new Map<string, number | undefined>();
    const wanted = [...new Set(commits.filter((c): c is string => !!c))].slice(0, AGES_COUNTED);
    await Promise.all(
      wanted.map(async (c) =>
        since.set(
          c,
          remote
            ? await remote.request<number>("since", { cwd: root, commit: c }).catch(() => undefined)
            : await this.local.gitCommitsSince(root, c),
        ),
      ),
    );
    const day = (t: number) => Math.floor(t / 86_400_000);
    const today = day(Date.now());
    return (at, commit) => {
      if (at === undefined) return "";
      const days = today - day(at);
      const ago = days <= 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`;
      const when = `${ago} (${new Date(at).toISOString().slice(0, 10)}, UTC)`;
      if (!commit) return when;
      const n = since.get(commit);
      if (n === undefined) return `${when} at ${commit}`;
      return `${when} at ${commit}, ${n} commit${n === 1 ? "" : "s"} since`;
    };
  }

  // The clients hear of it even when a write failed halfway.
  private changingIssues(id: string, change: (board: IssueBoard) => string): string {
    const board = this.issueBoard(id);
    try {
      return change(board);
    } finally {
      this.issuesChanged(id);
    }
  }

  private issuesChanged(id: string): void {
    if (!this.store.get(id)) return;
    this.host.broadcast({ type: "project_issues", projectId: id, modules: this.issues(id).list() });
  }

  private objectives(id: string): Objective[] {
    return this.board(id)
      .list()
      .filter((o): o is Objective => !("error" in o));
  }

  private objective(projectId: string, id: string): Objective {
    checkId(id);
    const o = this.board(projectId).get(id);
    if (!o) throw new Error(`No objective ${id}`);
    return o;
  }

  // The archive is read and deleted, never written.
  private saveObjective(projectId: string, o: Objective): void {
    if (o.archived) throw new Error(`${o.id} is in the archive: read-only`);
    this.board(projectId).write({ ...o, updatedAt: Date.now() });
    this.changed(projectId);
  }

  // What a lead may start workers on, its default first.
  private workerModels(id?: string): string[] {
    const first = this.defaultModel(id).model;
    return [
      ...(first ? [first] : []),
      ...panelModels(this.modelsFor(id)).filter((m) => m !== first),
    ];
  }

  installTools(w: Workspace, agentId?: string, search?: PanelTool) {
    if (!search && w.task)
      for (const [id, entry] of w.agents) if (!agentId || id === agentId) entry.revokeSearch?.();
    let tools = this.toolsFor(w);
    if (search && w.task && agentId) {
      tools = {
        ...tools,
        instructions:
          (tools?.instructions ?? "") +
          " You have one user-approved search this turn. Call find_files once for the requested name. Distinguish offline and incomplete results from no matches.",
        tools: [...(tools?.tools ?? []), search],
      };
    }
    if (!tools && ![...w.agents.values()].some((entry) => entry.surface)) {
      if (agentId) w.agents.get(agentId)?.session.setPanelTools?.(null);
      return;
    }
    const local = !this.host.remote?.(w.hostId);
    for (const [id, entry] of w.agents) {
      if (agentId !== undefined && agentId !== id) continue;
      const base = tools;
      const surface = entry.surface;
      if (!base && !surface) {
        entry.session.setPanelTools?.(null);
        continue;
      }
      const assigned: PanelToolset = surface
        ? {
            ...base,
            instructions: base?.instructions ?? "",
            tools: [...(base?.tools ?? []), surface.tool],
          }
        : base!;
      entry.session.setPanelTools?.({
        ...assigned,
        tools: bindAgentTools(
          { projects: this, host: this.host, workspace: w, agentId: id, local },
          assigned.tools,
        ),
      });
    }
  }

  // The tools a project workspace's agents get: the lead's or a worker's.
  toolsFor(workspace: Workspace): PanelToolset | null {
    const link = workspace.projectLink;
    const project = link && this.store.get(link.projectId);
    const plugins = this.host.plugins;
    const scope =
      plugins &&
      project?.root &&
      workspace.hostId === (project.hostId ?? "local") &&
      !workspace.task
        ? plugins.scope(project)
        : undefined;
    for (const entry of workspace.agents.values()) entry.session.setPluginScope?.(scope);
    if (!link || !project) return null;
    if (!workspace.task && project.taskProject) return null;
    const tools =
      link.role === "lead"
        ? leadToolset(
            this.api,
            project,
            this.store.notesDir(project.id),
            this.workerModels(workspace.hostId),
          )
        : workerToolset(
            this.api,
            workspace.id,
            project,
            this.store.notesDir(project.id),
            link.isolated === true,
            link.unreported === true,
          );
    if (workspace.task) {
      const lead = link.role === "lead";
      if (!project.taskProject && (lead || workspace.hostId === (project.hostId ?? "local")))
        return null;
      const currentLead = () => {
        const leader = this.leadOf(project.id);
        return leader?.projectLink?.projectId === project.id &&
          leader.projectLink.role === "lead" &&
          !!leader.task === !!project.taskProject
          ? leader
          : undefined;
      };
      const taskLead = currentLead();
      if (!taskLead || (lead && taskLead !== workspace)) return null;
      return restrictedProjectTools(tools, {
        name: project.name,
        check: () => {
          checkToolAccess();
          if (
            workspace.projectLink !== link ||
            this.host.workspace(workspace.id) !== workspace ||
            !workspace.task ||
            workspace.isArchived ||
            this.store.get(project.id) !== project ||
            currentLead() !== taskLead ||
            project.archivedAt
          )
            throw Error("Task permissions changed");
        },
        notes: link.isolated ? undefined : this.store.notes(project.id, !link.unreported),
        list: () =>
          JSON.stringify(
            this.workers(project.id)
              .filter((w) => w.task && !w.projectLink?.unreported)
              .map((w) => ({
                id: w.id,
                name: w.name,
                state: sessionState(w),
                device: this.host.deviceAlias?.(w.hostId) ?? w.hostId,
              })),
          ),
        devices: () =>
          JSON.stringify(
            this.taskDevices().map(({ id, label }) => ({
              id: this.host.deviceAlias?.(id) ?? id,
              label,
              ...(id === workspace.hostId && { own: true }),
            })),
          ),
        start: lead
          ? (name, prompt, device) => {
              const hostId = device
                ? (this.host.resolveDevice?.(device) ?? device)
                : workspace.hostId;
              let model = workspace.resolveAgent()?.info.model;
              if (this.codexOnly(hostId) && !this.workerModels(hostId).includes(model ?? ""))
                model = this.defaultModel(hostId).model;
              const worker = this.createTask({ name, hostId, model, projectId: project.id }, true);
              this.spaceStart(worker);
              this.deliver(worker, prompt, ...this.fromLead(project.id, prompt));
              return "Started task " + worker.id;
            }
          : undefined,
      });
    }
    if (!link.isolated && !link.unreported) {
      tools.tools.push(
        sendFileTool((id, file) => this.sendFile(workspace, link, project, id, file)),
        listDeviceDirTool((hostId, dirPath) =>
          this.listDeviceDir(
            workspace,
            link,
            project,
            this.host.resolveDevice?.(hostId) ?? hostId,
            dirPath,
          ),
        ),
        fetchDeviceFileTool((hostId, filePath) =>
          this.fetchDeviceFile(
            workspace,
            link,
            project,
            this.host.resolveDevice?.(hostId) ?? hostId,
            filePath,
          ),
        ),
      );
    }
    if (!link.isolated && workspace.view?.mode !== "standalone") {
      tools.tools.push(setWorkingDirTool((dir) => this.setWorkingDir(workspace.id, dir, true)));
      if (link.role === "worker") {
        tools.instructions +=
          "\n\nWhen you switch to a different worktree or directory to do your work (for example after creating a git worktree), call set_working_dir so Files, Changes, Branch and project_status track where you are actually working.";
      }
    }
    if (this.host.remote?.(workspace.hostId)) {
      if (!link.isolated || link.unreported) {
        tools.tools.push(this.store.notes(project.id, !link.unreported));
        tools.instructions =
          tools.instructions.replaceAll(
            this.store.notesDir(project.id),
            "the center (use project_notes for all note access)",
          ) + "\nUse project_notes instead of local file tools for shared notes.";
      }
      if (workspace.hostId !== (project.hostId ?? "local"))
        tools.instructions +=
          "\nYour own checkout is " +
          workspace.cwd +
          " on " +
          workspace.hostId +
          ". The project's root is on a different device.";
    }
    if (
      plugins &&
      link.role === "lead" &&
      project.leadWorkspaceId === workspace.id &&
      plugins.supported(project)
    ) {
      for (const [name, { description, shape }] of Object.entries(pluginTools)) {
        if (!isPluginTool(name)) continue;
        tools.tools.push({
          name,
          description,
          shape,
          subagentRefusal: "Only the Project Lead can manage plugins.",
          handler: (args) =>
            plugins.control(project, workspace, name, args, checkToolAccess, (title, view) =>
              this.host.createWorkspace(
                title,
                project.root,
                { projectId: project.id, role: "worker", unreported: true },
                project.hostId ?? "local",
                view,
              ),
            ),
        });
      }
    }
    if (plugins?.canInquire(project, workspace)) {
      tools.tools.push({
        name: "role_inquire",
        description:
          "Submit a structured read-only inquiry to a role declared by this project's plugin.",
        shape: roleInquiry.shape,
        subagentRefusal: "Role inquiries use the assigned workspace's own session.",
        handler: (args) => plugins.inquire(project, workspace, args, checkToolAccess),
      });
    }
    if (this.host.toolDescriptions) {
      for (const tool of tools.tools) {
        const description = this.host.toolDescriptions[tool.name];
        if (description) tool.description = description;
      }
    }
    return tools;
  }

  private async sendFile(
    source: Workspace,
    link: ProjectLink,
    project: Project,
    id: string,
    file: string,
  ) {
    const lead = this.leadOf(project.id);
    const target = id === "lead" ? lead : this.host.workspace(id);
    const recipient = target?.projectLink;
    if (!lead || !target || !recipient || target === source)
      throw Error("File transfer unavailable");

    const member = (w: Workspace, expected: ProjectLink) => {
      const { hostId, cwd } = w;
      const remote = this.host.remote?.(hostId);
      return () =>
        this.host.workspace(w.id) === w &&
        !w.task &&
        w.projectLink === expected &&
        expected.projectId === project.id &&
        !expected.unreported &&
        (w === lead ? expected.role === "lead" : expected.role === "worker") &&
        !w.isArchived &&
        w.agents.size > 0 &&
        w.hostId === hostId &&
        w.cwd === cwd &&
        this.host.remote?.(hostId) === remote &&
        (!remote || remote.connected);
    };
    const senderAllowed = member(source, link);
    const receiverAllowed = member(target, recipient);
    const check = () => {
      checkToolAccess();
      if (
        this.closed ||
        this.store.get(project.id) !== project ||
        project.archivedAt ||
        this.leadOf(project.id) !== lead ||
        lead.isArchived ||
        lead.projectLink?.projectId !== project.id ||
        lead.projectLink.role !== "lead" ||
        link.isolated ||
        recipient.isolated ||
        !senderAllowed() ||
        !receiverAllowed()
      )
        throw Error("File transfer unavailable");
    };
    check();
    if (!this.host.loadWorkspace(target)) throw Error("Recipient unavailable");
    const principal = randomBytes(32).toString("hex");
    const receipt = await copyFile(
      this.host.transferEndpoint(source, principal),
      this.host.transferEndpoint(target, principal),
      file,
      check,
    );
    check();
    if (!this.host.loadWorkspace(target)) throw Error("Recipient unavailable");
    const result = JSON.stringify({
      from: source.id,
      sender: source.name,
      to: target.id,
      ...receipt,
    });
    target.postSystemMessage("File received " + result);
    this.host.persistWorkspace(target);
    return result;
  }

  private assertDeviceToolAccess(
    caller: Workspace,
    link: ProjectLink,
    project: Project,
    lead: Workspace | undefined,
  ) {
    const { hostId, cwd } = caller;
    const remote = this.host.remote?.(hostId);
    return () => {
      checkToolAccess();
      if (
        this.closed ||
        !lead ||
        this.store.get(project.id) !== project ||
        project.archivedAt ||
        this.leadOf(project.id) !== lead ||
        lead.isArchived ||
        lead.projectLink?.projectId !== project.id ||
        lead.projectLink.role !== "lead" ||
        link.isolated ||
        link.unreported ||
        this.host.workspace(caller.id) !== caller ||
        caller.projectLink !== link ||
        link.projectId !== project.id ||
        caller.isArchived ||
        caller.task ||
        caller.agents.size === 0 ||
        caller.hostId !== hostId ||
        caller.cwd !== cwd ||
        this.host.remote?.(hostId) !== remote ||
        (remote && !remote.connected)
      )
        throw Error("Device access unavailable");
    };
  }

  private describeOnlineDevices() {
    const online = (this.host.devices?.() ?? []).filter((h) => h.connected);
    return online.length
      ? online.map((h) => `${this.host.deviceAlias?.(h.id) ?? h.id} (${h.label})`).join(", ")
      : "none online";
  }

  private async listDeviceDir(
    caller: Workspace,
    link: ProjectLink,
    project: Project,
    hostId: string,
    pathInput?: string,
  ): Promise<string> {
    const lead = this.leadOf(project.id);
    const check = this.assertDeviceToolAccess(caller, link, project, lead);
    check();
    const devices = this.host.devices?.();
    const device = devices?.find((h) => h.id === hostId);
    if (devices && (!device || !device.connected)) {
      throw new Error(
        `Device unavailable: ${hostId}. Online devices: ${this.describeOnlineDevices()}.`,
      );
    }
    const targetPath = pathInput?.trim() || "~/";
    let listing: {
      path: string;
      entries: Array<{ name: string; dir: boolean; size?: number }>;
      truncated?: boolean;
    };
    if (this.host.listDeviceDir) {
      listing = await this.host.listDeviceDir(hostId, targetPath);
    } else {
      const remote = this.host.remote?.(hostId);
      if (remote) {
        if (!remote.connected) throw new Error(`Device unavailable: ${hostId}`);
        const { cwd } = await remote.request<{ cwd: string }>("resolve", { cwd: targetPath });
        if (!cwd) throw new Error(`Not a directory: ${targetPath}`);
        const view = await remote.request<{
          kind?: string;
          path?: string;
          entries?: Array<{ name: string; dir: boolean; size?: number }>;
          truncated?: boolean;
        }>("file", { op: "/api/file", cwd, query: { path: "" } });
        if (view?.kind !== "dir" || !Array.isArray(view.entries))
          throw new Error(`Not a directory: ${targetPath}`);
        listing = { path: view.path || cwd, entries: view.entries, truncated: view.truncated };
      } else {
        throw new Error("Device directory browsing is unavailable on this host");
      }
    }
    check();
    const sorted = [...listing.entries].sort(
      (a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name),
    );
    const alias = this.host.deviceAlias?.(hostId) ?? hostId;
    const label = device ? `${alias} (${device.label})` : alias;
    const lines = [`Device ${label} · ${listing.path}`];
    if (sorted.length === 0) {
      lines.push("(empty directory)");
    } else {
      const shown = sorted.slice(0, 200);
      for (const entry of shown) {
        if (entry.dir) lines.push(`[dir]  ${entry.name}/`);
        else {
          const sz = formatDeviceSize(entry.size);
          lines.push(`[file] ${entry.name}${sz ? ` (${sz})` : ""}`);
        }
      }
      if (sorted.length > shown.length || listing.truncated) {
        lines.push(`(truncated — pass a more specific subdirectory path)`);
      }
    }
    return lines.join("\n");
  }

  private async fetchDeviceFile(
    target: Workspace,
    link: ProjectLink,
    project: Project,
    hostId: string,
    filePath: string,
  ): Promise<string> {
    const lead = this.leadOf(project.id);
    const baseCheck = this.assertDeviceToolAccess(target, link, project, lead);
    const sourceRemote = this.host.remote?.(hostId);
    const check = () => {
      baseCheck();
      if (this.host.remote?.(hostId) !== sourceRemote || (sourceRemote && !sourceRemote.connected))
        throw Error("Source device unavailable");
    };
    check();
    const devices = this.host.devices?.();
    const device = devices?.find((h) => h.id === hostId);
    if (devices && (!device || !device.connected)) {
      throw new Error(
        `Device unavailable: ${hostId}. Online devices: ${this.describeOnlineDevices()}.`,
      );
    }
    if (!this.host.deviceTransferEndpoint)
      throw new Error("Direct device file transfer is unavailable on this host");
    const { dir, name } = splitDeviceFilePath(filePath);
    const resolvedDir = sourceRemote
      ? (await sourceRemote.request<{ cwd: string }>("resolve", { cwd: dir })).cwd
      : this.local.resolve(dir);
    check();
    if (!resolvedDir) throw new Error(`Not a directory: ${dir}`);
    const principal = randomBytes(32).toString("hex");
    const receipt = await copyFile(
      this.host.deviceTransferEndpoint(hostId, resolvedDir, target.id, principal),
      this.host.transferEndpoint(target, principal),
      name,
      check,
    );
    check();
    return JSON.stringify({
      fromHost: this.host.deviceAlias?.(hostId) ?? hostId,
      fromPath: devicePath(resolvedDir).join(resolvedDir, name),
      to: target.id,
      ...receipt,
    });
  }

  // The user switches whether a worker session reports to the lead. One
  // that stops loses what the lead had queued for it.
  setReporting(workspaceId: string, reports: boolean): void {
    const w = this.host.workspace(workspaceId);
    const link = w?.projectLink;
    if (!w || link?.role !== "worker")
      throw new Error("Only a project's sessions report to its lead");
    if (!reports === (link.unreported === true)) return;
    if (!reports) {
      this.requireWorkerHistory(w);
      if (w.projectLink !== link) return;
    }
    const { unreported: _, ...rest } = link;
    w.projectLink = reports ? rest : { ...rest, unreported: true };
    // What a running turn already took stays: the switch stops nothing.
    // The board no longer says it works on the lead's tasks.
    if (!reports) {
      this.dropLeadWork(w, false);
      this.forget(w);
    }
    this.installTools(w);
    this.host.saveWorkspaceNow(w);
    this.host.workspaceChanged(w);
    this.changed(link.projectId);
  }

  private requireWorkerHistory(w: Workspace): void {
    if (!w.isArchived && !w.messagesLoaded && !this.host.loadWorkspace(w))
      throw Error(`"${w.name}" cannot be loaded`);
  }

  // A worker's turn ended or its agent went idle: the check waits until it
  // has stayed so for SETTLE_MS.
  workerIdle(w: Workspace): void {
    if (w.projectLink?.role !== "worker") return;
    this.showAwaiting(w);
    this.settleAfter(w, SETTLE_MS);
  }

  // Whether the clients are to show the worker as waiting for the user,
  // noted as what they were all last sent: only for what goes to all of
  // them (see showAllAwaiting for one that connects).
  awaitsUser(w: Workspace): boolean {
    const awaits = this.waits(w);
    if (awaits) this.awaiting.add(w.id);
    else this.awaiting.delete(w.id);
    return awaits;
  }

  // Tells the clients when it changed.
  showAwaiting(w: Workspace): void {
    if (this.waits(w) !== this.awaiting.has(w.id)) this.host.workspaceChanged(w);
  }

  // Before a client that connects gets the list: the others are told first
  // what changed unseen (a stop, an archive), so all hold the same.
  showAllAwaiting(): void {
    for (const w of this.host.workspaces()) {
      if (w.projectLink?.role === "worker") this.showAwaiting(w);
    }
  }

  private waits(w: Workspace): boolean {
    const link = w.projectLink;
    return !!link && !this.store.get(link.projectId)?.archivedAt && awaitsUser(w);
  }

  // After a restart: workers that still owe their lead a word (a turn the
  // restart cut off, a notice that was still waiting) are checked again,
  // spaced out like starts so the leads do not all wake at once.
  recheckWorkers(): void {
    // A check may turn out to have nothing to do. Space the checks without
    // reserving real start slots, which a carry-on will take when it's due.
    const checks = new StartSlots(START_SPACING_MS);
    for (const w of this.host.workspaces()) {
      const link = w.projectLink;
      if (link?.role !== "worker" || link.unreported || w.isArchived) continue;
      const lead = this.leadOf(link.projectId);
      const messages = w.getMessages();
      const owed = w
        .lastDelivered()
        .filter((d) => !d.answered && fromLead(asked(messages, d.input), lead));
      if (!owed.length) continue;
      // A restart can wake the interrupted worker itself or notify its lead.
      // Multiple outstanding turns may do both, so keep those checks global.
      const target = this.shouldCarryOn(owed[0].input, owed[0].stopped) ? w : lead;
      const agent = owed.length === 1 ? target?.resolveAgent() : undefined;
      this.settleAfter(w, checks.take(SETTLE_MS, agent));
    }
  }

  // Worker tasks, messages that wake a worker, queued messages after a
  // restart, reconnects and rate-limit retries share one schedule.
  takeStartSlot(earliest = 0, agent?: AgentEntry | null): number {
    return this.starts.take(earliest, agent);
  }

  private shouldCarryOn(input: Message, stopped: TurnInput["stopped"]): boolean {
    return (
      stopped === "restart" && input.from?.role !== "panel" && this.host.resumeInterrupted !== false
    );
  }

  private settleAfter(w: Workspace, ms: number): void {
    const pending = this.settling.get(w.id);
    if (pending) {
      clearTimeout(pending);
      this.timers.delete(pending);
    }
    const t = this.later(ms, () => {
      this.settling.delete(w.id);
      this.tellIfSilent(w.id);
      this.showAwaiting(w);
    });
    if (t) this.settling.set(w.id, t);
  }

  // A worker the lead sent something went quiet without reporting on it. A
  // turn a restart cut off, the panel tells it to carry on. The lead hears
  // it once, with how the turn ended and the last reply, when it failed or
  // when it answered a later message of the lead's. A task that ended in a
  // question waits for the user, as do the turns the user took over or
  // stopped.
  private tellIfSilent(workspaceId: string): void {
    const w = this.host.workspace(workspaceId);
    const link = w?.projectLink;
    if (!w || link?.role !== "worker" || link.unreported || w.isArchived) return;
    if (!w.messagesLoaded || !w.isQuiet) return;
    const project = this.store.get(link.projectId);
    const lead = this.leadOf(link.projectId);
    if (!project || project.archivedAt || !lead || lead.isArchived) return;
    const messages = w.getMessages();
    const task = taskOf(messages);
    for (const { input: got, replies, stopped, answered, since } of w.lastDelivered()) {
      const input = asked(messages, got);
      if (!fromLead(input, lead) || answered) continue;
      const last = replies[replies.length - 1];
      const failed = last?.status === "error";
      if (since || stopped === "user" || (input.id === task?.id && !stopped && !failed)) {
        w.markAnswered(got.id);
        this.host.persistWorkspace(w);
        continue;
      }
      // Carried on once already: someone has to look at what keeps cutting it.
      if (this.shouldCarryOn(got, stopped)) {
        this.carryOn(w, got);
        continue;
      }
      const error = last?.events?.filter((e) => e.kind === "error").pop();
      const text = replies
        .map((m) =>
          (m.content.endsWith(INTERRUPTED)
            ? m.content.slice(0, -INTERRUPTED.length)
            : m.content
          ).trim(),
        )
        .filter(Boolean)
        .pop();
      const how =
        stopped === "restart"
          ? this.host.resumeInterrupted === false
            ? "the center restarted; check the result before retrying"
            : "a server restart cut it off again after it carried on"
          : failed
            ? `its turn failed: ${oneLine(error?.content ?? "", 500)}`
            : "its turn ended";
      const body = [
        `No report on your message "${oneLine(input.content, 80)}" (${how}).`,
        text ? `Its last reply:\n\n${text.length > 1500 ? `…${text.slice(-1500)}` : text}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      this.deliver(
        lead,
        body,
        { workspaceId: w.id, name: w.name, role: "panel" },
        `[From the panel, about session "${w.name}" (${w.id}). Act on it if there is something to do; no reply to the session is needed.]\n\n${body}`,
      );
      w.markAnswered(got.id);
      this.host.persistWorkspace(w);
    }
  }

  // A turn on what the lead sent that a server restart cut off goes on
  // without the lead, in a start slot of its own; what comes of it counts as
  // the answer to that. Not if the user wrote to the worker meanwhile.
  private carryOn(w: Workspace, cut: { id: string }): void {
    if (this.carrying.has(w.id)) return;
    const delay = this.takeStartSlot(0, w.resolveAgent());
    if (delay === 0) return this.carryOnNow(w, cut);
    this.carrying.add(w.id);
    const t = this.later(delay, () => {
      this.carrying.delete(w.id);
      this.carryOnNow(w, cut);
    });
    if (!t) this.carrying.delete(w.id);
  }

  private carryOnNow(w: Workspace, cut: { id: string }): void {
    const link = w.projectLink;
    if (
      this.host.workspace(w.id) !== w ||
      w.isArchived ||
      !w.isQuiet ||
      link?.role !== "worker" ||
      link.unreported ||
      !this.leadOf(link.projectId)
    )
      return;
    const d = w.lastDelivered().find((x) => x.input.id === cut.id);
    if (!d || d.since || d.answered) return;
    w.markAnswered(cut.id);
    const text = "A server restart cut your turn off. Carry on where you left off.";
    this.deliver(
      w,
      text,
      { workspaceId: w.id, name: w.name, role: "panel" },
      `[From the panel] ${text}`,
    );
  }

  private markAnswered(w: Workspace): void {
    for (const { input } of w.lastDelivered()) {
      if (input.from?.role === "lead" || input.from?.role === "panel") w.markAnswered(input.id);
    }
    this.host.persistWorkspace(w);
  }

  private dropLeadWork(w: Workspace, evenSteered = true): boolean {
    const queued = w.messages.length;
    const retries = [...w.agents.values()].filter((a) => a.retryPending);
    const unanswered = w
      .lastDelivered()
      .some(
        ({ input, answered }) =>
          !answered && (input.from?.role === "lead" || input.from?.role === "panel"),
      );
    this.dropQueuedFromLead(w, evenSteered);
    w.dropLeadRetries();
    if (unanswered) this.markAnswered(w);
    return unanswered || queued !== w.messages.length || retries.some((a) => !a.retryPending);
  }

  // What the lead said that has not run yet (a task still waiting for its
  // start slot, follow-ups queued behind a turn or steered into it unread),
  // and the panel's word to carry on.
  private dropQueuedFromLead(w: Workspace, evenSteered = true): void {
    const queued = w.messages.filter(
      (m) => m.status === "queued" && (m.from?.role === "lead" || m.from?.role === "panel"),
    );
    for (const m of queued) {
      if (w.cancelQueued(m.id, evenSteered)) {
        this.host.broadcast({ type: "message_removed", workspaceId: w.id, messageId: m.id });
      }
    }
  }

  // A throw in a timer would take the server down.
  private later(ms: number, fn: () => void): ReturnType<typeof setTimeout> | undefined {
    if (this.closed) return undefined;
    const t = setTimeout(() => {
      this.timers.delete(t);
      try {
        fn();
      } catch (e) {
        console.error("[projects]", e);
      }
    }, ms);
    this.timers.add(t);
    return t;
  }

  private changed(id: string): void {
    const project = this.store.get(id);
    if (!project) return;
    const objectives = this.board(id).list();
    try {
      this.host.broadcast({ type: "project_updated", project: { ...project, objectives } });
    } catch (error) {
      console.error(`[projects] ${id}: update not broadcast`, error);
    }
  }

  private require(id: string): Project {
    const project = this.store.get(id);
    if (!project) throw new Error(`No project ${id}`);
    return project;
  }

  private members(id: string): Workspace[] {
    return [...this.host.workspaces()].filter((w) => w.projectLink?.projectId === id);
  }

  private workers(id: string): Workspace[] {
    return this.members(id).filter((w) => w.projectLink?.role === "worker");
  }

  private leadOf(id: string): Workspace | undefined {
    const leadId = this.store.get(id)?.leadWorkspaceId;
    return leadId ? this.host.workspace(leadId) : undefined;
  }

  private session(projectId: string, sessionId: string): Workspace {
    const w = this.host.workspace(sessionId);
    if (!w || w.projectLink?.projectId !== projectId || w.projectLink.role !== "worker") {
      throw new Error(`No session ${sessionId} in this project`);
    }
    return w;
  }

  private writer(projectId: string, sessionId?: string) {
    if (!sessionId) return checkToolAccess;
    const w = this.session(projectId, sessionId);
    this.checkReporting(w);
    const link = w.projectLink;
    return () => {
      this.checkReporting(w);
      checkToolAccess();
      if (this.host.workspace(w.id) !== w || w.projectLink !== link)
        throw Error("Project permissions changed during the request");
    };
  }

  private checkReporting(w: Workspace | undefined): void {
    if (w?.projectLink?.unreported) {
      throw new Error(
        "This session does not report to the lead: the user switched that off. Tell the user here instead.",
      );
    }
  }

  // A session the lead may send work to, stop or archive.
  private managed(projectId: string, sessionId: string): Workspace {
    const w = this.session(projectId, sessionId);
    if (w.projectLink?.unreported) {
      throw new Error(
        `"${w.name}" does not report to the lead: it is the user's own session, not yours to message, stop or archive`,
      );
    }
    return w;
  }

  // `text` is what the panel shows, `prompt` what the model reads. Throws
  // when the target cannot take it, so the tool reports the failure.
  private deliver(
    target: Workspace,
    text: string,
    from: MessageOrigin,
    prompt: string,
    delivery: "queue" | "steer" = "queue",
  ): "sent" | "queued" | "steered" | "interrupted" {
    if (target.agents.size === 0) throw new Error(`"${target.name}" has no agent`);
    if (!this.host.restoreWorkspace(target)) throw new Error(`"${target.name}" cannot be loaded`);
    const outcome = target.deliver(text, from, prompt, delivery);
    this.host.persistWorkspace(target);
    return outcome;
  }

  private fromLead(projectId: string, text: string): [MessageOrigin, string] {
    const origin: MessageOrigin = {
      workspaceId: this.leadOf(projectId)?.id ?? "",
      name: "lead",
      role: "lead",
    };
    return [origin, `[From the project lead]\n\n${text}`];
  }

  private async status(projectId: string): Promise<string> {
    const project = this.require(projectId);
    const out = [
      `# ${project.name}`,
      `Repository: ${project.root}`,
      `Notes: ${this.store.notesDir(projectId)}`,
    ];
    if (project.folders?.length) {
      out.push("", "## Project folders");
      for (const folder of projectFolders(project)) {
        const users = this.members(projectId).filter((w) =>
          usesFolder(w, folder.hostId, folder.path),
        );
        out.push(
          `- ${folder.hostId}: ${folder.path}${users.length ? " — in use by " + users.map((w) => w.id).join(", ") : ""}`,
        );
      }
    }
    out.push("", "## Worktrees");
    const sessions = this.workers(projectId).filter((w) => !w.task || !w.projectLink?.unreported);
    const remote = this.host.remote?.(project.hostId);
    for (const h of this.host.devices?.() ?? [])
      out.push(
        "Device " +
          (this.host.deviceAlias?.(h.id) ?? h.id) +
          " (" +
          h.label +
          ") " +
          (h.connected ? "online" : "offline") +
          (h.id === (project.hostId ?? "local") ? " [project]" : ""),
      );
    for (const wt of remote
      ? await remote.request<string[]>("trees", { cwd: project.root }).catch(() => [])
      : await this.local.gitWorktrees(project.root)) {
      const git = remote
        ? await remote.request<GitInfo | null>("git", { cwd: wt }).catch(() => null)
        : await this.local.gitStatus(wt);
      // Which live sessions work there: a worktree no one uses can be reused.
      const users = this.members(projectId).filter((w) =>
        usesFolder(w, project.hostId ?? "local", wt),
      );
      const use = users.length
        ? `in use by ${users
            .map(
              (w) =>
                `${w.id} (${sessionState(w)}${w.projectLink?.unreported ? ", the user's own: not yours to reuse" : ""})`,
            )
            .join(", ")}`
        : "free";
      out.push(
        git
          ? `- ${wt} — ${git.branch ?? "detached"}, ${git.dirty} uncommitted, ahead ${git.ahead}, behind ${git.behind}; ${use}`
          : `- ${wt}; ${use}`,
      );
    }
    out.push("", "## Sessions");
    if (sessions.length === 0) out.push("(none)");
    for (const w of sessions) {
      // Joining a directory project does not expose a remote task's private
      // transcript. Only its explicit reports and current state are shared.
      if (w.task) {
        out.push(`- ${w.id} "${w.name}" on ${w.hostId} — task, ${sessionState(w)}`);
        continue;
      }
      const last = w.messagesLoaded
        ? [...w.getMessages()].reverse().find((m) => m.kind === "agent")
        : this.host.lastReply?.(w);
      const cut = last && (last.status === "error" || last.content.endsWith(INTERRUPTED));
      const state = `${sessionState(w)}${cut ? ", its last turn did not finish" : ""}`;
      const excerpt = last ? ` — last reply: ${oneLine(last.content, 160)}` : "";
      const own = w.projectLink?.unreported ? " (the user's own: does not report to you)" : "";
      out.push(`- ${w.id} "${w.name}"${own} on ${w.hostId} in ${w.cwd} — ${state}${excerpt}`);
    }
    out.push("", "## Active objectives", this.listObjectives(projectId, { status: "active" }));
    out.push("", "## Issues", this.issueBoard(projectId).summary());
    out.push("", "## Size", await this.size(projectId));
    return out.join("\n");
  }

  // How much the board and the notes hold: what every agent reading them
  // reads.
  private async size(projectId: string): Promise<string> {
    const { board, archive } = this.board(projectId).sizes();
    const issues = this.issues(projectId).size();
    const notes = await this.store.notesSize(projectId);
    const kb = (n: number) => `${Math.ceil(n / 1024)} KB`;
    const files = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
    return [
      `- objectives: ${files(board.files, "file")}, ${kb(board.bytes)}` +
        (archive.files ? `; archive: ${files(archive.files, "file")}, ${kb(archive.bytes)}` : ""),
      `- issues: ${files(issues.files, "module")}, ${kb(issues.bytes)}`,
      `- notes: ${files(notes.files, "file")}, ${kb(notes.bytes)}`,
    ].join("\n");
  }

  private async startSession(projectId: string, a: StartSessionArgs): Promise<string> {
    const project = this.require(projectId);
    const hostId = a.hostId
      ? (this.host.resolveDevice?.(a.hostId) ?? a.hostId)
      : (project.hostId ?? "local");
    const same = hostId === (project.hostId ?? "local");
    const rawCwd = a.cwd.trim();
    if (!rawCwd) throw new Error("cwd is required");
    if (!same && (!isExplicitRemotePath(rawCwd) || isBareRootOrHome(rawCwd))) {
      throw new Error(
        `Refusing vague cwd "${rawCwd}" on device ${hostId}. Call list_device_dir(host_id="${hostId}") first and pass a concrete absolute directory path.`,
      );
    }
    if (same && isBareRootOrHome(rawCwd) && rawCwd !== "." && !sameDir(project.root, rawCwd)) {
      throw new Error(
        `Refusing root/home cwd "${rawCwd}" for project "${project.name}". Pass ${project.root}, a worktree, or a verified subdirectory.`,
      );
    }
    if (this.host.devices && !this.host.devices().some((h) => h.id === hostId && h.connected))
      throw Error("Device unavailable: " + hostId);
    const remote = this.host.remote?.(hostId);
    const lead = this.leadOf(projectId);
    const cwd = remote
      ? (
          await remote.request<{ cwd: string }>("resolve", {
            cwd: rawCwd,
            root: same ? project.root : undefined,
          })
        ).cwd
      : this.local.resolve(rawCwd, same ? project.root : undefined);
    if (remote) {
      checkToolAccess();
      const current = this.require(projectId);
      if (
        current !== project ||
        current.archivedAt ||
        !lead ||
        lead.isArchived ||
        this.leadOf(projectId) !== lead
      )
        throw Error("Project or lead no longer available");
      if (this.host.remote?.(hostId) !== remote || !remote.connected)
        throw Error("Device unavailable: " + hostId);
    }
    if (!cwd) {
      throw new Error(
        `Not a directory: ${a.cwd}. Create it first (a worktree: git -C ${project.root} worktree add <path> -b <branch>).`,
      );
    }
    const models = this.workerModels(hostId);
    if (a.model && !models.includes(a.model)) {
      throw new Error(`Unknown model ${a.model}; one of: ${models.join(", ")}`);
    }
    const defaults = this.defaultModel(hostId);
    const model = a.model ?? defaults.model;
    const levels = effortLevelsForModel(model, this.modelsFor(hostId));
    if (a.effort && !levels.includes(a.effort)) {
      throw new Error(
        levels.length
          ? `${model} has no effort ${a.effort}; one of: ${levels.join(", ")}`
          : `${model} takes no effort level`,
      );
    }
    const objective = a.objectiveId ? this.objective(projectId, a.objectiveId) : undefined;
    if (objective?.archived) throw new Error(`${objective.id} is in the archive: read-only`);
    if (objective?.status === "dropped") {
      throw new Error(`${objective.id} is dropped: make it active first`);
    }
    if (a.taskId && !objective) throw new Error("task_id needs objective_id");
    if (a.taskId && !objective!.tasks.some((t) => t.id === a.taskId)) {
      throw new Error(`No task ${a.taskId} in ${objective!.id}`);
    }

    const effort = a.effort ?? (model === defaults.model ? defaults.effort : undefined);
    const preset = AGENT_PRESETS[this.workers(projectId).length % AGENT_PRESETS.length];
    const w = this.host.createWorkspace(
      a.title,
      cwd,
      {
        projectId,
        role: "worker",
        ...(a.isolated && { isolated: true }),
      },
      hostId,
    );
    let delay = 0;
    try {
      this.host.addAgent(w, preset.name, model, preset.avatar, preset.color, effort);
      if (objective) {
        this.saveObjective(projectId, {
          ...objective,
          sessions: [...objective.sessions, w.id],
          tasks: objective.tasks.map((t) =>
            t.id === a.taskId
              ? { ...t, session: w.id, state: t.state === "todo" ? ("doing" as const) : t.state }
              : t,
          ),
        });
      }
      delay = this.spaceStart(w);
      this.deliver(w, a.task, ...this.fromLead(projectId, a.task));
    } catch (e) {
      this.host.removeWorkspace(w.id);
      throw e;
    }
    const active = this.members(projectId).filter(
      (other) => other !== w && usesFolder(other, hostId, cwd) && !other.isIdle,
    );
    let reply = `Started session ${w.id} ("${a.title}") in ${cwd} on ${model}.`;
    if (delay)
      reply += ` Its task goes out in ${Math.ceil(delay / 1000)} s: starts are spaced out.`;
    if (active.length) {
      const ids = active.map((other) => other.id).join(", ");
      reply += ` Concurrent edits may conflict with other sessions active in this folder (${ids}).`;
    }
    return reply;
  }

  // A lead's message that starts a worker's turn goes out spaced from the
  // others: it waits as a queued message (saved, shown, ahead of any
  // follow-up) behind a pause on the worker's agent; after a restart the
  // server's spaced dequeue sends it. Returns the wait.
  private spaceStart(w: Workspace): number {
    const agent = w.resolveAgent();
    const now = Date.now();
    const waits =
      !agent ||
      agent.session.isRunning ||
      agent.retryPending ||
      (agent.pausedUntil !== undefined && now < agent.pausedUntil) ||
      w.messages.some((m) => m.status === "queued" && m.queuedFor === agent.info.id);
    if (waits) return 0;
    const delay = this.takeStartSlot(0, agent);
    if (delay > 0) {
      const agentId = agent.info.id;
      w.pauseAgent(agentId, now + delay);
      this.later(delay, () => {
        if (this.host.workspace(w.id) === w) w.endPause(agentId);
      });
    }
    return delay;
  }

  // Any session, by its id: one is only known from a search or a message.
  private readable(sessionId: string): Workspace {
    const w = this.host.workspace(sessionId);
    if (!w || w.task) throw new Error(`No session ${sessionId}`);
    return w;
  }

  // Archived sessions that belong to no project, in the project's folders
  // (the repository, folders in it, its worktrees).
  private async history(projectId: string): Promise<Workspace[]> {
    const project = this.require(projectId);
    const remote = this.host.remote?.(project.hostId);
    const roots = remote
      ? await remote.request<string[]>("trees", { cwd: project.root }).catch(() => [project.root])
      : await this.local.gitWorktrees(project.root);
    const inside = (cwd: string) => roots.some((r) => insideFolder(r, cwd));
    return [...this.host.workspaces()].filter(
      (w) =>
        w.isArchived &&
        !w.task &&
        !w.projectLink &&
        w.hostId === (project.hostId ?? "local") &&
        inside(w.cwd),
    );
  }

  // The project a history tool reads: its own, another by name or id, or
  // none for every session ("*").
  private target(projectId: string, project?: string): Project | null {
    if (project === undefined) return this.require(projectId);
    if (project === "*") return null;
    const all = this.store.list().filter((p) => !p.taskProject);
    const byId = all.find((p) => p.id === project);
    if (byId) return byId;
    const named = all.filter((p) => p.name.toLowerCase() === project.toLowerCase());
    if (named.length === 1) return named[0];
    const list = all.map((p) => `${p.id} "${p.name}"`).join(", ");
    throw new Error(
      named.length
        ? `"${project}" names ${named.length} projects; give the id: ${list}`
        : `No project "${project}": ${list}`,
    );
  }

  // What the history tools reach: a project's sessions, its lead's included,
  // and the archived ones of no project in its folders; or every session.
  private async scope(projectId: string, project?: string, session?: string) {
    if (session) return [this.readable(session)];
    const target = this.target(projectId, project);
    const sessions = target
      ? [...new Set([...this.members(target.id), ...(await this.history(target.id))])]
      : [...this.host.workspaces()];
    return sessions.filter((w) => !w.task).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }

  private async searchHistory(projectId: string, a: HistorySearch): Promise<string> {
    const base = this.target(projectId, a.project) ?? this.require(projectId);
    const folder = a.folder && devicePath(base.root).resolve(base.root, a.folder);
    const sessions = (await this.scope(projectId, a.project, a.session)).filter(
      (w) => !folder || (w.hostId === (base.hostId ?? "local") && insideFolder(folder, w.cwd)),
    );
    const names = new Map(sessions.map((w) => [w.id, w.name]));
    const kinds: EntryKind[] =
      a.in ?? (a.call ? ["tool_output"] : a.tool ? ["tool_call", "tool_output"] : ["said"]);
    const terms = queryTerms(a.query ?? "");
    const result = await this.host.history.search({
      terms,
      regex: a.regex,
      caseSensitive: a.caseSensitive,
      kinds,
      tool: a.tool,
      call: a.call,
      sessions: sessions.map((w) => w.id),
      message: a.message,
      since: a.since,
      until: a.until,
      depth: a.level,
      limit: a.limit,
      offset: a.offset,
      lines: a.lines,
      context: a.context,
    });
    const listed = terms.length === 0 && !a.regex;
    const out = result.hits.map((h) => {
      const lines: string[] = [];
      let last = -1;
      for (const l of h.lines) {
        if (a.context && last >= 0 && l.n > last + 1) lines.push("  --");
        lines.push(`  ${l.n}${l.match || listed ? ":" : "-"} ${l.text}`);
        last = l.n;
      }
      const call = h.call ? ` · output of #${h.call.entry}: ${oneLine(h.call.head, 100)}` : "";
      const more = h.moreLines
        ? [`  (+${h.moreLines} more ${listed ? "lines" : "matching lines"})`]
        : [];
      return [`- ${entryHeader(h, names.get(h.session))}${call}`, ...lines, ...more].join("\n");
    });
    if (result.more) out.push(`(more: offset ${a.offset + a.limit})`);
    if (out.length === 0) {
      out.push(`(nothing matches in ${kinds.join(", ")})`);
      const elsewhere = Object.entries(result.elsewhere ?? {});
      if (elsewhere.length) {
        out.push(
          `(it does in ${elsewhere.map(([k, n]) => `${n} ${k}`).join(", ")} entries: ask with in)`,
        );
      }
      if (result.tools) {
        out.push(`(the tools used there: ${result.tools.join(", ") || "none"})`);
      }
    }
    if (result.pending) {
      out.push(`(the index is catching up: ${result.pending} messages are not searchable yet)`);
    }
    return out.join("\n");
  }

  private async readEntry(
    projectId: string,
    entry: number,
    from: number,
    count: number,
    fromChar: number,
  ): Promise<string> {
    const e = await this.host.history.read(entry, from, count, fromChar);
    if (!e) throw new Error(`No entry #${entry}`);
    const w = this.readable(e.session);
    if (e.lines.length === 0) return `#${e.entry} has ${e.lineCount} lines`;
    const out: string[] = [];
    let size = 0;
    let n = e.from;
    for (const [i, line] of e.lines.entries()) {
      const offset = i === 0 ? fromChar : 0;
      const piece =
        line.length > LINE_CAP
          ? `${line.slice(0, LINE_CAP)}…(the line goes on: from_line ${n} from_char ${offset + LINE_CAP})`
          : line;
      if (out.length && size + piece.length > OUTPUT_CAP) break;
      out.push(`${n}: ${piece}`);
      size += piece.length;
      n++;
    }
    const last = n - 1;
    return [
      `${entryHeader(e, w.name)} — lines ${e.from}–${last} of ${e.lineCount}`,
      ...out,
      ...(last < e.lineCount ? [`(more: from_line ${last + 1})`] : []),
    ].join("\n");
  }

  private async readSession(
    projectId: string,
    sessionId: string,
    count: number,
    around?: string,
    tools = false,
    start = false,
  ): Promise<string> {
    const w = this.readable(sessionId);
    if (!this.host.loadWorkspace(w)) throw new Error(`"${w.name}" cannot be loaded`);
    const agents = new Map([...w.agents.values()].map((a) => [a.info.id, a.info.name]));
    const shown: Message[] = [];
    let total = 0,
      at = 0;
    for (const msg of this.host.messages?.(w) ?? w.getMessages()) {
      if (msg.kind === "system") continue;
      total++;
      if (around) {
        if (!at && msg.id === around) at = total;
        if (!at && shown.length === 5) shown.shift();
        if (!at || total <= at + 5) shown.push(msg);
      } else if (!start || total <= count) {
        shown.push(msg);
        if (shown.length > count) shown.shift();
      }
    }
    if (around && !at) throw new Error(`No message ${around} in "${w.name}"`);
    const out = [
      `Session ${w.id} "${w.name}" in ${w.cwd} — ${w.isArchived ? "archived" : sessionState(w)} · ${total} messages`,
    ];
    const entries = new Map<string, Array<EntryInfo & { head: string }>>();
    for (const e of await this.host.history.entries(
      w.id,
      shown.map((m) => m.id),
    )) {
      const list = entries.get(e.message) ?? [];
      list.push(e);
      entries.set(e.message, list);
    }
    for (const m of shown) {
      const who = m.from
        ? originLabel(m.from)
        : m.kind === "user"
          ? "user"
          : (agents.get(m.agentId ?? "") ?? "agent");
      const calls = (m.events ?? []).filter((e) => e.kind === "tool_use").length;
      const list = entries.get(m.id);
      const said = list?.find((e) => e.kind === "said" && e.depth === 0);
      out.push(
        "",
        `--- ${who} · ${new Date(m.timestamp).toISOString()} · ${m.status}${calls ? ` · ${calls} tool calls` : ""} · ${m.id}`,
        m.content.length > 3000
          ? `${m.content.slice(0, 3000)} …(truncated${said ? `: read_entry #${said.entry}` : ""})`
          : m.content,
      );
      if (!tools) continue;
      const others = list?.filter((e) => e !== said) ?? [];
      if (!list && m.events?.length) {
        out.push("  (not indexed yet)");
        continue;
      }
      for (const e of others.slice(0, ENTRIES_SHOWN)) {
        out.push(
          `  #${e.entry} ${entryLabel(e)} · ${e.lineCount} lines${e.head ? ` · ${oneLine(e.head, 120)}` : ""}`,
        );
      }
      if (others.length > ENTRIES_SHOWN) {
        out.push(
          `  (+${others.length - ENTRIES_SHOWN} more: search_history with session ${w.id} and message ${m.id})`,
        );
      }
    }
    return out.join("\n");
  }

  // One read-only SQL statement over the histories search_history reaches.
  private async queryHistory(projectId: string, query: string, project?: string): Promise<string> {
    const sessions: SessionRow[] = (await this.scope(projectId, project)).map((w) => ({
      id: w.id,
      name: w.name,
      cwd: w.cwd,
      project: w.projectLink ? (this.store.get(w.projectLink.projectId)?.name ?? null) : null,
      role: w.projectLink?.role ?? null,
      created_at: w.createdAt,
      last_active: w.lastActivityAt,
      archived_at: w.archivedAt,
    }));
    const r = await this.host.history.sql(query, sessions, SQL_ROWS);
    if (r.rows.length === 0) return "(no rows)";
    const cell = (v: SqlValue): string => {
      if (v == null) return "NULL";
      const t = String(v).replace(/\t/g, "  ").replace(/\n/g, "\\n");
      return t.length > CELL_CAP ? `${t.slice(0, CELL_CAP)}…(${t.length - CELL_CAP} more)` : t;
    };
    return [
      r.columns.join("\t"),
      ...r.rows.map((row) => r.columns.map((c) => cell(row[c])).join("\t")),
      `(${r.rows.length} rows${r.truncated ? `, stopped at ${SQL_ROWS}: narrow it or page with limit/offset` : ""})`,
    ].join("\n");
  }

  private listProjects(projectId: string): string {
    const others = this.store.list().filter((p) => !p.taskProject && p.id !== projectId);
    if (others.length === 0) return "(no other projects)";
    return others
      .map((p) => {
        const lead = this.leadOf(p.id);
        return `- ${p.id} "${p.name}" — ${p.root} — lead ${lead ? sessionState(lead) : "missing"}${p.archivedAt ? " — archived" : ""}`;
      })
      .join("\n");
  }

  private messageProject(projectId: string, targetId: string, text: string): string {
    if (targetId === projectId) throw new Error("That is this project; use message_session");
    const self = this.require(projectId);
    const other = this.require(targetId);
    if (other.taskProject || self.taskProject) throw Error("Project not available");
    const lead = this.leadOf(targetId);
    if (!lead) throw new Error(`Project "${other.name}" has no lead`);
    const pair = [projectId, targetId].sort().join(" ");
    const now = Date.now();
    const recent = (this.peerLog.get(pair) ?? []).filter((t) => now - t < PEER_WINDOW_MS);
    if (recent.length >= PEER_LIMIT) {
      throw new Error(
        `${recent.length} messages with "${other.name}" in the last ${PEER_WINDOW_MS / 60_000} minutes; stop here and tell the user`,
      );
    }
    this.deliver(
      lead,
      text,
      { workspaceId: this.leadOf(projectId)?.id ?? "", name: self.name, role: "peer", projectId },
      `[From the lead of project "${self.name}" (${projectId}). If they ask for something, answer with message_project; otherwise no reply is needed.]\n\n${text}`,
    );
    this.peerLog.set(pair, [...recent, now]);
    return `Sent to the lead of "${other.name}". An answer, if any, arrives later as a message from that project.`;
  }

  private listObjectives(
    projectId: string,
    filter: { area?: string; status?: string; archived?: boolean },
  ): string {
    const all = this.board(projectId).list();
    const objectives = all.filter((o): o is Objective => !("error" in o));
    const deps = dependencies(objectives);
    const inView = objectives.filter((o) => !!o.archived === !!filter.archived);
    const shown = inView.filter(
      (o) =>
        (!filter.area || o.area === filter.area) && (!filter.status || o.status === filter.status),
    );
    const broken = all.filter((o): o is BrokenObjective => "error" in o);
    const issues = this.issueBoard(projectId).linked();
    const out: string[] = [];
    let area = "";
    for (const o of shown) {
      if (o.area !== area) {
        area = o.area;
        out.push(`${out.length ? "\n" : ""}## ${area}`);
      }
      const live = o.tasks.filter((t) => t.state !== "dropped");
      const done = live.filter((t) => t.state === "done").length;
      const open = o.decisions.filter((d) => !d.outcome).length;
      const { blockedBy, dropped } = deps.get(o.id)!;
      const bugs = issues.get(o.id)?.open.length ?? 0;
      out.push(
        `- ${o.id} [${o.status}, ${o.priority}] ${o.title} — tasks ${done}/${live.length}` +
          (open ? `, ${open} open decision${open === 1 ? "" : "s"}` : "") +
          (bugs ? `, ${bugs} open issue${bugs === 1 ? "" : "s"}` : "") +
          (blockedBy.length ? `; blocked by ${blockedBy.join(", ")}` : "") +
          (dropped.length ? `; prerequisite dropped: ${dropped.join(", ")}` : ""),
      );
    }
    for (const b of broken) out.push(`- ${b.id} UNREADABLE: ${b.error}`);
    if (shown.length === 0) {
      // Say what there is, so an empty filter is not taken for an empty board.
      const counts = OBJECTIVE_STATUSES.map(
        (st) => [st, inView.filter((o) => o.status === st).length] as const,
      )
        .filter(([, n]) => n)
        .map(([st, n]) => `${n} ${st}`);
      const archived = objectives.filter((o) => o.archived).length;
      if (!filter.archived && archived) counts.push(`${archived} archived`);
      out.unshift(
        `No ${filter.status ?? ""} objectives here${counts.length ? ` (${counts.join(", ")})` : ""}.`.replace(
          "  ",
          " ",
        ),
      );
    }
    return out.join("\n");
  }

  private async readObjective(projectId: string, id: string): Promise<string> {
    const age = await this.ages(projectId, [this.objective(projectId, id).contextCommit]);
    return this.describeObjective(projectId, id, age, false);
  }

  // One objective in full, read in one go; `forTask` (a worker's
  // current_task) leaves out what is not its work: who needs it, its
  // sessions, more than a few issues.
  private describeObjective(
    projectId: string,
    id: string,
    age: (at?: number, commit?: string) => string,
    forTask: boolean,
  ): string {
    const o = this.objective(projectId, id);
    if (isTombstone(o)) {
      return [
        `${o.id} — ${o.title}`,
        `status: dropped${o.archived ? " (archived)" : ""} — ${o.reason ?? ""}`,
      ].join("\n");
    }
    const objectives = this.objectives(projectId);
    const byId = new Map(objectives.map((x) => [x.id, x]));
    const info = dependencies(objectives).get(o.id)!;
    const ref = (x: string) => {
      const target = byId.get(x);
      if (!target) return `${x} (missing)`;
      const flags = [
        target.status,
        info.blockedBy.includes(x) && "blocking",
        target.archived && "archived",
      ];
      return `${x} (${flags.filter(Boolean).join(", ")})`;
    };
    const live = o.sessions.flatMap((sid) => {
      const w = this.host.workspace(sid);
      return w && !w.isArchived ? [`${sid} "${w.name}" (${sessionState(w)})`] : [];
    });
    const gone = o.sessions.length - live.length;
    const out = [
      `${o.id} — ${o.title}`,
      `status: ${o.status}${o.archived ? " (archived)" : ""}, priority: ${o.priority}${o.reason ? ` — ${o.reason}` : ""}`,
    ];
    if (o.goal) out.push(`goal: ${o.goal}`);
    out.push(`depends on: ${o.dependsOn.map(ref).join(", ") || "nothing"}`);
    if (!forTask) {
      out.push(
        `needed by: ${info.unblocks.join(", ") || "nothing"}`,
        `sessions: ${[...live, ...(gone ? [`${gone} archived or deleted`] : [])].join(", ") || "none"}`,
      );
    }
    out.push(`updated: ${new Date(o.updatedAt).toISOString()}`);
    if (o.context) {
      const written = age(o.contextWritten, o.contextCommit);
      out.push("", `context (${written ? `written ${written}` : "undated"}):`, o.context);
    }
    out.push("", "tasks:");
    for (const t of o.tasks) {
      out.push(`${taskLine(t)}${t.session ? ` (session ${t.session})` : ""}`);
    }
    if (o.tasks.length === 0) out.push("(none)");
    out.push("", "decisions:");
    for (const d of o.decisions) {
      out.push(
        d.outcome
          ? `- ${d.id} settled: ${d.question} → ${d.outcome}`
          : `- ${d.id} open: ${d.question}`,
      );
    }
    if (o.decisions.length === 0) out.push("(none)");
    const issues = this.issueBoard(projectId).linked().get(o.id);
    if (issues) {
      const shown = forTask ? TASK_ISSUES_SHOWN : ISSUES_SHOWN;
      out.push("", "issues:");
      for (const { issue: x } of issues.open.slice(0, shown)) {
        const flags = [x.state !== "open" && x.state, x.evidence].filter(Boolean).join(", ");
        out.push(`- ${x.id}${flags ? ` [${flags}]` : ""} ${oneLine(x.text, 140)}`);
      }
      const more = issues.open.length - shown;
      if (more > 0) out.push(`(${more} more: list_issues with objective ${o.id})`);
      if (issues.accepted) out.push(`(${issues.accepted} accepted: list_issues with states)`);
    }
    if (o.notes) out.push("", "links:", o.notes);
    return out.join("\n");
  }

  // A worker's new objective names its session, as start_session's would.
  // Done is not a status to write: a done objective is deleted. Dropped
  // shrinks it to its title and the reason.
  private async writeObjective(
    projectId: string,
    patch: ObjectivePatch,
    sessionId?: string,
  ): Promise<string> {
    checkId(patch.id);
    if (patch.status === "done") {
      throw new Error(
        sessionId
          ? "An objective whose work is done is deleted, by the lead: report your part with finish_task"
          : "An objective whose work is done is deleted, not marked done: delete_objective; the history keeps it",
      );
    }
    // Text sent back as it is is not new: neither refused nor dated anew.
    const before = this.board(projectId).get(patch.id);
    if (patch.context !== before?.context)
      checkLength("The context", patch.context, LIMITS.context);
    if (patch.notes !== before?.notes) {
      checkLength("notes", patch.notes, LIMITS.notes, "links to design docs, not their content");
    }
    const check = this.writer(projectId, sessionId);
    const stamp =
      patch.context && patch.context !== before?.context
        ? await this.stamp(projectId, sessionId)
        : undefined;
    check();
    const board = this.board(projectId);
    const current = board.get(patch.id);
    if (current?.archived) {
      throw new Error(`${patch.id} is in the archive: read-only`);
    }
    if (!current && (!patch.title || (!patch.goal && patch.status !== "dropped"))) {
      throw new Error(`${patch.id} does not exist yet: give it a title and a goal`);
    }
    if (patch.title === "" || patch.goal === "") throw new Error("title and goal cannot be empty");
    const defined = Object.fromEntries(
      Object.entries(patch).filter(([, v]) => v !== undefined),
    ) as ObjectivePatch;
    let next: Objective = {
      ...(current ?? {
        id: patch.id,
        area: patch.id.split("/")[0],
        title: "",
        goal: "",
        status: "active",
        priority: "normal",
        dependsOn: [],
        tasks: [],
        decisions: [],
        sessions: sessionId ? [sessionId] : [],
        updatedAt: 0,
      }),
      ...defined,
    };
    if (stamp && next.context !== current?.context) {
      next.contextWritten = stamp.at;
      if (stamp.commit) next.contextCommit = stamp.commit;
      else delete next.contextCommit;
    }
    // A reason explains the status or priority it was given with; a
    // dropped one's, the drop.
    const moved =
      current &&
      ((patch.status && patch.status !== current.status) ||
        (patch.priority && patch.priority !== current.priority && next.status !== "dropped"));
    if (moved && patch.reason === undefined) delete next.reason;
    for (const key of ["reason", "context", "notes"] as const)
      if (next[key] === "") delete next[key];
    if (!next.context) {
      delete next.contextWritten;
      delete next.contextCommit;
    }
    if (next.status === "dropped") {
      if (!next.reason) throw new Error(`Say why ${next.id} is dropped (reason)`);
      next = {
        id: next.id,
        area: next.area,
        title: next.title,
        goal: "",
        status: "dropped",
        priority: "normal",
        reason: next.reason,
        dependsOn: [],
        tasks: [],
        decisions: [],
        sessions: [],
        updatedAt: next.updatedAt,
      };
    } else if (!next.goal) {
      throw new Error(`${next.id} was dropped and kept only its title: give it a goal`);
    }
    next.dependsOn = [...new Set(next.dependsOn)].filter((d) => d !== next.id);
    for (const d of next.dependsOn) checkId(d);
    const others = this.objectives(projectId).filter((o) => o.id !== next.id);
    const cycle = cycleThrough([...others, next], next.id);
    if (cycle) throw new Error(`That makes a dependency cycle: ${cycle.join(" → ")}`);
    this.saveObjective(projectId, next);
    const known = new Set(others.map((o) => o.id));
    const missing = next.dependsOn.filter((d) => !known.has(d));
    const deps =
      patch.dependsOn !== undefined
        ? ` Depends on: ${next.dependsOn.join(", ") || "nothing"}.`
        : "";
    const warn = missing.length ? ` Not objectives (yet): ${missing.join(", ")}.` : "";
    const kept = next.status === "dropped" ? " Kept as its title and the reason." : "";
    return `${current ? "Updated" : "Created"} ${next.id} [${next.status}, ${next.priority}].${kept}${deps}${warn}`;
  }

  // A worker that takes up a task nobody carries out is its session.
  private updateItem(
    projectId: string,
    oid: string,
    itemId: string,
    patch: ItemPatch,
    sessionId?: string,
  ): string {
    const o = this.objective(projectId, oid);
    // Clearing out what a dropped one still holds is fine; adding to it not.
    if (o.status === "dropped" && !patch.remove) {
      throw new Error(`${o.id} is dropped: make it active first`);
    }
    if (patch.remove) {
      if (![...o.tasks, ...o.decisions].some((x) => x.id === itemId)) {
        throw new Error(`No item ${itemId} in ${o.id}`);
      }
      this.saveObjective(projectId, {
        ...o,
        tasks: o.tasks.filter((t) => t.id !== itemId),
        decisions: o.decisions.filter((d) => d.id !== itemId),
      });
      return `Removed ${o.id} ${itemId}.`;
    }
    if (o.tasks.some((t) => t.id === itemId)) {
      if (patch.outcome !== undefined)
        throw new Error(`${itemId} is a task; outcome is for decisions`);
      if (patch.text !== o.tasks.find((t) => t.id === itemId)!.text) checkTask(patch.text);
      this.saveObjective(projectId, {
        ...o,
        tasks: o.tasks.map((t) =>
          t.id === itemId
            ? {
                ...t,
                ...(patch.text && { text: patch.text }),
                ...(patch.state && { state: patch.state }),
                ...(sessionId && patch.state === "doing" && !t.session && { session: sessionId }),
              }
            : t,
        ),
      });
      return `Updated ${o.id} ${itemId}.`;
    }
    if (o.decisions.some((d) => d.id === itemId)) {
      if (patch.state) throw new Error(`${itemId} is a decision; settle it with an outcome`);
      const d = o.decisions.find((x) => x.id === itemId)!;
      if (patch.text !== d.question) {
        checkLength("The question", patch.text, LIMITS.decision, "the question alone");
      }
      checkLength(
        "The outcome",
        patch.outcome === d.outcome ? undefined : patch.outcome,
        LIMITS.decision,
        "what was decided, not the discussion",
      );
      this.saveObjective(projectId, {
        ...o,
        decisions: o.decisions.map((d) => {
          if (d.id !== itemId) return d;
          const next = { ...d, ...(patch.text && { question: patch.text }) };
          if (patch.outcome === "") delete next.outcome;
          else if (patch.outcome !== undefined) next.outcome = patch.outcome;
          return next;
        }),
      });
      return `Updated ${o.id} ${itemId}.`;
    }
    throw new Error(`No item ${itemId} in ${o.id}`);
  }

  // What a worker session is on, for when its own context no longer holds
  // it: the task as the lead gave it, the lead's later messages, and its
  // objectives on the board as they are now (an isolated worker's own tasks
  // in them only).
  private async currentTask(workspaceId: string, objectiveId?: string): Promise<string> {
    const w = this.host.workspace(workspaceId);
    const projectId = w?.projectLink?.projectId;
    if (!w || !projectId) throw new Error("This session belongs to no project");
    if (objectiveId) {
      if (w.projectLink?.isolated) throw new Error("An isolated session reads only its own task");
      return this.readObjective(projectId, objectiveId);
    }
    if (!this.host.loadWorkspace(w)) throw new Error(`"${w.name}" cannot be loaded`);
    const fromLead = w.getMessages().filter((m) => m.from?.role === "lead");
    const when = (t: number) => new Date(t).toISOString();
    const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)} …(cut)` : s);
    const out = [`You are session ${w.id} "${w.name}" in ${w.cwd}.`, ""];
    const [task, ...later] = fromLead;
    out.push(
      task
        ? `The task, as the lead gave it (${when(task.timestamp)}):\n\n${cap(task.content, 6000)}`
        : "(no task from the lead in this session)",
    );
    for (const m of later.slice(-5)) {
      out.push("", `Later from the lead (${when(m.timestamp)}):\n\n${cap(m.content, 2000)}`);
    }
    const mine = this.objectivesOf(projectId, w.id);
    if (w.projectLink?.isolated) {
      for (const o of mine) out.push("", "---", "", ownTasks(o, w.id));
    } else {
      const age = await this.ages(
        projectId,
        mine.map((o) => o.contextCommit),
      );
      for (const o of mine)
        out.push("", "---", "", this.describeObjective(projectId, o.id, age, true));
    }
    if (mine.length === 0) out.push("", "(no objective on the board names this session)");
    return out.join("\n");
  }

  // The objective a worker's finished context goes to: the one named, or
  // the one it works on.
  private contextTarget(projectId: string, sessionId: string, named?: string): Objective {
    let id = named;
    if (!id) {
      const mine = this.objectivesOf(projectId, sessionId).filter((o) => !o.archived);
      if (mine.length !== 1) {
        throw new Error(
          mine.length
            ? `you work on ${mine.map((o) => o.id).join(", ")}; objective_id says which`
            : "no objective on the board names this session",
        );
      }
      id = mine[0].id;
    }
    const o = this.objective(projectId, id);
    if (o.archived || o.status === "dropped") {
      throw new Error(`${o.id} is ${o.archived ? "in the archive" : "dropped"}`);
    }
    return o;
  }

  // The objectives a worker session works on.
  private objectivesOf(projectId: string, sessionId: string): Objective[] {
    return this.objectives(projectId).filter(
      (o) => o.sessions.includes(sessionId) || o.tasks.some((t) => t.session === sessionId),
    );
  }

  // A worker's report to its lead. Finishing writes its objective's new
  // context first (a refused one sends nothing) and moves the tasks it was
  // doing to review.
  private async workerReport(
    workspaceId: string,
    text: string,
    final: boolean,
    finish: FinishPatch = {},
  ): Promise<string> {
    const w = this.host.workspace(workspaceId);
    const projectId = w?.projectLink?.role === "worker" ? w.projectLink.projectId : undefined;
    const lead = projectId ? this.leadOf(projectId) : undefined;
    if (!w || !projectId || !lead) throw new Error("This session has no project lead");
    const check = this.writer(projectId, workspaceId);
    // A context too long is refused before anything is sent, to be written
    // shorter; one with nowhere to go does not hold the report back.
    let unwritten = "";
    const notWritten = (e: unknown) =>
      ` The context was not written: ${e instanceof Error ? e.message : String(e)}.`;
    // An isolated worker sees no context to rewrite.
    if (final && finish.context && !w.projectLink?.isolated) {
      let target: Objective | undefined;
      try {
        target = this.contextTarget(projectId, w.id, finish.objectiveId);
      } catch (e) {
        unwritten = notWritten(e);
      }
      if (target && finish.context !== target.context) {
        checkLength("The context", finish.context, LIMITS.context);
      }
      if (target) {
        try {
          await this.writeObjective(projectId, { id: target.id, context: finish.context }, w.id);
        } catch (e) {
          unwritten = notWritten(e);
        }
      }
    }
    // The user may switch it off while the context is written.
    check();
    if (this.leadOf(projectId) !== lead) throw Error("This session has no project lead");
    const body = `${final ? "Finished" : "Progress"}:\n\n${text}`;
    this.deliver(
      lead,
      body,
      { workspaceId: w.id, name: w.name, role: "worker" },
      `[From session "${w.name}" (${w.id})]\n\n${body}`,
    );
    if (final) {
      this.markAnswered(w);
      const doing = (t: { session?: string; state: string }) =>
        t.session === w.id && t.state === "doing";
      this.rewrite(
        projectId,
        (o) => o.tasks.some(doing),
        (o) => ({
          ...o,
          tasks: o.tasks.map((t) => (doing(t) ? { ...t, state: "review" as const } : t)),
        }),
      );
    }
    return final ? `Reported to the lead.${unwritten}` : "Sent to the lead.";
  }

  private api: PanelApi = {
    projectStatus: (pid) => this.status(pid),
    startSession: (pid, a) => this.startSession(pid, a),
    readSession: (pid, sid, count, around, tools, start) =>
      this.readSession(pid, sid, count, around, tools, start),
    searchHistory: (pid, a) => this.searchHistory(pid, a),
    readEntry: (pid, entry, from, count, fromChar) =>
      this.readEntry(pid, entry, from, count, fromChar),
    queryHistory: (pid, query, project) => this.queryHistory(pid, query, project),
    messageSession: (pid, sid, text, delivery = "queue") => {
      const w = this.managed(pid, sid);
      const delay = this.spaceStart(w);
      const outcome = this.deliver(w, text, ...this.fromLead(pid, text), delivery);
      if (delay > 0) {
        return `Sent to "${w.name}"; it goes out in ${Math.ceil(delay / 1000)} s: starts are spaced out.`;
      }
      const note =
        outcome === "queued"
          ? " (queued: it is busy)"
          : outcome === "interrupted"
            ? " (interrupting its current turn to steer with your message)"
            : outcome === "steered"
              ? " (it is working: the message goes into its running turn)"
              : "";
      return `Sent to "${w.name}"${note}.`;
    },
    stopSession: (pid, sid) => {
      const w = this.managed(pid, sid);
      this.dropQueuedFromLead(w);
      this.markAnswered(w);
      w.abortAll();
      this.host.persistWorkspace(w);
      return `Stopped "${w.name}".`;
    },
    archiveSession: (pid, sid) => {
      const w = this.managed(pid, sid);
      if (w.isArchived) return `"${w.name}" is already archived.`;
      if (!this.host.archiveWorkspace(w)) {
        throw new Error(`"${w.name}" is still working or has queued messages; stop it first`);
      }
      return `Archived "${w.name}".`;
    },
    listObjectives: (pid, filter) => {
      this.require(pid);
      return this.listObjectives(pid, filter);
    },
    readObjective: (pid, id) => {
      this.require(pid);
      return this.readObjective(pid, id);
    },
    currentTask: (wid, oid) => this.currentTask(wid, oid),
    writeObjective: (pid, patch, sid) => {
      this.require(pid);
      return this.writeObjective(pid, patch, sid);
    },
    addItems: (pid, oid, tasks, decisions) => {
      this.require(pid);
      for (const t of tasks) checkTask(t);
      for (const d of decisions)
        checkLength("A question", d, LIMITS.decision, "the question alone");
      const o = this.objective(pid, oid);
      if (o.status === "dropped") throw new Error(`${o.id} is dropped: make it active first`);
      const next = (prefix: string, ids: string[]) => {
        const n = Math.max(0, ...ids.map((x) => Number(x.slice(1)) || 0));
        return (i: number) => `${prefix}${n + i + 1}`;
      };
      const taskId = next(
        "t",
        o.tasks.map((t) => t.id),
      );
      const decisionId = next(
        "d",
        o.decisions.map((d) => d.id),
      );
      const added = {
        tasks: tasks.map((text, i) => ({ id: taskId(i), text, state: "todo" as const })),
        decisions: decisions.map((question, i) => ({ id: decisionId(i), question })),
      };
      this.saveObjective(pid, {
        ...o,
        tasks: [...o.tasks, ...added.tasks],
        decisions: [...o.decisions, ...added.decisions],
      });
      const ids = [...added.tasks, ...added.decisions].map((x) => x.id);
      return ids.length ? `Added ${ids.join(", ")} to ${o.id}.` : "Nothing to add.";
    },
    updateItem: (pid, oid, itemId, patch, sid) => {
      this.require(pid);
      return this.updateItem(pid, oid, itemId, patch, sid);
    },
    // What depended on it no longer does: done or a mistake, it is not
    // waited for.
    // What it said goes back in the result, so the call keeps it findable in
    // the history.
    deleteObjective: (pid, id) => {
      this.require(pid);
      const o = this.objective(pid, id);
      const said = this.describeObjective(pid, o.id, () => "", false);
      this.board(pid).remove(o.id);
      const dependents = this.rewrite(
        pid,
        (x) => x.dependsOn.includes(o.id),
        (x) => ({ ...x, dependsOn: x.dependsOn.filter((d) => d !== o.id) }),
      );
      this.changed(pid);
      let links = 0;
      try {
        this.changingIssues(pid, (b) => String((links = b.unlink(o.id))));
      } catch (e) {
        console.error(`[projects] issues still link ${o.id}`, e);
      }
      return (
        [
          `Deleted ${o.id}.`,
          ...(dependents.length
            ? [`Taken out of the depends_on of ${dependents.join(", ")}.`]
            : []),
          ...(links ? [`Taken out of ${links} issue link${links === 1 ? "" : "s"}.`] : []),
        ].join(" ") + `\n\n${said}`
      );
    },
    listIssues: (pid, filter) => this.issueBoard(pid).list(filter),
    readIssue: async (pid, t) => {
      // The commits of the issues the read shows, counted first.
      const modules = this.issues(pid)
        .list()
        .filter((m): m is IssueModule => !("error" in m));
      const shown = t.id
        ? [locate(modules).byId.get(t.id)?.issue]
        : modules
            .filter((m) => m.id === t.module)
            .flatMap((m) =>
              t.group === undefined
                ? [...m.issues, ...m.groups.flatMap((g) => g.issues)]
                : (m.groups.find((g) => g.id === t.group)?.issues ?? []),
            );
      const age = await this.ages(
        pid,
        shown.map((x) => x?.commit),
      );
      return this.issueBoard(pid).read(t.id, t.module, t.group, (x) => age(x.written, x.commit));
    },
    writeIssues: async (pid, patches, sid) => {
      this.require(pid);
      const check = this.writer(pid, sid);
      const stamp = await this.stamp(pid, sid);
      check();
      return this.changingIssues(pid, (b) => b.write(patches, stamp));
    },
    writeIssueGroup: (pid, patch) => this.changingIssues(pid, (b) => b.writeGroup(patch)),
    closeIssues: (pid, ids, fixedBy) => this.changingIssues(pid, (b) => b.close(ids, fixedBy)),
    listProjects: (pid) => {
      this.require(pid);
      return this.listProjects(pid);
    },
    messageProject: (pid, target, text) => this.messageProject(pid, target, text),
    workerReport: (wsId, text, final, finish) => this.workerReport(wsId, text, final, finish),
    checkReporting: (wsId) => this.checkReporting(this.host.workspace(wsId)),
  };
}

// How the workspace marks a turn cut off (a stop, a restart).
const INTERRUPTED = "*\\[interrupted\\]*";

// A worker the lead started that stopped on the user: its last turn, on the
// task or on what the user wrote since, ended without calling finish_task.
// Not what it answered the lead later, nor a turn that failed or was cut off.
export function awaitsUser(w: Workspace): boolean {
  const link = w.projectLink;
  if (link?.role !== "worker" || link.unreported) return false;
  if (w.isArchived || !w.messagesLoaded || !w.isQuiet) return false;
  const messages = w.getMessages();
  const task = taskOf(messages);
  if (!task) return false;
  return w.lastTurns().some(({ input, replies, stopped }) => {
    const from = asked(messages, input);
    if (from.from && from.id !== task.id) return false;
    const last = replies[replies.length - 1];
    if (stopped || last?.status !== "done" || last.content.endsWith(INTERRUPTED)) return false;
    // A refused finish_task (a context too long, say) reported nothing.
    return !replies.some((m) =>
      m.events?.some((e) => e.toolName === "mcp__panel__finish_task" && !e.toolResultIsError),
    );
  });
}

// The task a worker was started with: its first message, from the lead (a
// session the user started has none).
function taskOf(messages: Message[]): Message | undefined {
  const first = messages.find((m) => m.kind !== "system");
  return first?.from?.role === "lead" ? first : undefined;
}

// What a message to a worker answers to. The panel's word to carry on stands
// for the message whose turn it carries on (the last one from another
// session: what the user typed meanwhile was a command the panel answered,
// or for another agent); the lead's word right after a turn that failed or
// was cut off (a retry), for the message that turn was on.
function asked(messages: Message[], input: Message): Message {
  let m = input;
  let i = messages.indexOf(input);
  while (i > 0) {
    let j = i - 1;
    if (m.from?.role === "panel") {
      while (j >= 0 && !(messages[j].kind === "user" && messages[j].from)) j--;
    } else if (m.from?.role === "lead") {
      while (j >= 0 && messages[j].kind !== "user") j--;
      const last = messages
        .slice(j + 1, i)
        .filter((x) => x.kind === "agent")
        .pop();
      const cut = last?.status === "error" || !!last?.content.endsWith(INTERRUPTED);
      if (!cut || !messages[j]?.from) break;
    } else {
      break;
    }
    if (j < 0) break;
    m = messages[j];
    i = j;
  }
  return m;
}

// A message the project's current lead sent (not one from before the project
// was deleted and the worker adopted again).
function fromLead(m: { from?: MessageOrigin }, lead: Workspace | undefined): boolean {
  return m.from?.role === "lead" && !!lead && m.from.workspaceId === lead.id;
}

// The models a project's lead and the workers it starts may run on: every
// backend's session takes the panel's tools.
function panelModels(catalog: readonly ModelOption[] = MODEL_OPTIONS): string[] {
  return catalog.map((m) => m.id);
}

function taskLine(t: Task): string {
  return `- ${t.id} [${t.state}] ${t.text}`;
}

// An objective as an isolated worker sees it: what it is for, and the
// worker's own tasks in it.
function ownTasks(o: Objective, sessionId: string): string {
  const tasks = o.tasks.filter((t) => t.session === sessionId);
  return [
    `${o.id} — ${o.title}`,
    ...(o.status !== "active" ? [`status: ${o.status}${o.reason ? ` — ${o.reason}` : ""}`] : []),
    ...(o.goal ? [`goal: ${o.goal}`] : []),
    "",
    "your tasks:",
    ...(tasks.length ? tasks.map(taskLine) : ["(none)"]),
  ].join("\n");
}

function sessionState(w: Workspace): "archived" | "working" | "waiting to start" | "idle" {
  if (w.isArchived) return "archived";
  if ([...w.agents.values()].some((a) => a.session.isRunning)) return "working";
  return w.messages.some((m) => m.status === "queued") ? "waiting to start" : "idle";
}

function oneLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max) + "…" : t;
}

// Words, and "quoted phrases" kept whole.
function queryTerms(query: string): string[] {
  return [...query.matchAll(/"([^"]+)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
}

// What an entry of the history is, on one line.
function entryLabel(e: Pick<EntryInfo, "kind" | "role" | "tool" | "depth">): string {
  const what =
    e.kind === "said" ? `said by ${e.role ?? "?"}` : e.tool ? `${e.kind} ${e.tool}` : e.kind;
  return e.depth > 0 ? `${what}, in a subagent` : what;
}

function entryHeader(e: EntryInfo, name: string | undefined): string {
  return `#${e.entry} · ${e.session} "${name ?? "?"}" · ${new Date(e.ts).toISOString()} · ${entryLabel(e)} · message ${e.message}`;
}
