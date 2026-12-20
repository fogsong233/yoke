import { allowedInTask } from "../../protocol/task-tools";
import type { NativeToolset } from "yoke/src/drivers/native-tools";
import { ClaudeSession as NativeSession } from "yoke/src/drivers/claude";
export {
  MCP_TEXT_LIMIT,
  WAKEUP_NOTE,
  backgroundTaskLabel,
  extractToolInput,
  fenced,
  formatClock,
  formatToolUse,
  toolResultText,
} from "yoke/src/drivers/claude";

export class ClaudeSession extends NativeSession {
  override setPanelTools(tools: NativeToolset | null): void {
    if (this.config.task && tools) {
      const permitted = tools.tools.filter((tool) => allowedInTask(tool.name));
      tools = permitted.length ? { ...tools, tools: permitted } : null;
    }
    super.setPanelTools(tools);
  }
}
