import { expect, it } from "vitest";
import type { PermissionRule } from "agent-team-wire/protocol/permissions";
import {
  inheritedRestrictions,
  presets,
  sameModes,
  scopeKind,
  setMode,
} from "../src/permissions/policy";

it("treats the default as removal and leaves the selected preset unchanged", () => {
  const readonly = presets["Read only"];
  const withApproval = setMode(readonly, "input", "ask");
  const cleared = setMode(withApproval, "input", "default");
  expect(readonly.input).toBe("deny");
  expect(withApproval.input).toBe("ask");
  expect(cleared).not.toHaveProperty("input");
  expect(sameModes(cleared, { ...cleared, input: "default" })).toBe(true);
  expect(sameModes(cleared, readonly)).toBe(false);
});

it("shows the strictest inherited rule without including the rule being edited", () => {
  const scope = { hostId: "phone", workspaceId: "build", agentId: "worker" };
  const global: PermissionRule = { modes: { files: "ask", dispatch: "ask", transfer: "ask" } };
  const project: PermissionRule = { projectId: "app", modes: { files: "deny", project: "ask" } };
  const device: PermissionRule = { hostId: "phone", modes: { transfer: "deny" } };
  const rules: PermissionRule[] = [
    global,
    project,
    device,
    { ...scope, modes: { history: "deny" } },
    { workspaceId: "other", agentId: "worker", modes: { view: "deny" } },
    { hostId: "desktop", modes: { input: "deny" } },
    { projectId: "other", modes: { message: "deny" } },
  ];
  expect(scopeKind(scope)).toBe("Agent");
  for (const order of [rules, [...rules].reverse()]) {
    expect(
      inheritedRestrictions(
        order,
        scope,
        { dispatch: "ask", project: "deny", transfer: "ask" },
        "app",
      ),
    ).toEqual({ files: project, transfer: device });
  }
});

it("keeps device-specific and agent-specific overrides out of incomplete scopes", () => {
  const device: PermissionRule = { hostId: "phone", modes: { input: "deny" } };
  const agent: PermissionRule = { workspaceId: "w", agentId: "a", modes: { files: "ask" } };
  const rules = [device, agent];
  expect(inheritedRestrictions(rules, {}, {})).toEqual({});
  expect(inheritedRestrictions(rules, { workspaceId: "w" }, {})).toEqual({});
  expect(inheritedRestrictions(rules, { workspaceId: "w", hostId: "phone" }, {})).toEqual({
    input: device,
  });
});
