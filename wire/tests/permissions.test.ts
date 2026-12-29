import { expect, it } from "vitest";
import { matchesPermissionScope, permissionScopeKey } from "../src/protocol/permissions";

it("matches every selected scope dimension against the same operation", () => {
  const call = { hostId: "phone", projectId: "app", workspaceId: "one", agentId: "worker" };
  expect(matchesPermissionScope({}, call)).toBe(true);
  expect(matchesPermissionScope({ hostId: "phone", projectId: "app" }, call)).toBe(true);
  expect(matchesPermissionScope({ projectId: "other" }, call)).toBe(false);
  const member = { hostId: "phone", workspaceId: "one", agentId: "worker" };
  expect(matchesPermissionScope(member, call)).toBe(true);
  for (const key of Object.keys(member)) {
    expect(matchesPermissionScope(member, { ...call, [key]: "other" })).toBe(false);
    expect(matchesPermissionScope(member, { ...call, [key]: undefined })).toBe(false);
  }
});

it("uses stable scope keys across clients regardless of property order and rule modes", () => {
  const rule = { workspaceId: "one", agentId: "a", modes: { files: "ask" } };
  const key = permissionScopeKey(rule);
  expect(permissionScopeKey({ agentId: "a", workspaceId: "one" })).toBe(key);
  expect(permissionScopeKey({ workspaceId: "one" })).not.toBe(key);
  expect(permissionScopeKey({ projectId: "one" })).not.toBe(permissionScopeKey({ hostId: "one" }));
});
