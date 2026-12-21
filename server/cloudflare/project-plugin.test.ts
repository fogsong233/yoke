import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { z } from "zod";
import {
  pluginApproval,
  pluginState,
  widgetPatch,
  workspaceView,
  type PluginNodeRequest,
  type PluginScope,
} from "agent-team-wire/protocol/plugin";
import { Plugins } from "../../node/src/plugins/runtime";
import { ExecutionNode } from "../../scripts/device-runtime";
import { FakeHost } from "../tests/fakes";
import { startLocalWorker } from "./test-worker";

const frame = z.looseObject({ type: z.string(), workspaceId: z.string().optional() });
const workspace = z.object({ id: z.string(), name: z.string(), view: workspaceView.optional() });

void test("Cloudflare routes plugin tools and human actions and replays a patched view after restart", async (t) => {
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
  let ui: WebSocket | undefined;
  let node: ExecutionNode | undefined;
  t.after(async () => {
    ui?.terminate();
    node?.close();
    plugins.close();
    await running.stop();
    await rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  async function connect(attach: boolean) {
    const address = "127.0.0.1:" + running.port;
    ui = new WebSocket("ws://" + address, {
      origin: "http://" + address,
      headers: { Authorization: "Basic " + Buffer.from("panel:" + password).toString("base64") },
    });
    const frames: z.infer<typeof frame>[] = [];
    ui.on("message", (raw: Buffer) => frames.push(frame.parse(JSON.parse(raw.toString()))));
    await once(ui, "open");
    if (attach) {
      await writeFile(
        join(base, "config.toml"),
        "[server]\nenabled = false\n[node]\n" +
          'enabled = true\nid = "desktop"\nurl = "ws://' +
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
      async send(
        body: Record<string, unknown>,
        type: string,
        predicate?: (f: z.infer<typeof frame>) => boolean,
      ) {
        const from = frames.length;
        ui!.send(JSON.stringify(body));
        return wait(type, from, predicate);
      },
    };
  }

  const panel = await connect(true);
  await panel.wait(
    "hosts_update",
    0,
    (f) =>
      z
        .array(z.object({ id: z.string(), connected: z.boolean() }))
        .safeParse(f.hosts)
        .data?.some((h) => h.id === label && h.connected) === true,
  );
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

  ui?.terminate();
  node?.close();
  node = undefined;
  await running.stop();
  running = await start();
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
