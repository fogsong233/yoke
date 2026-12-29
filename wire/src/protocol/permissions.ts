import { z } from "zod";

const id = z.string().min(1).max(256);
export const permissionActions = [
  "view",
  "input",
  "files",
  "transfer",
  "dispatch",
  "message",
  "history",
  "project",
] as const;
export type PermissionAction = (typeof permissionActions)[number];
export type PermissionMode = "default" | "ask" | "deny";
export const permissionRule = z
  .strictObject({
    hostId: id.optional(),
    projectId: id.optional(),
    workspaceId: id.optional(),
    agentId: id.optional(),
    modes: z.partialRecord(z.enum(permissionActions), z.enum(["default", "ask", "deny"])),
  })
  .refine((rule) => !rule.agentId || !!rule.workspaceId)
  .refine((rule) => !rule.projectId || !rule.workspaceId);
export type PermissionRule = z.infer<typeof permissionRule>;
export type PermissionScope = Omit<PermissionRule, "modes">;

export function permissionScopeKey({ hostId, projectId, workspaceId, agentId }: PermissionScope) {
  return JSON.stringify([hostId, projectId, workspaceId, agentId]);
}

export function matchesPermissionScope(rule: PermissionScope, subject: PermissionScope) {
  return (
    (rule.hostId === undefined || rule.hostId === subject.hostId) &&
    (rule.projectId === undefined || rule.projectId === subject.projectId) &&
    (rule.workspaceId === undefined || rule.workspaceId === subject.workspaceId) &&
    (rule.agentId === undefined || rule.agentId === subject.agentId)
  );
}

export const permissionRequest = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("permissions_list") }),
  z.strictObject({
    type: z.literal("permissions_set"),
    revision: z.int().nonnegative(),
    rule: permissionRule,
  }),
  z.strictObject({
    type: z.literal("permissions_decide"),
    id: z.uuid(),
    decision: z.enum(["once", "15m", "deny"]),
  }),
  z.strictObject({ type: z.literal("permissions_revoke"), id: z.uuid().or(z.literal("all")) }),
]);
export type PermissionRequest = z.infer<typeof permissionRequest>;
export interface PermissionEntry {
  id: string;
  workspaceId: string;
  agentId: string;
  agentName: string;
  hostId: string;
  action: PermissionAction;
  target: string;
  expiresAt: number;
}
export interface PermissionsState {
  type: "permissions_state";
  revision: number;
  rules: PermissionRule[];
  pending: PermissionEntry[];
  active: PermissionEntry[];
}
export type PermissionsError = { type: "permissions_error"; message: string };
