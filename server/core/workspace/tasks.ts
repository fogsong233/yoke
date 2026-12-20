import type { Workspace } from "./workspace";
import { AGENT_PRESETS, findModelOption, type ModelOption } from "agent-team-wire/presets";
import type { TaskModel } from "agent-team-wire/protocol/task";

export function initializeTask(
  w: Workspace,
  { model, effort }: TaskModel,
  providerEnv?: Record<string, string>,
  models?: readonly ModelOption[],
) {
  const { name, avatar, color } = AGENT_PRESETS[0];
  w.task = true;
  w.addAgent(name, model, avatar, color, {
    providerEnv,
    effort: effort ?? findModelOption(model, models)?.effort,
  });
}
