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
  widget,
  widgetPatch,
  workspaceView,
} from "agent-team-wire/protocol/plugin";
import { Server } from "../../scripts/local-center";

const fixture = fileURLToPath(new URL("../../node/tests/fixtures/project-plugin", import.meta.url));
const frame = z.looseObject({ type: z.string(), workspaceId: z.string().optional() });
const workspace = z.object({ id: z.string(), name: z.string(), view: workspaceView.optional() });
const message = z.object({ id: z.string(), content: z.string(), widget: widget.optional() });

it("binds a project view, runs /status without a turn, and persists a human-approved revision and rollback", async () => {
  const base = mkdtempSync(join(tmpdir(), "project-plugin-center-"));
  const root = join(base, "project");
  const web = join(base, "web");
  mkdirSync(web);
  mkdirSync(root);
  execFileSync("git", ["init", "-q", root]);
  cpSync(fixture, join(root, ".agent-team"), { recursive: true });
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

    await expect(
      call("plugin_bind_workspace", {
        workspaceId: lead.id,
        view: { viewId: "cockpit", mode: "fullscreen" },
      }),
    ).rejects.toThrow("dedicated workspace");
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
    expect(patch.widget.ui.tree).toMatchObject({
      children: [{ items: [{ value: 1 }] }, { id: "increment" }, { id: "chat" }],
    });
    expect(widgetPatch.parse(await send(action, "widget_patch", cockpit.id)).widget).toEqual(
      patch.widget,
    );

    close();
    await start();
    const restored = z.array(workspace).parse((await receive("init")).workspaces);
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
    expect(frames.some((item) => item.type === "agent_busy")).toBe(false);
  } finally {
    close();
    rmSync(base, { recursive: true, force: true, maxRetries: 6 });
  }
}, 35_000);
