import { formatPanelToolUse } from "./tool-display";
import { allowedInTask } from "agent-team-wire/protocol/task-tools";
import type { NativeToolset } from "avionics/compat";
import { ClaudeSession as NativeSession } from "avionics/compat";
export {
  MCP_TEXT_LIMIT,
  WAKEUP_NOTE,
  backgroundTaskLabel,
  extractToolInput,
  fenced,
  formatClock,
  toolResultText,
} from "avionics/compat";

export class ClaudeSession extends NativeSession {
  protected override formatToolUse = formatPanelToolUse;

  override setPanelTools(tools: NativeToolset | null): void {
    if (this.config.task && tools) {
      const permitted = tools.tools.filter((tool) => allowedInTask(tool.name));
      tools = permitted.length ? { ...tools, tools: permitted } : null;
    }
    super.setPanelTools(tools);
  }
}

export { formatPanelToolUse as formatToolUse } from "./tool-display";
