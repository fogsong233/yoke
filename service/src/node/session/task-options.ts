import { allowedInTask } from "../../protocol/task-tools";
import { restrictedOptions, type ClaudeOptions } from "yoke/src/drivers/claude-task";

export function taskOptions(base: ClaudeOptions, cwd: string, names: string[] = []): ClaudeOptions {
  return restrictedOptions(base, cwd, names.filter(allowedInTask));
}
