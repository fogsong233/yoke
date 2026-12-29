const allowed = new Set([
  "find_files",
  "use_surface",
  "start_task",
  "list_tasks",
  "list_devices",
  "message_session",
  "stop_session",
  "archive_session",
  "report_progress",
  "finish_task",
  "current_task",
  "list_objectives",
  "read_objective",
  "write_objective",
  "add_items",
  "update_item",
  "delete_objective",
  "list_issues",
  "read_issue",
  "write_issues",
  "write_issue_group",
  "close_issues",
  "project_notes",
]);

export function allowedInTask(name: string) {
  return allowed.has(name);
}
