import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { z } from "zod";
import {
  pluginApproval,
  pluginFetchReply,
  pluginState,
  webAppResponse,
  widgetActionReply,
  widgetPatch,
  workspaceView,
  type PluginNodeRequest,
  type PluginScope,
} from "agent-team-wire/protocol/plugin";
import { webAppFramePath } from "agent-team-wire/protocol/web-app-frame";
import { Plugins } from "../../node/src/plugins/runtime";
import { ExecutionNode } from "../../scripts/device-runtime";
import { FakeHost } from "../tests/fakes";
import { startLocalWorker } from "./test-worker";

const frame = z.looseObject({ type: z.string(), workspaceId: z.string().optional() });
const workspace = z.object({
  id: z.string(),
  name: z.string(),
  view: workspaceView.optional(),
  portable: z.boolean().optional(),
  agents: z.array(z.unknown()),
});

async function fixture(t: TestContext, portable = false) {
  process.env.VITEST = "1";
  process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";
  const base = await mkdtemp(join(tmpdir(), "cf-project-plugin-"));
  const root = join(base, "project");
  await mkdir(root);
  execFileSync("git", ["init", "-q", root]);
  await cp(
    fileURLToPath(new URL("../../node/tests/fixtures/project-plugin", import.meta.url)),
    join(root, ".agent-team"),
    { recursive: true },
  );
  const label = "desktop";
  const password = randomBytes(32).toString("base64url");
  const token = randomBytes(32).toString("base64url");
  const plugins = new Plugins(base);
  class PluginHost extends FakeHost {
    override getInfo() {
      return { ...super.getInfo(), plugins: 1 as const };
    }
    pluginRequest(scope: PluginScope, request: PluginNodeRequest) {
      return plugins.request(scope, request);
    }
  }
  const device = new PluginHost();
  const start = () =>
    startLocalWorker("server/cloudflare/worker.ts", {
      config: "server/cloudflare/wrangler.jsonc",
      ip: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      local: true,
      persist: true,
      persistTo: join(base, "storage"),
      logLevel: "error",
      envFiles: [],
      vars: {
        PANEL_TOKEN: password,
        AGENT_TEAM_STUN: "",
        NODE_HASHES: JSON.stringify({
          [label]: createHash("sha256").update(token).digest("hex"),
        }),
      },
      experimental: {
        disableDevRegistry: true,
        disableExperimentalWarning: true,
        watch: false,
        showInteractiveDevSession: false,
      },
    });
  let running = await start();
  const sockets = new Set<WebSocket>();
  let node: ExecutionNode | undefined;
  const disconnect = () => {
    for (const ui of sockets) ui.terminate();
    sockets.clear();
    node?.close();
    node = undefined;
  };
  t.after(async () => {
    disconnect();
    plugins.close();
    await running.stop();
    await rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  async function connect(attach = false, loggedIn = true) {
    const address = "127.0.0.1:" + running.port;
    const origin = "http://" + address;
    let headers: Record<string, string> = {
      Authorization: "Basic " + Buffer.from("panel:" + password).toString("base64"),
    };
    if (loggedIn) {
      const login = await fetch(origin + "/login", {
        method: "POST",
        headers: { Origin: origin },
        body: new URLSearchParams({ password }),
        redirect: "manual",
      });
      assert.equal(login.status, 303);
      const cookie = login.headers.get("set-cookie")?.split(";")[0];
      assert.ok(cookie);
      headers = { Cookie: cookie };
    }
    const ui = new WebSocket("ws://" + address, { origin, headers });
    sockets.add(ui);
    const frames: z.infer<typeof frame>[] = [];
    ui.on("message", (raw: Buffer) => frames.push(frame.parse(JSON.parse(raw.toString()))));
    await once(ui, "open");
    if (attach) {
      await writeFile(
        join(base, "config.toml"),
        "[server]\nenabled = false\n[node]\n" +
          `enabled = true\nportable = ${portable}\nid = "desktop"\nurl = "ws://` +
          address +
          '/api/node"\ntoken = "' +
          token +
          '"\n',
      );
      node = new ExecutionNode(base, device);
    }
    const wait = async (
      type: string,
      from = 0,
      predicate?: (f: z.infer<typeof frame>) => boolean,
    ) => {
      for (let retries = 0; retries < 350; retries++) {
        const result = frames
          .slice(from)
          .find((f) => f.type === type && (!predicate || predicate(f)));
        if (result) return result;
        await sleep(20);
      }
      assert.fail("Missing " + type + ": " + JSON.stringify(frames.slice(from)).slice(-2500));
    };
    return {
      wait,
      frames,
      frame: () => fetch(origin + webAppFramePath, { headers }),
      cursor: () => frames.length,
      async send(
        body: Record<string, unknown>,
        type: string,
        predicate?: (f: z.infer<typeof frame>) => boolean,
      ) {
        const from = frames.length;
        ui.send(JSON.stringify(body));
        return wait(type, from, predicate);
      },
    };
  }
  const online = async (panel: Awaited<ReturnType<typeof connect>>) =>
    panel.wait(
      "hosts_update",
      0,
      (f) =>
        z
          .array(z.object({ id: z.string(), connected: z.boolean() }))
          .safeParse(f.hosts)
          .data?.some((h) => h.id === label && h.connected) === true,
    );
  return {
    root,
    label,
    device,
    connect,
    online,
    restart: async () => {
      disconnect();
      await running.stop();
      running = await start();
    },
  };
}

void test("Cloudflare routes plugin tools and human actions and replays a patched view after restart", async (t) => {
  const { root, label, device, connect, online, restart } = await fixture(t);
  const panel = await connect(true);
  await online(panel);
  const update = await panel.send(
    { type: "create_project", hostId: label, name: "Demo", path: root },
    "project_updated",
  );
  const project = z.object({ leadWorkspaceId: z.string() }).parse(update.project);
  for (let attempt = 0; attempt < 80 && !device.lastSession?.panelTools; attempt++) await sleep(25);
  const lead = device.lastSession;
  assert.ok(lead?.panelTools);
  const control = (name: string, args: Record<string, unknown> = {}) => {
    const tool = lead.panelTools!.tools.find((item) => item.name === name);
    assert.ok(tool);
    return tool.handler(args);
  };
  const applied: unknown = JSON.parse(await control("plugin_apply"));
  const approval = z.object({ approval: pluginApproval }).parse(applied).approval;
  const denied = await panel.send(
    { type: "plugin_apply", workspaceId: project.leadWorkspaceId },
    "error",
  );
  assert.match(String(denied.message), /Unsupported/);
  const decision = {
    type: "plugin_decide",
    workspaceId: project.leadWorkspaceId,
    id: approval.id,
    hash: approval.hash,
    decision: "approve",
  };
  await panel.send({ ...decision, hash: "0".repeat(64) }, "error");
  await panel.send(decision, "plugin_changed");
  const channel = workspace.parse(
    (
      await panel.send(
        {
          type: "create_workspace",
          hostId: label,
          name: "Cockpit",
          path: root,
        },
        "workspace_created",
        (f) => workspace.safeParse(f.workspace).data?.name === "Cockpit",
      )
    ).workspace,
  );
  await control("plugin_bind_workspace", {
    workspaceId: channel.id,
    view: { viewId: "cockpit", mode: "split" },
  });
  const read = async (p: typeof panel) =>
    pluginState.parse(
      await p.send({ type: "plugin_state", workspaceId: channel.id }, "plugin_state"),
    );
  const view = (await read(panel)).view!;
  assert.equal(view.revision, 0);
  const clientId = crypto.randomUUID();
  const ack = await panel.send(
    { type: "send_message", workspaceId: channel.id, content: "/status", clientId },
    "send_ack",
  );
  assert.equal(ack.ok, true);
  assert.deepEqual(lead.sent, []);
  const action = {
    type: "widget_action",
    workspaceId: channel.id,
    widgetId: view.id,
    nodeId: "increment",
    actionId: crypto.randomUUID(),
    revision: view.revision,
  };
  await panel.send(action, "error");
  const patched = widgetPatch.parse(
    await panel.send({ ...action, confirmed: true }, "widget_patch"),
  );
  assert.equal(patched.widget.revision, 1);

  await restart();
  const offline = await connect(false);
  const init = await offline.wait("init");
  assert.deepEqual(
    z
      .array(workspace)
      .parse(init.workspaces)
      .find((w) => w.id === channel.id)?.view,
    { viewId: "cockpit", mode: "split" },
  );
  const restored = await read(offline);
  assert.deepEqual(restored.view, patched.widget);
  assert.equal(restored.summary.hash, approval.hash);
  assert.equal(restored.approvals[0].state, "approved");
  const history = await offline.send(
    { type: "load_messages", workspaceId: channel.id },
    "workspace_messages",
  );
  assert.match(JSON.stringify(history.messages), /All systems operational/);
});

void test("Cloudflare relays portable plugin views, commands, confirmations and events", async (t) => {
  const { root, label, device, connect, online } = await fixture(t, true);
  const panel = await connect(true);
  await online(panel);
  const sandbox = await panel.frame();
  assert.equal(sandbox.status, 200);
  assert.equal(sandbox.headers.get("Connection-Allowlist"), "()");
  assert.match(await sandbox.text(), /sandbox="allow-scripts"/);
  const project = z
    .object({ id: z.string(), leadWorkspaceId: z.string() })
    .parse(
      (
        await panel.send(
          { type: "create_project", hostId: label, name: "Portable", path: root },
          "project_updated",
          (f) => z.object({ leadWorkspaceId: z.string() }).safeParse(f.project).success,
        )
      ).project,
    );
  const lead = device.lastSession;
  assert.ok(lead?.panelTools);
  const control = (name: string, args: Record<string, unknown> = {}) => {
    const tool = lead.panelTools!.tools.find((item) => item.name === name);
    assert.ok(tool);
    return tool.handler(args);
  };
  await control("plugin_stage_write", {
    files: [
      {
        path: ".agent-team/scripts/status.mjs",
        content: 'console.log(JSON.stringify({ text: "Portable status ready" }));',
      },
    ],
  });
  const pending = z
    .object({ approval: pluginApproval })
    .parse(JSON.parse(await control("plugin_apply"))).approval;
  assert.equal(pending.state, "pending");
  const read = async (workspaceId: string) =>
    pluginState.parse(
      await panel.send(
        { type: "plugin_state", workspaceId },
        "plugin_state",
        (f) => f.workspaceId === workspaceId,
      ),
    );
  assert.equal((await read(project.leadWorkspaceId)).approvals[0]?.id, pending.id);

  const shared = await connect(false, false);
  await shared.wait("init");
  const decision = {
    type: "plugin_decide",
    workspaceId: project.leadWorkspaceId,
    id: pending.id,
    hash: pending.hash,
    decision: "approve",
  };
  const rejected = await shared.send({ ...decision, canConfirm: true }, "error");
  assert.match(String(rejected.message), /Sign in/);
  const changed = (f: z.infer<typeof frame>) => f.projectId === project.id;
  const beforeApproval = shared.cursor();
  await panel.send(decision, "plugin_changed", changed);
  await shared.wait("plugin_changed", beforeApproval, changed);
  assert.equal((await read(project.leadWorkspaceId)).summary.hash, pending.hash);

  const beforeStandalone = panel.cursor();
  const standalone = { viewId: "dashboard", mode: "standalone" };
  const { workspaceId } = z
    .object({ workspaceId: z.string() })
    .parse(
      JSON.parse(
        await control("plugin_bind_workspace", { title: "Read-only dashboard", view: standalone }),
      ),
    );
  const created = await panel.wait(
    "workspace_created",
    beforeStandalone,
    (f) => workspace.safeParse(f.workspace).data?.id === workspaceId,
  );
  assert.deepEqual(workspace.parse(created.workspace).view, standalone);
  assert.equal(workspace.parse(created.workspace).portable, true);
  assert.deepEqual(workspace.parse(created.workspace).agents, []);
  assert.equal(device.lastSession, lead);
  assert.equal((await read(workspaceId)).view?.ui.kind, "web_app");
  const rejectedMessage = await panel.send(
    {
      type: "send_message",
      workspaceId,
      content: "/status",
      clientId: crypto.randomUUID(),
    },
    "send_ack",
  );
  assert.equal(rejectedMessage.ok, false);
  assert.match(JSON.stringify(rejectedMessage), /view-only workspace has no conversation agent/);
  await panel.send(
    { type: "archive_workspace", workspaceId },
    "workspace_archived",
    (f) => f.workspaceId === workspaceId,
  );
  await panel.send(
    { type: "delete_workspace", workspaceId },
    "workspace_deleted",
    (f) => f.workspaceId === workspaceId,
  );
  await control("plugin_bind_workspace", {
    workspaceId: project.leadWorkspaceId,
    view: { viewId: "dashboard", mode: "launcher" },
  });
  assert.equal((await read(project.leadWorkspaceId)).view?.ui.kind, "web_app");

  const channel = workspace.parse(
    (
      await panel.send(
        {
          type: "create_workspace",
          hostId: label,
          name: "Dashboard",
          path: root,
        },
        "workspace_created",
        (f) => workspace.safeParse(f.workspace).data?.name === "Dashboard",
      )
    ).workspace,
  );
  assert.equal(channel.portable, true);
  const binding = { viewId: "dashboard", mode: "fullscreen" };
  const beforeBind = shared.cursor();
  await control("plugin_bind_workspace", { workspaceId: channel.id, view: binding });
  await shared.wait(
    "workspace_updated",
    beforeBind,
    (f) => workspace.safeParse(f.workspace).data?.view?.viewId === binding.viewId,
  );
  await shared.wait("plugin_changed", beforeBind, (f) => f.workspaceId === channel.id);
  const state = await read(channel.id);
  assert.equal(state.summary.plugin?.commands[0]?.id, "status");
  const view = state.view;
  assert.ok(view);
  assert.equal(view.ui.kind, "web_app");
  assert.equal(view.hash, pending.hash);
  const forbidden = await panel.send(
    { type: "plugin_state", workspaceId: channel.id, hostId: "different-device" },
    "error",
  );
  assert.match(String(forbidden.message), /belongs to another device/);
  const assetRequest = {
    type: "plugin_web_app",
    workspaceId: channel.id,
    widgetId: view.id,
    hash: view.hash,
  };
  const assets = webAppResponse.parse(await panel.send(assetRequest, "plugin_web_app"));
  assert.equal(assets.bundle.entry, "index.html");
  assert.match(
    Buffer.from(assets.bundle.assets[assets.bundle.entry], "base64").toString(),
    /Dashboard|Operations/i,
  );

  const beforeSlash = panel.cursor();
  const slash = {
    type: "send_message",
    workspaceId: project.leadWorkspaceId,
    content: "/status",
    clientId: crypto.randomUUID(),
  };
  const ack = await panel.send(slash, "send_ack");
  assert.equal(ack.ok, true);
  const commandMessage = await panel.wait(
    "new_message",
    beforeSlash,
    (f) => f.workspaceId === project.leadWorkspaceId,
  );
  assert.match(JSON.stringify(commandMessage.message), /Portable status ready/);
  const beforeReplay = panel.cursor();
  assert.equal((await panel.send(slash, "send_ack")).ok, true);
  assert.equal(
    panel.frames.slice(beforeReplay).some((f) => f.type === "new_message"),
    false,
  );
  await panel.send(
    {
      type: "plugin_command",
      workspaceId: channel.id,
      content: "/status",
      requestId: crypto.randomUUID(),
    },
    "new_message",
    (f) =>
      f.workspaceId === channel.id && JSON.stringify(f.message).includes("Portable status ready"),
  );
  assert.deepEqual(lead.sent, []);

  const trigger = {
    type: "plugin_trigger",
    workspaceId: channel.id,
    hash: view.hash,
    triggerId: "inspect-outage",
    operation: "test",
  };
  assert.match(
    String((await shared.send({ ...trigger, canConfirm: true }, "error")).message),
    /Sign in/,
  );
  const tested = pluginState.parse(await panel.send(trigger, "plugin_state"));
  assert.equal(
    tested.summary.plugin?.triggerStates?.find((entry) => entry.id === trigger.triggerId)?.lastGate
      ?.dryRun,
    true,
  );

  const action = {
    type: "widget_action",
    workspaceId: channel.id,
    widgetId: view.id,
    nodeId: "set-count",
    actionId: crypto.randomUUID(),
    revision: view.revision,
  };
  assert.match(
    String((await shared.send({ ...action, confirmed: true, canConfirm: true }, "error")).message),
    /Sign in/,
  );
  const error = widgetActionReply.parse(await panel.send(action, "widget_action_error"));
  assert.equal(error.actionId, action.actionId);
  const wrong = widgetActionReply.parse(
    await panel.send(
      {
        ...action,
        workspaceId: project.leadWorkspaceId,
        confirmed: true,
      },
      "widget_action_error",
    ),
  );
  assert.equal(wrong.workspaceId, project.leadWorkspaceId);
  const beforeAction = shared.cursor();
  const reply = widgetActionReply.parse(
    await panel.send({ ...action, confirmed: true }, "widget_action_reply"),
  );
  assert.deepEqual(reply, {
    type: "widget_action_reply",
    workspaceId: channel.id,
    actionId: action.actionId,
    value: { count: 1 },
  });
  const patch = widgetPatch.parse(
    await shared.wait("widget_patch", beforeAction, (f) => f.workspaceId === channel.id),
  );
  assert.equal(patch.widget.revision, view.revision + 1);
  assert.equal(patch.actionId, action.actionId);
  assert.deepEqual((await read(channel.id)).view, patch.widget);
  const fetchErr = pluginFetchReply.parse(
    await panel.send(
      {
        type: "plugin_fetch",
        workspaceId: channel.id,
        widgetId: view.id,
        hash: view.hash,
        requestId: crypto.randomUUID(),
        url: "https://api.example.test/quote",
      },
      "plugin_fetch_error",
    ),
  );
  assert.equal(fetchErr.type, "plugin_fetch_error");
  assert.match(fetchErr.message, /not enabled|allow_origins/i);
  assert.equal(
    shared.frames.some((f) =>
      [
        "plugin_state",
        "plugin_web_app",
        "widget_action_reply",
        "widget_action_error",
        "plugin_fetch_reply",
        "plugin_fetch_error",
      ].includes(f.type),
    ),
    false,
  );
});
