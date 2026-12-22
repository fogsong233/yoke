import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { expect, it, vi } from "vitest";
import WebSocket from "ws";
import {
  pluginApproval,
  pluginState,
  webAppResponse,
  widget,
  widgetPatch,
  workspaceView,
} from "agent-team-wire/protocol/plugin";
import { Server } from "../../scripts/local-center";

const fixture = fileURLToPath(new URL("../../node/tests/fixtures/project-plugin", import.meta.url));
const frame = z.looseObject({ type: z.string(), workspaceId: z.string().optional() });
const workspace = z.object({
  id: z.string(),
  name: z.string(),
  view: workspaceView.optional(),
  agents: z.array(z.unknown()),
});
const message = z.object({ id: z.string(), content: z.string(), widget: widget.optional() });

it("binds a project view, runs /status without a turn, and persists a human-approved revision and rollback", async () => {
  const base = mkdtempSync(join(tmpdir(), "project-plugin-center-"));
  const root = join(base, "project");
  const web = join(base, "web");
  mkdirSync(web);
  mkdirSync(root);
  execFileSync("git", ["init", "-q", root]);
  cpSync(fixture, join(root, ".agent-team"), { recursive: true });
  const manifest = join(root, ".agent-team", "plugin.toml");
  const healthy = "project-up:test-secret-marker";
  vi.stubEnv("ARTEAM_PLUGIN_ENV_ALLOWLIST", "CENTER_PLUGIN_SERVICE");
  vi.stubEnv("CENTER_PLUGIN_SERVICE", healthy);
  writeFileSync(
    manifest,
    readFileSync(manifest, "utf8")
      .replace("[[commands]]", '[env_refs]\nHEALTH = "CENTER_PLUGIN_SERVICE"\n\n[[commands]]')
      .replace('kind = "web_app"', 'kind = "web_app"\nmode = "launcher"'),
  );
  writeFileSync(
    join(root, ".agent-team", "scripts", "health.mjs"),
    'process.exitCode = process.env.HEALTH?.startsWith("project-up:") ? 0 : 1;',
  );
  writeFileSync(join(web, "index.html"), "<html>OK</html>");
  writeFileSync(
    join(base, "config.toml"),
    '[auth]\nusername = "test"\npassword = "test"\nsession_secret = "test-secret"',
  );
  let server: Server | undefined;
  let ui: WebSocket | undefined;
  const frames: z.infer<typeof frame>[] = [];
  const close = () => {
    ui?.terminate();
    server?.close();
    ui = undefined;
    server = undefined;
  };
  async function start() {
    server = new Server(0, base, web);
    const port = await server.listening;
    const login = await fetch("http://127.0.0.1:" + port + "/login", {
      method: "POST",
      body: new URLSearchParams({ username: "test", password: "test" }),
      redirect: "manual",
    });
    expect(login.status).toBe(302);
    const cookie = login.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    frames.length = 0;
    ui = new WebSocket("ws://127.0.0.1:" + port, { headers: { Cookie: cookie } });
    ui.on("message", (data: Buffer) => frames.push(frame.parse(JSON.parse(data.toString()))));
    await once(ui, "open");
    return ui;
  }
  async function receive(
    type: string,
    from = 0,
    wsId?: string,
    matches?: (f: z.infer<typeof frame>) => boolean,
  ) {
    return vi.waitFor(
      () => {
        const value = frames
          .slice(from)
          .find(
            (f) => f.type === type && (!wsId || f.workspaceId === wsId) && (!matches || matches(f)),
          );
        if (!value)
          throw Error("Missing " + type + ": " + JSON.stringify(frames.slice(from)).slice(-2500));
        return value;
      },
      { timeout: 7000 },
    );
  }
  async function send(
    body: Record<string, unknown>,
    response: string,
    wsId?: string,
    matches?: (f: z.infer<typeof frame>) => boolean,
  ) {
    const from = frames.length;
    ui!.send(JSON.stringify(body));
    return receive(response, from, wsId, matches);
  }
  try {
    await start();
    await receive("init");
    const projectPending = send(
      { type: "create_project", name: "Operations", path: root },
      "project_updated",
    );
    const project = z
      .object({ leadWorkspaceId: z.string(), id: z.string() })
      .parse((await projectPending).project);
    const lead = server!["workspaces"].get(project.leadWorkspaceId)!;
    const controls = server!["projects"].toolsFor(lead)!.tools;
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const tool = controls.find((item) => item.name === name);
      assert.ok(tool);
      return z
        .looseObject({ approval: pluginApproval.optional() })
        .parse(JSON.parse(await tool.handler(args)));
    };
    const cockpitFrame = await send(
      { type: "create_workspace", name: "Cockpit", path: root },
      "workspace_created",
      undefined,
      (f) => workspace.safeParse(f.workspace).data?.name === "Cockpit",
    );
    const cockpit = workspace.parse(cockpitFrame.workspace);
    writeFileSync(
      manifest,
      readFileSync(manifest, "utf8").replace(
        "[roles.coordinator]",
        [
          "[[triggers]]",
          'id = "service-change"',
          'type = "probe_change"',
          'probe = "service"',
          "cooldown_sec = 60",
          'gate = { script = "scripts/outage-gate.mjs" }',
          'worker = { script = "scripts/outage-worker.mjs" }',
          `target = { kind = "widget", workspace_id = "${cockpit.id}" }`,
          "",
          "[roles.coordinator]",
        ].join("\n"),
      ),
    );
    const cockpitSession = server!["workspaces"].get(cockpit.id)!;
    expect(
      server!["projects"]
        .toolsFor(cockpitSession)
        ?.tools.filter((t) => t.name.startsWith("plugin_")),
    ).toEqual([]);
    expect(controls.filter((t) => t.name.startsWith("plugin_"))).toHaveLength(8);

    await call("plugin_validate");
    const staged = (await call("plugin_apply")).approval!;
    expect(staged.state).toBe("pending");
    const decide = (card: z.infer<typeof pluginApproval>, decision: "approve" | "reject") =>
      send(
        { type: "plugin_decide", workspaceId: lead.id, id: card.id, hash: card.hash, decision },
        "plugin_changed",
        undefined,
        (f) => f.projectId === project.id,
      );
    await decide(staged, "approve");
    const roleTool = server!["projects"]
      .toolsFor(lead)!
      .tools.find((item) => item.name === "role_inquire");
    assert.ok(roleTool);
    expect(
      JSON.parse(
        await roleTool.handler({ role: "analyst", query: "health", input: { probe: "manual" } }),
      ),
    ).toMatchObject({ summary: "Health review for manual" });

    await expect(
      call("plugin_bind_workspace", {
        workspaceId: lead.id,
        view: { viewId: "cockpit", mode: "fullscreen" },
      }),
    ).rejects.toThrow("only use launcher");
    const launchBinding = { viewId: "dashboard", mode: "launcher" };
    expect(
      await call("plugin_bind_workspace", { workspaceId: lead.id, view: { viewId: "dashboard" } }),
    ).toMatchObject({ view: launchBinding });
    await expect(
      call("plugin_bind_workspace", { title: "Invalid", view: { viewId: "dashboard" } }),
    ).rejects.toThrow("requires a standalone view");
    const standaloneBinding = { viewId: "cockpit", mode: "standalone" };
    const beforeStandalone = frames.length;
    const standaloneId = z
      .object({ workspaceId: z.string() })
      .parse(
        await call("plugin_bind_workspace", { title: "Monitor", view: { viewId: "cockpit" } }),
      ).workspaceId;
    const standalone = workspace.parse(
      (
        await receive(
          "workspace_created",
          beforeStandalone,
          undefined,
          (f) => workspace.safeParse(f.workspace).data?.id === standaloneId,
        )
      ).workspace,
    );
    expect(standalone).toMatchObject({ name: "Monitor", view: standaloneBinding, agents: [] });
    await send(
      { type: "archive_workspace", workspaceId: standalone.id },
      "workspace_archived",
      standalone.id,
    );
    for (const content of ["Hello", "/status"]) {
      const rejected = await send(
        { type: "send_message", workspaceId: standalone.id, content },
        "error",
      );
      expect(rejected.message).toMatch(/view-only workspace has no conversation agent/);
    }
    expect(server!["workspaces"].get(standalone.id)?.isArchived).toBe(true);
    await call("plugin_bind_workspace", {
      workspaceId: cockpit.id,
      view: { viewId: "cockpit", mode: "fullscreen" },
    });
    const readState = async () =>
      pluginState.parse(
        await send({ type: "plugin_state", workspaceId: cockpit.id }, "plugin_state", cockpit.id),
      );
    const page = (await readState()).view!;
    expect(page).toMatchObject({ hash: staged.hash, revision: 0 });

    const status = async () =>
      message.parse(
        (
          await send(
            {
              type: "send_message",
              workspaceId: cockpit.id,
              content: "/status",
            },
            "new_message",
            cockpit.id,
          )
        ).message,
      );
    expect(await status()).toMatchObject({
      content: "All systems operational",
      widget: { revision: 0 },
    });
    expect(cockpitSession.agents.size).toBe(0);
    const action = {
      type: "widget_action",
      workspaceId: cockpit.id,
      widgetId: page.id,
      nodeId: "increment",
      actionId: crypto.randomUUID(),
      revision: 0,
      confirmed: true,
    };
    const patch = widgetPatch.parse(await send(action, "widget_patch", cockpit.id));
    expect(patch.widget.ui).toMatchObject({
      tree: { children: [{ items: [{ value: 1 }] }, { id: "increment" }, { id: "chat" }] },
    });
    expect(widgetPatch.parse(await send(action, "widget_patch", cockpit.id)).widget).toEqual(
      patch.widget,
    );

    close();
    await start();
    const restored = z.array(workspace).parse((await receive("init")).workspaces);
    expect(restored.find((w) => w.id === lead.id)?.view).toEqual(launchBinding);
    expect(restored.find((w) => w.id === standalone.id)).toMatchObject({
      view: standaloneBinding,
      agents: [],
    });
    await send(
      { type: "unarchive_workspace", workspaceId: standalone.id },
      "workspace_unarchived",
      standalone.id,
    );
    const pureState = pluginState.parse(
      await send(
        { type: "plugin_state", workspaceId: standalone.id },
        "plugin_state",
        standalone.id,
      ),
    );
    expect(pureState.view?.ui.kind).toBe("ui");
    const rejectedAgent = await send(
      {
        type: "add_agent",
        workspaceId: standalone.id,
        name: "Test",
        model: "claude-opus",
        avatar: "",
        color: "",
      },
      "error",
    );
    expect(rejectedAgent.message).toMatch(/view-only workspace has no conversation agent/);
    await send(
      { type: "delete_workspace", workspaceId: standalone.id },
      "workspace_deleted",
      standalone.id,
    );
    expect(restored.find((w) => w.id === cockpit.id)?.view).toEqual({
      viewId: "cockpit",
      mode: "fullscreen",
    });
    expect((await readState()).view).toEqual(patch.widget);
    const history = await send(
      { type: "load_messages", workspaceId: cockpit.id },
      "workspace_messages",
      cockpit.id,
    );
    expect(z.array(message).parse(history.messages)).toContainEqual(
      expect.objectContaining({ content: "All systems operational" }),
    );
    await send(
      {
        type: "plugin_trigger",
        workspaceId: cockpit.id,
        hash: staged.hash,
        triggerId: "inspect-outage",
        operation: "test",
      },
      "plugin_state",
      cockpit.id,
      (f) =>
        pluginState.safeParse(f).data?.summary.plugin?.triggerStates?.[0]?.lastGate?.dryRun ===
        true,
    );

    const script = join(root, ".agent-team", "scripts", "status.mjs");
    const changed = readFileSync(script, "utf8").replace(
      "All systems operational",
      "Updated service status",
    );
    const currentLead = server!["workspaces"].get(lead.id)!;
    const invoke = async (tool: string, args: Record<string, unknown> = {}) =>
      JSON.parse(
        await server!["projects"]
          .toolsFor(currentLead)!
          .tools.find((t) => t.name === tool)!
          .handler(args),
      ) as unknown;
    await invoke("plugin_stage_write", {
      files: [{ path: ".agent-team/scripts/status.mjs", content: changed }],
    });
    const next = pluginApproval.parse(
      z.object({ approval: z.unknown() }).parse(await invoke("plugin_apply")).approval,
    );
    expect(next.files.find((file) => file.path === "scripts/status.mjs")?.diff).toContain("+ ");
    expect((await status()).content).toBe("All systems operational");
    await decide(next, "approve");
    expect((await status()).content).toBe("Updated service status");
    await invoke("plugin_rollback");
    expect((await status()).content).toBe("All systems operational");
    await invoke("plugin_bind_workspace", {
      workspaceId: cockpit.id,
      view: { viewId: "dashboard", mode: "split" },
    });
    const dashboard = (await readState()).view!;
    const assets = {
      type: "plugin_web_app",
      workspaceId: cockpit.id,
      widgetId: dashboard.id,
      hash: dashboard.hash,
    };
    const bundle = webAppResponse.parse(await send(assets, "plugin_web_app", cockpit.id)).bundle;
    expect(bundle.entry).toBe("index.html");
    expect(Buffer.from(bundle.assets["index.html"], "base64").toString()).toContain("Operations");
    await send(
      { ...assets, workspaceId: lead.id },
      "error",
      undefined,
      (f) => f.message === "Web app view is out of date",
    );
    const webAction = {
      ...action,
      widgetId: dashboard.id,
      nodeId: "set-count",
      actionId: crypto.randomUUID(),
    };
    const webPatch = widgetPatch.parse(await send(webAction, "widget_patch", cockpit.id));
    expect(webPatch.widget.ui).toMatchObject({ kind: "web_app", data: { count: 1 } });
    await send(
      { type: "plugin_state", workspaceId: cockpit.id, probe: true },
      "plugin_state",
      cockpit.id,
      (f) => pluginState.safeParse(f).data?.summary.plugin?.probes[0]?.status === "up",
    );
    const from = frames.length;
    vi.stubEnv("CENTER_PLUGIN_SERVICE", "project-down:test-secret-marker");
    ui!.send(JSON.stringify({ type: "plugin_state", workspaceId: cockpit.id, probe: true }));
    const alert = await receive(
      "new_message",
      from,
      lead.id,
      (f) =>
        message.safeParse(f.message).data?.content.includes("Health review for service") === true,
    );
    expect(message.parse(alert.message).content).not.toContain("secret-marker");
    const update = widgetPatch.parse(
      await receive(
        "widget_patch",
        from,
        cockpit.id,
        (f) => widgetPatch.safeParse(f).data?.widget.lastEventId !== undefined,
      ),
    );
    expect(update.widget.ui).toMatchObject({
      kind: "web_app",
      data: { triggerId: "service-change", payload: { probe: "service", decision: "investigate" } },
    });
    expect(frames.some((item) => item.type === "agent_busy")).toBe(false);
  } finally {
    close();
    vi.unstubAllEnvs();
    rmSync(base, { recursive: true, force: true, maxRetries: 6 });
  }
}, 35_000);
