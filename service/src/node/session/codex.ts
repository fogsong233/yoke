import { allowedInTask } from "../../protocol/task-tools";
import type { NativeToolset } from "yoke/src/drivers/native-tools";
import { CodexSession as NativeSession } from "yoke/src/drivers/codex";
export { readCodexRateLimits } from "yoke/src/drivers/codex";

export class CodexSession extends NativeSession {
  override setPanelTools(tools: NativeToolset | null): void {
    if (this.config.task && tools) {
      const permitted = tools.tools.filter((tool) => allowedInTask(tool.name));
      tools = permitted.length ? { ...tools, tools: permitted } : null;
    }
    super.setPanelTools(tools);
  }
}
