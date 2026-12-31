import type { ProjectManager } from "../project/manager";
import type { RemoteHost } from "../remote";
import { FolderScanner } from "./folder-scanner";
import type { Workspace } from "./workspace";

type WorkspaceServices = {
  workspaces: ReadonlyMap<string, Workspace>;
  projects: Pick<ProjectManager, "takeStartSlot">;
  publishGit: (w: Workspace) => void;
};

export class DeviceWorkspaces {
  private online = new WeakSet<RemoteHost>();
  private scanners = new Map<RemoteHost, FolderScanner<Workspace>>();

  constructor(private readonly workspaceServices: WorkspaceServices) {}

  connectionChanged(host: RemoteHost) {
    if (!host.connected) {
      this.online.delete(host);
      return;
    }
    if (this.online.has(host)) return;
    this.online.add(host);
    const { workspaces, projects } = this.workspaceServices;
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
      const { workspaces, publishGit } = this.workspaceServices;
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
