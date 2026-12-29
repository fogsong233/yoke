import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { Channel } from "agent-team-wire/protocol/channel";
import type { PermissionsState } from "agent-team-wire/protocol/permissions";
import { LocalCenter } from "../local/center";
import type { ProjectManager } from "../core/project/manager";
import { historyOf } from "../local/workspace/state";

const token = randomBytes(32).toString("base64url");
const auth = `[auth]
username = "tester"
password = "owner"
session_secret = "local-secret"
[nodes.phone]
token_sha256 = "${createHash("sha256").update(token).digest("hex")}"
`;
const rule = { hostId: "phone", modes: { transfer: "ask", history: "deny" } };
const set = { type: "permissions_set", rule, revision: 0 };

const roots: string[] = [];
const sockets = new Set<WebSocket>();
let center: LocalCenter | undefined;
function stop() {
  for (const socket of sockets) socket.terminate();
  sockets.clear();
  center?.close();
  center = undefined;
}
afterEach(() => {
  stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

async function start(login: boolean, root = mkdtempSync(join(tmpdir(), "yoke-permissions-"))) {
  if (!roots.includes(root)) roots.push(root);
  const web = join(root, "web");
  mkdirSync(web, { recursive: true });
  writeFileSync(join(web, "index.html"), "ok");
  writeFileSync(
    join(root, "config.toml"),
    `[server]
host = "127.0.0.1"
[node]
enabled = false
${login ? auth : ""}`,
  );
  center = new LocalCenter(0, root, web);
  const address = "127.0.0.1:" + (await center.listening);
  const permissions = (center as unknown as { projects: ProjectManager }).projects.permissions!;
  async function browser(headers: Record<string, string> = {}) {
    if (login) {
      const response = await fetch("http://" + address + "/login", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "username=tester&password=owner",
        redirect: "manual",
      });
      headers.Cookie = response.headers.get("set-cookie")!.split(";")[0];
    }
    const socket = new WebSocket("ws://" + address, { headers });
    sockets.add(socket);
    const states: PermissionsState[] = [];
    const errors: string[] = [];
    let capabilities: { permissions?: boolean } | undefined;
    socket.on("message", (raw) => {
      const msg = JSON.parse((raw as Buffer).toString()) as
        | PermissionsState
        | { type: "init"; config: { capabilities: { permissions?: boolean } } }
        | { type: "permissions_error"; message: string };
      if (msg.type === "permissions_state") states.push(msg);
      if (msg.type === "init") capabilities = msg.config.capabilities;
      if (msg.type === "permissions_error") errors.push(msg.message);
    });
    await vi.waitFor(() => expect(capabilities).toBeDefined());
    return {
      socket,
      states,
      errors,
      capabilities,
      send: (body: unknown) => socket.send(JSON.stringify(body)),
    };
  }
  return { address, root, browser, permissions };
}

it("routes owner requests, pushes live approvals to other owners and restores only durable rules", async () => {
  const { address, root, browser, permissions } = await start(true);
  const first = await browser();
  const other = await browser();
  expect(first.capabilities?.permissions).toBe(true);
  const device = new WebSocket("ws://" + address + "/api/node", {
    headers: { "X-Agent-Node": "phone", Authorization: "Bearer " + token },
  });
  sockets.add(device);
  const channel = new Channel(
    () => {},
    () => {},
  );
  device.on("open", () => channel.attach(device));
  await vi.waitFor(() => expect(channel.connected).toBe(true));
  await expect(channel.call("permissions_set", set, 1000)).rejects.toThrow();
  first.send({ type: "permissions_list" });
  await vi.waitFor(() => expect(first.states.at(-1)).toMatchObject({ revision: 0, rules: [] }));
  first.send(set);
  await vi.waitFor(() => expect(other.states.at(-1)).toMatchObject({ revision: 1, rules: [rule] }));
  const subject = {
    workspaceId: "work",
    agentId: "member",
    agentName: "Worker",
    hostId: "phone",
    action: "transfer" as const,
    target: "document",
    valid: () => true,
  };
  const waiting = permissions.authorize(subject);
  await vi.waitFor(() => expect(other.states.at(-1)?.pending).toHaveLength(1));
  other.send({
    type: "permissions_decide",
    id: other.states.at(-1)!.pending[0].id,
    decision: "15m",
  });
  const valid = await waiting;
  expect(valid()).toBe(true);
  await vi.waitFor(() => expect(first.states.at(-1)?.active).toHaveLength(1));
  const expires = first.states.at(-1)!.active[0].expiresAt;
  other.socket.terminate();
  const reconnected = await browser();
  reconnected.send({ type: "permissions_list" });
  await vi.waitFor(() => expect(reconnected.states.at(-1)?.active[0]?.expiresAt).toBe(expires));
  const pending = permissions.authorize({ ...subject, target: "next" }).catch(() => false);
  await vi.waitFor(() => expect(first.states.at(-1)?.pending).toHaveLength(1));
  expect(historyOf(root).loadPermissions()).toEqual({ revision: 1, rules: [rule] });
  stop();
  expect(await pending).toBe(false);
  expect(valid()).toBe(false);
  const reopened = await (await start(true, root)).browser();
  reopened.send({ type: "permissions_list" });
  await vi.waitFor(() =>
    expect(reopened.states.at(-1)).toEqual({
      type: "permissions_state",
      revision: 1,
      rules: [rule],
      active: [],
      pending: [],
    }),
  );
  reopened.send(set);
  await vi.waitFor(() => expect(reopened.errors).toHaveLength(1));
  expect(historyOf(root).loadPermissions()).toEqual({ revision: 1, rules: [rule] });
});

it("only trusts direct loopback browsers when local login is disabled", async () => {
  const { browser } = await start(false);
  const owner = await browser();
  const proxied = await browser({ "X-Forwarded-For": "192.0.2.1" });
  expect(owner.capabilities?.permissions).toBe(true);
  expect(proxied.capabilities?.permissions).toBeUndefined();
  proxied.send(set);
  await vi.waitFor(() => expect(proxied.errors).toHaveLength(1));
  owner.send(set);
  await vi.waitFor(() => expect(owner.states.at(-1)).toMatchObject({ revision: 1, rules: [rule] }));
  expect(proxied.states).toHaveLength(0);
});
