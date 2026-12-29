import { z } from "zod";
import {
  matchesPermissionScope,
  permissionRule,
  permissionScopeKey,
  type PermissionAction,
  type PermissionMode,
  type PermissionRule,
  type PermissionScope,
} from "agent-team-wire/protocol/permissions";

export const policySchema = z.strictObject({
  revision: z.int().nonnegative(),
  rules: z.array(permissionRule).max(512),
});
export type PermissionPolicy = z.infer<typeof policySchema>;

export function permissionMode(
  policy: PermissionPolicy,
  subject: PermissionScope & { action: PermissionAction },
): PermissionMode {
  let ask = false;
  for (const rule of policy.rules) {
    if (!matchesPermissionScope(rule, subject)) continue;
    const mode = rule.modes[subject.action];
    if (mode === "deny") return "deny";
    if (mode === "ask") ask = true;
  }
  return ask ? "ask" : "default";
}

export function updatePolicy(policy: PermissionPolicy, revision: number, rule: PermissionRule) {
  if (revision !== policy.revision) throw Error("Permissions changed. Refresh and try again.");
  const key = permissionScopeKey(rule);
  const rules = policy.rules.filter((r) => permissionScopeKey(r) !== key);
  const modes = Object.fromEntries(Object.entries(rule.modes).filter(([, v]) => v !== "default"));
  if (Object.keys(modes).length) rules.push({ ...rule, modes });
  return policySchema.parse({ revision: policy.revision + 1, rules });
}
