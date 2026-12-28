import { fenced, formatToolUse, formatValue as str } from "avionics/compat";

export function formatPanelToolUse(block: Record<string, unknown>): string {
  const prefix = "mcp__panel__";
  const { name, input } = block;
  if (typeof name === "string" && name.startsWith(prefix) && input && typeof input === "object") {
    return formatPanelTool(name.slice(prefix.length), input as Record<string, unknown>);
  }
  return formatToolUse(block);
}

// The panel's own tools (project/tools.ts), shown by what they do.
function formatPanelTool(tool: string, input: Record<string, unknown>): string {
  const head = `**${tool}**`;
  const quote = (v: unknown) => `\n\n> ${str(v).replace(/\n/g, "\n> ")}`;
  switch (tool) {
    case "start_session":
      return `${head} ${str(input.title)} in \`${str(input.cwd)}\`${quote(input.task)}`;
    case "message_session":
      return `${head} \`${str(input.session_id)}\`${quote(input.message)}`;
    case "message_project":
      return `${head} \`${str(input.project_id)}\`${quote(input.message)}`;
    case "read_session":
    case "stop_session":
    case "archive_session":
      return `${head} \`${str(input.session_id)}\``;
    case "set_working_dir":
      return `${head} \`${str(input.path)}\``;
    case "list_device_dir":
      return `${head} \`${str(input.host_id)}\` \`${str(input.path || "~/")}\``;
    case "fetch_device_file":
      return `${head} \`${str(input.host_id)}\` \`${str(input.path)}\``;
    case "update_objective": {
      const what = [input.id ?? "new", input.status && `→ ${str(input.status)}`, input.title];
      const notes = input.notes ? quote(input.notes) : "";
      return `${head} ${what.filter(Boolean).map(str).join(" ")}${notes}`;
    }
    case "report_progress":
      return `${head}${quote(input.text)}`;
    case "finish_task":
      return `${head}${quote(input.summary)}`;
    default:
      return Object.keys(input).length
        ? `${head}\n${fenced(JSON.stringify(input, null, 2), "json")}`
        : head;
  }
}
