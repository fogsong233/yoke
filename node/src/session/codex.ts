import { formatPanelToolUse } from "./tool-display";
import { allowedInTask } from "agent-team-wire/protocol/task-tools";
import type { NativeToolset } from "avionics/compat";
import { CodexSession as NativeSession } from "avionics/compat";
export { readCodexRateLimits } from "avionics/compat";

export class CodexSession extends NativeSession {
  protected override formatToolUse = formatPanelToolUse;

  override setPanelTools(tools: NativeToolset | null): void {
    if (this.config.task && tools) {
      const permitted = tools.tools.filter((tool) => allowedInTask(tool.name));
      tools = permitted.length ? { ...tools, tools: permitted } : null;
    }
    super.setPanelTools(tools);
  }
}
