import type { ModelOption, Workspace } from "../state/useServer";

export function taskModels(models: ModelOption[], codex: boolean) {
  return models.filter(
    (model) => model.backend === "claude" || (codex && model.backend === "codex"),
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
