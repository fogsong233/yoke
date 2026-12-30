import {
  matchesPermissionScope,
  permissionActions,
  permissionScopeKey,
  type PermissionAction,
  type PermissionMode,
  type PermissionRule,
  type PermissionScope,
} from "yoke-wire/protocol/permissions";

export type Modes = PermissionRule["modes"];
export const presets = {
  Default: {},
  "Ask first": Object.fromEntries(
    permissionActions.filter((key) => key !== "view").map((key) => [key, "ask"]),
  ),
  "Read only": {
    input: "deny",
    transfer: "deny",
    dispatch: "deny",
    message: "deny",
    project: "deny",
  },
  "Block all": Object.fromEntries(permissionActions.map((key) => [key, "deny"])),
} satisfies Record<string, Modes>;

export function scopeKind(scope: PermissionScope) {
  if (scope.agentId) return "Agent";
  if (scope.workspaceId) return "Session";
  if (scope.projectId) return "Project";
  return scope.hostId ? "Device" : "Global";
}

export function sameModes(a: Modes, b: Modes) {
  return permissionActions.every((key) => (a[key] ?? "default") === (b[key] ?? "default"));
}

export function setMode(modes: Modes, action: PermissionAction, mode: PermissionMode): Modes {
  const next = { ...modes };
  if (mode === "default") delete next[action];
  else next[action] = mode;
  return next;
}

export function inheritedRestrictions(
  rules: readonly PermissionRule[],
  scope: PermissionScope,
  modes: Modes,
  workspaceProjectId?: string,
) {
  const subject = { ...scope, projectId: scope.projectId ?? workspaceProjectId };
  const key = permissionScopeKey(scope);
  const inherited: Partial<Record<PermissionAction, PermissionRule>> = {};
  for (const rule of rules) {
    if (permissionScopeKey(rule) === key || !matchesPermissionScope(rule, subject)) continue;
    for (const action of permissionActions) {
      const local = modes[action] ?? "default";
      const mode = rule.modes[action];
      if (local === "deny" || inherited[action]?.modes[action] === "deny") continue;
      if (mode === "deny" || (mode === "ask" && local === "default" && !inherited[action]))
        inherited[action] = rule;
    }
  }
  return inherited;
}
