import { z } from "zod";
import { MODEL_OPTIONS, type ModelOption } from "../presets";
import type { SessionConfig } from "./session";

export type TaskModel = { model: string; effort?: string };

export const taskName = z.string().trim().min(1).max(160);
export const taskRequest = z.object({
  name: taskName,
  hostId: z.string().min(1),
  model: z.string().min(1),
  effort: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
});

export function taskConfig(
  model: string,
  input: Partial<SessionConfig>,
  models: readonly ModelOption[] = MODEL_OPTIONS,
): SessionConfig {
  const backend = (models.find((m) => m.id === model) ?? MODEL_OPTIONS.find((m) => m.id === model))
    ?.backend;
  if ((backend !== "claude" && backend !== "codex") || (input.backend && input.backend !== backend))
    throw Error("This model cannot run a restricted conversation");
  return {
    task: true,
    cwd: "",
    backend,
    model,
    effort: input.effort,
    fast: input.fast,
    providerEnv: input.providerEnv,
    ...(backend === "claude" && { permissionMode: "dontAsk" }),
  };
}
