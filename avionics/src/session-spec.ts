import { isDeepStrictEqual } from "node:util";
import { unsupportedPolicy } from "./policy";
import type { ConfigureResult, SessionPatch, SessionSnapshot, SessionSpec } from "./types";

export function snapshotSpec({ mcpServers: _, ...spec }: SessionSpec): SessionSnapshot["spec"] {
  if (spec.env) spec.env = { ...spec.env };
  if (spec.policy) spec.policy = { ...spec.policy };
  return spec;
}

export function openSessionSpec(spec: SessionSpec, mcpServers = spec.mcpServers): SessionSpec {
  const settings = snapshotSpec(spec);
  const error = unsupportedPolicy(settings.policy);
  if (error) throw error;
  return { ...settings, mcpServers };
}

export function configureSession(
  spec: SessionSpec,
  patch: SessionPatch,
  apply: (next: SessionSpec) => void,
): Promise<ConfigureResult> {
  const { model, effort, fast, systemPrompt, policy: requested } = { ...spec, ...patch };
  const policy = requested && { ...requested };
  const error = unsupportedPolicy(policy);
  if (error) return Promise.reject(error);
  const goal = patch.goal === undefined ? spec.goal : (patch.goal ?? undefined);
  const env = patch.env === undefined ? spec.env : patch.env ? { ...patch.env } : undefined;
  const sameEnv = isDeepStrictEqual(env, spec.env);
  if (
    !sameEnv ||
    goal !== spec.goal ||
    model !== spec.model ||
    effort !== spec.effort ||
    fast !== spec.fast ||
    systemPrompt !== spec.systemPrompt ||
    !isDeepStrictEqual(policy, spec.policy)
  ) {
    apply({
      ...spec,
      model,
      effort,
      fast,
      systemPrompt,
      goal,
      policy,
      env: sameEnv ? spec.env : env,
    });
  }
  return Promise.resolve({ applied: "next_turn" });
}
