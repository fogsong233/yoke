import { AGENT_PRESETS, MODEL_OPTIONS, effortLevelsForModel } from "yoke-wire/presets";
import type { ProjectManager } from "./project/manager";
import type { Workspace, WorkspaceInfo } from "./workspace/workspace";
import { DeviceWorkspaces } from "./workspace/devices";
import type { Libraries } from "./libraries";
import type { HostInfo } from "yoke-wire/protocol/host";
interface Center {
  workspaces: ReadonlyMap<string, Workspace>;
  projects: Pick<ProjectManager, "list" | "issueSets" | "takeStartSlot">;
  describe: (w: Workspace) => WorkspaceInfo;
  publishGit: (w: Workspace) => void;
}

export class ServerCore extends DeviceWorkspaces {
  constructor(private readonly center: Center) {
    super(center);
  }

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
}
