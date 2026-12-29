import assert from "node:assert/strict";
import { test } from "node:test";
import type { WebSocket } from "@cloudflare/workers-types";
import type { PermissionsState, PermissionsError } from "agent-team-wire/protocol/permissions";
import { RemoteHost } from "../core/remote";
import { Panel } from "./panel";
import { Store } from "./store";
import { database } from "./test-database";

const rule = { workspaceId: "work", agentId: "member", modes: { files: "ask", history: "deny" } };
const set = { type: "permissions_set", revision: 0, rule };
const list = { type: "permissions_list" };

void test("new and restored hosted leads use the same member policy", async (t) => {
  const { state } = database(t);
  const host = new RemoteHost("alpha", "alpha", undefined, () => {});
  Object.defineProperty(host, "connected", { value: true });
  const open = () => new Panel(new Map([[host.id, host]]), new Store(state));
  const panel = open();
  panel.projects.manager.permissions!.route(
    { type: "permissions_set", revision: 0, rule: { modes: { history: "deny" } } },
    () => {},
    () => true,
  );
  const project = panel.projects.manager.create("A", "/a", undefined, host.id);
  const check = async (p: Panel) => {
    const lead = p["workspaces"].get(project.leadWorkspaceId!)!;
    const session = [...lead.agents.values()][0].session as ReturnType<typeof host.restoreSession>;
    const read = session.tools!.tools.find((tool) => tool.name === "read_session")!;
    await assert.rejects(read.handler({ session_id: lead.id }), /permission denied/);
  };
  await check(panel);
  await check(open());
});

function setup(store: Store) {
  const signedIn = new Set<WebSocket>();
  const panel = new Panel(new Map(), store, undefined, (socket) => signedIn.has(socket));
  function connect() {
    const states: PermissionsState[] = [];
    const errors: string[] = [];
    let enabled = false;
    const socket = {
      readyState: 1,
      send(frame: string) {
        const msg = JSON.parse(frame) as
          | PermissionsState
          | PermissionsError
          | {
              type: "init";
              config: { capabilities: { permissions?: boolean } };
            };
        if (msg.type === "init") enabled = msg.config.capabilities.permissions === true;
        if (msg.type === "permissions_state") states.push(msg);
        if (msg.type === "permissions_error") errors.push(msg.message);
      },
    } as unknown as WebSocket;
    signedIn.add(socket);
    panel.connect(socket);
    assert.ok(enabled);
    return {
      states,
      errors,
      send: (body: unknown) => panel.receive(socket, JSON.stringify(body)),
      signOut: () => signedIn.delete(socket),
      disconnect: () => panel.disconnect(socket),
    };
  }
  return { panel, connect, permissions: panel.projects.manager.permissions! };
}

void test("hosted policy survives reopening while approvals, timers and temporary grants do not", async (t) => {
  const { state } = database(t);
  const store = new Store(state);
  const { connect, permissions } = setup(store);
  const root = connect(),
    other = connect(),
    expired = connect(),
    closed = connect();
  expired.signOut();
  closed.disconnect();
  await expired.send(set);
  await closed.send(set);
  await root.send(list);
  assert.equal(root.states.at(-1)?.revision, 0);
  await root.send(set);
  assert.deepEqual(other.states.at(-1)?.rules, [rule]);
  const subject = {
    workspaceId: "work",
    agentId: "member",
    agentName: "Member",
    hostId: "node",
    action: "files" as const,
    target: "notes",
    valid: () => true,
  };
  const pending = permissions.authorize(subject);
  const id = other.states.at(-1)!.pending[0].id;
  await other.send({ type: "permissions_decide", id, decision: "15m" });
  const granted = await pending;
  assert.ok(granted());
  const expires = root.states.at(-1)!.active[0].expiresAt;
  other.disconnect();
  const next = connect();
  await next.send(list);
  assert.equal(next.states.at(-1)?.active[0].expiresAt, expires);
  const awaiting = permissions.authorize({ ...subject, target: "reports" }).catch(() => false);
  assert.equal(next.states.at(-1)?.pending.length, 1);
  assert.equal(expired.states.length, 0);
  assert.equal(closed.states.length, 0);
  assert.deepEqual(store.loadPermissions(), { revision: 1, rules: [rule] });
  permissions.close();
  assert.equal(await awaiting, false);
  assert.ok(!granted());
  const reopened = setup(new Store(state)).connect();
  await reopened.send(list);
  assert.deepEqual(reopened.states.at(-1), {
    type: "permissions_state",
    revision: 1,
    rules: [rule],
    active: [],
    pending: [],
  });
});

void test("hosted storage failures cannot publish an uncommitted policy, and host changes invalidate live grants", async (t) => {
  const { state, db } = database(t);
  const { connect, panel, permissions } = setup(new Store(state));
  const owner = connect(),
    other = connect();
  db.exec(
    "CREATE TRIGGER deny_write BEFORE INSERT ON permission_policy BEGIN SELECT RAISE(ABORT,'write failed'); END;",
  );
  await owner.send(set);
  assert.equal(owner.errors.length, 1);
  assert.equal(owner.states.at(-1)?.revision, 0);
  assert.equal(other.states.length, 0);
  db.exec("DROP TRIGGER deny_write");
  await owner.send(set);
  assert.equal(other.states.at(-1)?.revision, 1);
  const device = new RemoteHost("machine", "Machine", undefined, () => {});
  panel.addHost(device);
  let stopped = false;
  permissions.track(
    {
      workspaceId: "work",
      agentId: "member",
      agentName: "Member",
      hostId: device.id,
      action: "input",
      target: "desktop",
      valid: () => panel.hosts.has(device.id),
    },
    Date.now() + 10000,
    () => {
      stopped = true;
    },
  );
  assert.equal(other.states.at(-1)?.active.length, 1);
  panel.removeHost(device.id);
  await Promise.resolve();
  assert.equal(stopped, true);
  assert.equal(other.states.at(-1)?.active.length, 0);
  permissions.close();
});
