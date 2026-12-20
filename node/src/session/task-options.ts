import { allowedInTask } from "agent-team-wire/protocol/task-tools";
import { restrictedOptions, type ClaudeOptions } from "yoke/compat";

export function taskOptions(base: ClaudeOptions, cwd: string, names: string[] = []): ClaudeOptions {
  return restrictedOptions(base, cwd, names.filter(allowedInTask));
}
