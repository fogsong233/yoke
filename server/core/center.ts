import { AGENT_PRESETS, MODEL_OPTIONS, effortLevelsForModel } from "agent-team-wire/presets";
import type { ProjectManager } from "./project/manager";
import type { Workspace, WorkspaceInfo } from "./workspace/workspace";
import { FolderScanner } from "./workspace/folder-scanner";
import type { RemoteHost } from "./remote";
import type { Libraries } from "./libraries";
import type { HostInfo } from "agent-team-wire/protocol/host";
interface Center {
  workspaces: ReadonlyMap<string, Workspace>;
  projects: Pick<ProjectManager, "list" | "issueSets" | "takeStartSlot">;
  describe: (w: Workspace) => WorkspaceInfo;
  publishGit: (w: Workspace) => void;
}

export class ServerCore {
  private online = new WeakSet<RemoteHost>();
  private scanners = new Map<RemoteHost, FolderScanner<Workspace>>();

  constructor(private readonly center: Center) {}

  snapshot() {
    const { workspaces, projects, describe } = this.center;
    return {
      workspaces: Array.from(workspaces.values(), describe),
      projects: projects.list(),
      issues: projects.issueSets(),
    };
  }

  init(hosts: readonly HostInfo[], config: Record<string, unknown>, libraries?: Libraries) {
    const local = this.snapshot();
    const devices = libraries?.view();
    return {
      type: "init",
      workspaces: [...local.workspaces, ...(devices?.workspaces ?? [])],
      projects: [...local.projects, ...(devices?.projects ?? [])],
      issues: { ...local.issues, ...devices?.issues },
      config: {
        ...config,
        presets: AGENT_PRESETS,
        models: MODEL_OPTIONS.map((m) => ({ ...m, effortLevels: effortLevelsForModel(m.id) })),
      },
      hosts,
    };
  }

  connectionChanged(host: RemoteHost) {
    if (!host.connected) {
      this.online.delete(host);
      return;
    }
    if (this.online.has(host)) return;
    this.online.add(host);
    const { workspaces, projects } = this.center;
    for (const w of workspaces.values()) {
      if (w.hostId !== host.id || w.isArchived) continue;
      for (const [id, entry] of w.agents) {
        if (
          !entry.retryPending &&
          !entry.session.wakeDue &&
          !w.messages.some((m) => m.queuedFor === id && m.status === "queued")
        )
          continue;
        w.resumeAfter(id, host.hasStarted(id) ? 0 : projects.takeStartSlot(250, entry));
      }
    }
  }

  private scannerFor(host: RemoteHost): FolderScanner<Workspace> {
    let scanner = this.scanners.get(host);
    if (!scanner) {
      const { workspaces, publishGit } = this.center;
      scanner = new FolderScanner<Workspace>(
        () =>
          [...workspaces.values()].filter((w) => !w.task && !w.isArchived && w.hostId === host.id),
        (w) => {
          if (host.connected && workspaces.get(w.id) === w && !w.isArchived) publishGit(w);
        },
        (cwd) => host.request("git", { cwd }),
        (cwd, branch) => host.request("pr", { cwd, branch }),
      );
      this.scanners.set(host, scanner);
    }
    return scanner;
  }

  scan(host: RemoteHost) {
    if (!host.connected) return;
    void this.scannerFor(host)
      .scan()
      .catch(() => {});
  }

  scanWorkspace(host: RemoteHost, workspace: Workspace, refreshPr = false) {
    if (!host.connected || workspace.task || workspace.isArchived || !workspace.cwd) return;
    const scanner = this.scannerFor(host);
    if (refreshPr) scanner.requestPrRefresh(workspace.cwd);
    void scanner.scanTarget(workspace).catch(() => {});
  }

  requestPrRefresh(host: RemoteHost, cwd: string) {
    this.scanners.get(host)?.requestPrRefresh(cwd);
  }

  clearGit() {
    for (const scanner of this.scanners.values()) scanner.clear();
    this.scanners.clear();
  }
}
