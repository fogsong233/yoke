import { allowedInTask } from "agent-team-wire/protocol/task-tools";
import type { NativeToolset } from "avionics/compat";

export function taskTools(panel: NativeToolset | null): NativeToolset | null {
  if (!panel) return null;
  const tools = panel.tools.filter((tool) => allowedInTask(tool.name));
  return tools.length ? { ...panel, tools } : null;
}
