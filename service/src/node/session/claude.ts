import { formatPanelToolUse } from "./tool-display";
import { allowedInTask } from "../../protocol/task-tools";
import type { NativeToolset } from "yoke/src/compat";
import { ClaudeSession as NativeSession } from "yoke/src/compat";
export {
  MCP_TEXT_LIMIT,
  WAKEUP_NOTE,
  backgroundTaskLabel,
  extractToolInput,
  fenced,
  formatClock,
  toolResultText,
} from "yoke/src/compat";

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
