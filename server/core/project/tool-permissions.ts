import type { PanelTool } from "yoke-wire/protocol/panel-tools";
import type { PermissionAction } from "yoke-wire/protocol/permissions";
import { isPluginTool } from "yoke-wire/protocol/plugin";
import { checkToolAccess, withToolAccess } from "../permissions/tool-access";
import type { PermissionSubject } from "../permissions/service";
import type { AgentEntry, Workspace } from "../workspace/workspace";
import type { ProjectHost, ProjectManager } from "./manager";

interface ToolContext {
  projects: Pick<ProjectManager, "get" | "toolPermissions">;
  host: Pick<ProjectHost, "workspace" | "remote" | "resolveDevice">;
  workspace: Workspace;
  agentId: string;
  local: boolean;
}

const actions: Readonly<Partial<Record<string, PermissionAction>>> = {
  start_session: "dispatch",
  start_task: "dispatch",
  stop_session: "dispatch",
  archive_session: "dispatch",
  message_session: "message",
  message_project: "message",
  report_progress: "message",
  finish_task: "message",
  list_device_dir: "files",
  send_file: "transfer",
  fetch_device_file: "transfer",
  read_session: "history",
  read_entry: "history",
  search_history: "history",
  query_history: "history",
  set_working_dir: "project",
  write_objective: "project",
  delete_objective: "project",
  update_item: "project",
  add_items: "project",
  write_issues: "project",
  write_issue_group: "project",
  close_issues: "project",
  project_notes: "project",
};

function permissionSubject(
  { projects, host, workspace: w, agentId }: ToolContext,
  agent: AgentEntry,
  tool: PanelTool,
  category: PermissionAction,
  args: Record<string, unknown>,
): PermissionSubject {
  const action =
    tool.name === "project_notes" &&
    (typeof args.content !== "string" || !("content" in tool.shape))
      ? "history"
      : category;
  const link = w.projectLink;
  const archivedAt = w.archivedAt;
  const source = link && projects.get(link.projectId);
  const project =
    tool.name === "message_project" && typeof args.project_id === "string"
      ? projects.get(args.project_id)
      : source;
  const session = typeof args.session_id === "string" ? args.session_id : undefined;
  const destination =
    session && session !== "lead"
      ? session
      : session === "lead" ||
          tool.name === "message_project" ||
          tool.name === "report_progress" ||
          tool.name === "finish_task"
        ? project?.leadWorkspaceId
        : undefined;
  const remote = destination ? host.workspace(destination) : undefined;
  const hostId =
    remote?.hostId ??
    (typeof args.host_id === "string"
      ? (host.resolveDevice?.(args.host_id) ?? args.host_id)
      : tool.name === "start_session" || tool.name === "message_project"
        ? (project?.hostId ?? "local")
        : w.hostId);
  const path =
    typeof args.path === "string" ? args.path : typeof args.cwd === "string" ? args.cwd : undefined;
  const file = typeof args.file === "string" ? args.file : undefined;
  const target = [tool.name, remote?.id ?? destination, path ?? file].filter(Boolean).join(" · ");
  const endpoint = host.remote?.(hostId);
  const valid = () =>
    host.workspace(w.id) === w &&
    w.online &&
    w.archivedAt === archivedAt &&
    w.agents.get(agentId) === agent &&
    host.remote?.(hostId) === endpoint &&
    (!endpoint || endpoint.connected) &&
    w.projectLink === link &&
    (!destination ||
      (host.workspace(destination) === remote && (!remote || remote.hostId === hostId)));

  return {
    workspaceId: w.id,
    agentId,
    agentName: agent.info.name,
    hostId,
    projectId: link?.projectId,
    action,
    target,
    valid,
  };
}

// Local calls bypass RemoteHost's per-agent authorization.
function bindLocalTool(w: Workspace, tool: PanelTool, allowed: () => boolean) {
  if (
    !w.task &&
    tool.name !== "start_session" &&
    tool.name !== "send_file" &&
    tool.name !== "list_device_dir" &&
    tool.name !== "fetch_device_file" &&
    tool.name !== "set_working_dir" &&
    !isPluginTool(tool.name)
  )
    return tool;
  const handler: typeof tool.handler = (args) => withToolAccess(allowed, () => tool.handler(args));
  return { ...tool, handler };
}

export function bindAgentTools(context: ToolContext, tools: PanelTool[]) {
  const { workspace, agentId, projects, local } = context;
  const agent = workspace.agents.get(agentId)!;
  const current = () => workspace.agents.get(agentId) === agent;
  return tools.map((base): PanelTool => {
    const tool = local ? bindLocalTool(workspace, base, current) : base;
    const category = actions[tool.name];
    if (!category) return tool;
    return {
      ...tool,
      handler: async (args) => {
        const permissions = projects.toolPermissions;
        if (!permissions) return tool.handler(args);
        checkToolAccess();
        const subject = permissionSubject(context, agent, tool, category, args);
        const lifetime = new AbortController();
        const end = () => lifetime.abort();
        const idle = (state: string) => {
          if (state !== "working") end();
        };
        agent.session.on("runState", idle);
        agent.session.on("deviceOffline", end);
        try {
          const allowed = await permissions.authorize(subject, lifetime.signal);
          lifetime.signal.throwIfAborted();
          checkToolAccess();
          if (!allowed()) throw Error("Permission no longer active.");
          return await withToolAccess(
            () => !lifetime.signal.aborted && allowed(),
            () => tool.handler(args),
          );
        } finally {
          lifetime.abort();
          agent.session.off("runState", idle);
          agent.session.off("deviceOffline", end);
        }
      },
    };
  });
}
