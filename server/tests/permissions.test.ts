import { expect, it, vi } from "vitest";
import type { PermissionPolicy } from "../core/permissions/policy";
import { Permissions, type PermissionSubject } from "../core/permissions/service";
import type { PermissionRequest, PermissionsState } from "agent-team-wire/protocol/permissions";
import { setupProjects } from "./projectHarness";

function fixture() {
  let stored: PermissionPolicy | undefined;
  let state!: PermissionsState;
  const errors: string[] = [];
  const storage = {
    load: () => stored,
    save: vi.fn((policy: PermissionPolicy) => {
      stored = policy;
    }),
    changed: (s: PermissionsState) => {
      state = s;
    },
  };
  const p = new Permissions(storage);
  const request = (msg: PermissionRequest, authorized = true) =>
    p.route(
      msg,
      (response) => {
        const result = response as
          PermissionsState | { type: "permissions_error"; message: string };
        if (result.type === "permissions_state") state = result;
        else errors.push(result.message);
      },
      () => authorized,
    );
  request({ type: "permissions_list" });
  const subject: PermissionSubject = {
    agentId: "a",
    workspaceId: "w",
    projectId: "project",
    agentName: "Lead",
    hostId: "linux",
    action: "dispatch",
    target: "start_session · /repo",
    valid: () => true,
  };
  return { p, request, storage, errors, state: () => state, subject };
}

it("combines project and target restrictions, rejects stale/unauthorized edits and persists rules only", async () => {
  const { p, request, state, storage, errors, subject } = fixture();
  const deny = {
    type: "permissions_set",
    revision: 0,
    rule: { hostId: "linux", modes: { dispatch: "deny" } },
  } as const;
  request(deny, false);
  expect(storage.save).not.toHaveBeenCalled();
  request(deny);
  request(deny);
  expect(errors).toHaveLength(2);
  request({
    type: "permissions_set",
    revision: 1,
    rule: { projectId: "project", modes: { dispatch: "ask" } },
  });
  await expect(p.authorize(subject)).rejects.toThrow(/denied/);
  const pending = p.authorize({ ...subject, hostId: "windows" });
  expect(state().pending).toHaveLength(1);
  request({ type: "permissions_decide", id: state().pending[0].id, decision: "once" });
  expect((await pending)()).toBe(true);
  const again = p.authorize({ ...subject, hostId: "windows" });
  request({ type: "permissions_revoke", id: "all" });
  await expect(again).rejects.toThrow();
  const restarted = new Permissions(storage);
  expect(storage.save).toHaveBeenCalledTimes(2);
  await expect(restarted.authorize(subject)).rejects.toThrow();
  expect((await restarted.authorize({ ...subject, projectId: "p2", hostId: "windows" }))()).toBe(
    true,
  );
  p.close();
  restarted.close();
});
it("binds a short approval to the exact caller, destination and operation and closes on timeout", async () => {
  vi.useFakeTimers();
  const { p, request, state, subject } = fixture();
  try {
    request({ type: "permissions_set", revision: 0, rule: { modes: { dispatch: "ask" } } });
    const first = p.authorize(subject);
    request({ type: "permissions_decide", id: state().pending[0].id, decision: "15m" });
    const firstAlive = await first;
    expect(firstAlive()).toBe(true);
    expect((await p.authorize(subject))()).toBe(true);
    const others = [
      p.authorize({ ...subject, agentId: "b" }),
      p.authorize({ ...subject, target: "stop_session" }),
      p.authorize({ ...subject, hostId: "tablet" }),
    ];
    expect(state().pending).toHaveLength(3);
    const done = Promise.allSettled(others);
    vi.advanceTimersByTime(45001);
    expect((await done).every((x) => x.status === "rejected")).toBe(true);
    expect(firstAlive()).toBe(true);
    vi.advanceTimersByTime(900000);
    expect(firstAlive()).toBe(false);
    expect(state().active).toHaveLength(0);
  } finally {
    p.close();
    vi.useRealTimers();
  }
});
it("rechecks identity before approval and keeps the prior policy if saving fails", async () => {
  const { p, state, storage, subject, request } = fixture();
  request({ type: "permissions_set", revision: 0, rule: { modes: { dispatch: "ask" } } });
  let live = true;
  const result = p.authorize({ ...subject, valid: () => live });
  const id = state().pending[0].id;
  live = false;
  request({ type: "permissions_decide", id, decision: "15m" });
  await expect(result).rejects.toThrow();
  expect(state().active).toHaveLength(0);
  storage.save.mockImplementationOnce(() => {
    throw Error("storage error");
  });
  request({ type: "permissions_set", revision: 1, rule: { modes: {} } });
  expect(state().rules).toHaveLength(1);
  expect(state().revision).toBe(1);
  p.close();
});
it("enforces device and member rules on installed project tools without changing other members", async () => {
  const h = setupProjects();
  const { p, request, state } = fixture();
  const { lead } = h.create("App");
  const agentId = [...lead.agents.keys()][0];
  h.manager.setPermissions(p);
  request({
    type: "permissions_set",
    revision: 0,
    rule: { hostId: "tablet", modes: { files: "deny" } },
  });
  await expect(h.call(lead, "list_device_dir", { host_id: "tablet" })).rejects.toThrow(
    /permission denied/,
  );
  request({
    type: "permissions_set",
    revision: 1,
    rule: { workspaceId: lead.id, agentId, modes: { project: "ask" } },
  });
  const result = h.call(lead, "write_objective", { id: "app/test", title: "Test", goal: "verify" });
  expect(state().pending[0]).toMatchObject({ workspaceId: lead.id, agentId, action: "project" });
  request({ type: "permissions_decide", id: state().pending[0].id, decision: "deny" });
  await expect(result).rejects.toThrow();
  expect(h.objectives()).toHaveLength(0);
  const interrupted = h.call(lead, "write_objective", {
    id: "app/test",
    title: "Test",
    goal: "verify",
  });
  expect(state().pending).toHaveLength(1);
  h.session(lead).emit("runState", "idle");
  await expect(interrupted).rejects.toThrow();
  expect(state().pending).toHaveLength(0);
  p.close();
});
