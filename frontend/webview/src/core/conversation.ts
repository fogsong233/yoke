import type { HostInfo, ModelOption, Project, Workspace } from "../state/useServer";

export function projectDevices(project: Project | undefined, hosts: HostInfo[]) {
  const owner = project?.libraryHostId;
  return owner && !hosts.some((host) => host.id === owner && host.connected) ? [] : hosts;
}

export function workspaceLibraryHost(workspace: Workspace) {
  return workspace.libraryHostId ?? (workspace.portable ? workspace.hostId : undefined);
}

export function workerDevices(
  project: Project | undefined,
  workspaces: Workspace[],
  hosts: HostInfo[],
) {
  const lead = project?.leadWorkspaceId
    ? workspaces.find((w) => w.id === project.leadWorkspaceId)
    : undefined;
  if (!project?.taskProject || project.archivedAt || !lead || lead.archivedAt)
    return { devices: [], preferred: undefined };
  return {
    devices: projectDevices(project, hosts).filter((host) => host.connected && host.taskChat),
    preferred: project.hostId ?? lead.hostId,
  };
}

export function modelsForDevice(
  models: ModelOption[],
  device?: Pick<HostInfo, "taskChat" | "codexOnly" | "models">,
  task = false,
) {
  const base = device?.models ?? models;
  if (device?.codexOnly) return base.filter((model) => model.backend === "codex");
  return task && !device?.taskChat ? [] : base;
}

export function workspaceConversation(workspace: Workspace) {
  const { id, name, hostId, cwd, agents, messages, archivedAt, projectLink } = workspace;
  const execution = { hostId, cwd } as const;
  // A center-owned conversation can also execute on a remote device.
  const libraryHost = workspaceLibraryHost(workspace);
  const record = libraryHost
    ? ({ kind: "node", hostId: libraryHost } as const)
    : ({ kind: "center" } as const);
  return {
    id,
    name,
    role: projectLink?.role === "lead" ? "leader" : (projectLink?.role ?? "task"),
    record,
    execution,
    members: agents.map((agent) => ({ agent, execution })),
    messages,
    archivedAt,
    projectLink,
  } as const;
}
