import { formatPanelToolUse } from "./tool-display";
import { taskTools } from "./task-tools";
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
    super.setPanelTools(this.config.task ? taskTools(tools) : tools);
  }
}

export { formatPanelToolUse as formatToolUse } from "./tool-display";
