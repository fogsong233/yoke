import { formatPanelToolUse } from "./tool-display";
import { taskTools } from "./task-tools";
import type { NativeToolset } from "avionics/compat";
import { CodexSession as NativeSession } from "avionics/compat";
export { readCodexRateLimits } from "avionics/compat";

export class CodexSession extends NativeSession {
  protected override formatToolUse = formatPanelToolUse;

  override setPanelTools(tools: NativeToolset | null): void {
    super.setPanelTools(this.config.task ? taskTools(tools) : tools);
  }
}
