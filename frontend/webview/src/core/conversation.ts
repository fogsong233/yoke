import type { HostInfo, ModelOption, Project, Workspace } from "../state/useServer";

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
    devices: lead.portable
      ? hosts.filter((h) => h.id === lead.hostId)
      : hosts.filter((h) => !workspaces.some((w) => w.portable && w.hostId === h.id)),
    preferred: lead.portable ? lead.hostId : (project.hostId ?? lead.hostId),
  };
}

export function modelsForDevice(
  models: ModelOption[],
  device?: Pick<HostInfo, "taskChat" | "codexOnly" | "models">,
  task = false,
) {
  const base = device?.models?.length ? device.models : models;
  if (device?.codexOnly) return base.filter((model) => model.backend === "codex");
  if (!task) return base;
  return base.filter(
    (model) => model.backend === "claude" || (device?.taskChat && model.backend === "codex"),
  );
}

export function workspaceConversation(workspace: Workspace) {
  const { id, name, hostId, cwd, agents, messages, archivedAt, projectLink } = workspace;
  const execution = { hostId, cwd } as const;
  // A center-owned conversation can also execute on a remote device.
  const record = workspace.portable
    ? ({ kind: "node", hostId } as const)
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
