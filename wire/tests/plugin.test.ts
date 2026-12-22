import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  patchWidget,
  pluginClientRequest,
  pluginCompletions,
  pluginManifest,
  pluginSummary,
  pluginTools,
  pluginTrigger,
  pluginUi,
  widgetOperations,
  workspaceView,
} from "../src/protocol/plugin";
import { compileCron } from "../src/protocol/cron";

describe("project plugin wire contracts", () => {
  const logs = { id: "log", type: "log_stream", lines: ["one"] };
  const button = {
    id: "replay",
    type: "button",
    action: "refresh",
    label: "Refresh",
    confirm: "Run?",
  };
  const ui = pluginUi.parse({
    kind: "ui",
    tree: { id: "root", type: "tabs", tabs: [{ label: "Activity", children: [logs, button] }] },
  });

  it("updates a nested component without mutating the original tree", () => {
    const ops = widgetOperations.parse([{ op: "append_logs", nodeId: "log", lines: ["two"] }]);
    expect(patchWidget(ui, ops).tree).toEqual({
      id: "root",
      type: "tabs",
      tabs: [{ label: "Activity", children: [{ ...logs, lines: ["one", "two"] }, button] }],
    });
    expect(ui.tree).toMatchObject({ tabs: [{ children: [logs, button] }] });
    expect(() => patchWidget(ui, [{ op: "replace", nodeId: "gone", node: ui.tree }])).toThrow(
      "Unknown",
    );
    expect(() =>
      patchWidget(ui, [{ op: "replace", nodeId: "log", node: { ...ui.tree, id: "log" } }]),
    ).toThrow();
  });

  it("validates native control inputs and separates browser from control-plane operations", () => {
    expect(workspaceView.parse({ viewId: "status", mode: "fullscreen" })).toEqual({
      viewId: "status",
      mode: "fullscreen",
    });
    expect(
      pluginClientRequest.safeParse({ type: "plugin_apply", workspaceId: "lead" }).success,
    ).toBe(false);
    expect(
      pluginClientRequest.safeParse({
        type: "widget_action",
        workspaceId: "w",
        widgetId: "x",
        nodeId: "a",
        revision: 0,
      }).success,
    ).toBe(false);
    expect(
      pluginUi.safeParse({ kind: "ui", tree: { id: "root", type: "grid", children: [logs, logs] } })
        .success,
    ).toBe(false);
    expect(
      pluginUi.safeParse({ kind: "ui", tree: { id: "root", type: "html", html: "<p />" } }).success,
    ).toBe(false);
    expect(
      pluginCompletions({
        plugin: {
          id: "demo",
          version: "1",
          commands: [{ id: "status", silentToAgent: true }],
          views: [],
          probes: [],
        },
      }),
    ).toEqual([{ name: "status", description: "", argumentHint: "" }]);
  });

  it("accepts saved modes and optional manifest defaults for native and web views", () => {
    for (const mode of ["split", "fullscreen", "launcher", "standalone"]) {
      expect(workspaceView.parse({ viewId: "status", mode }).mode).toBe(mode);
    }
    const manifest = pluginManifest.parse({
      id: "demo",
      version: "1",
      views: [
        { id: "status", title: "Status", ui, mode: "standalone" },
        {
          id: "app",
          title: "App",
          kind: "web_app",
          entry: "widgets/app/index.html",
          mode: "launcher",
        },
      ],
    });
    expect(manifest.views?.map((view) => view.mode)).toEqual(["standalone", "launcher"]);
    const bind = z.strictObject(pluginTools.plugin_bind_workspace.shape);
    expect(bind.parse({ workspaceId: "lead", view: { viewId: "app" } }).view).toEqual({
      viewId: "app",
    });
    expect(
      bind.parse({ title: "Status", view: { viewId: "status", mode: "standalone" } }).title,
    ).toBe("Status");
  });

  it("uses five UTC cron fields and bounds gate concurrency", () => {
    const matches = compileCron("*/15 9-10 1 JAN MON");
    expect(matches(new Date("2026-01-01T10:45:00Z"))).toBe(true);
    expect(matches(new Date("2026-01-05T09:00:00Z"))).toBe(true);
    expect(matches(new Date("2026-01-06T09:00:00Z"))).toBe(false);
    expect(matches(new Date("2026-01-05T09:03:00Z"))).toBe(false);
    const trigger = {
      id: "daily",
      type: "cron",
      cron: "0 9 * * MON-FRI",
      cooldown_sec: 60,
      gate: { script: "scripts/gate.mjs" },
      worker: { script: "scripts/worker.mjs" },
    };
    expect(pluginTrigger.safeParse(trigger).success).toBe(true);
    expect(pluginTrigger.safeParse({ ...trigger, cron: "* 24 * * *" }).success).toBe(false);
    expect(pluginTrigger.safeParse({ ...trigger, max_concurrency: 0 }).success).toBe(false);
    expect(pluginTrigger.safeParse({ ...trigger, cooldown_sec: 0 }).success).toBe(false);
  });

  it("advertises a boolean opt-in for hiding agent completions", () => {
    const manifest = { id: "demo", version: "1" };
    expect(pluginManifest.parse(manifest)).toEqual(manifest);
    expect(
      pluginManifest.parse({ ...manifest, hide_agent_commands: true }).hide_agent_commands,
    ).toBe(true);
    expect(pluginManifest.safeParse({ ...manifest, hide_agent_commands: "true" }).success).toBe(
      false,
    );
    const schema = z.toJSONSchema(pluginManifest, { io: "input", unrepresentable: "any" });
    expect(schema.properties?.hide_agent_commands).toMatchObject({
      type: "boolean",
      default: false,
    });
    const plugin = { ...manifest, commands: [], views: [], probes: [] };
    expect(pluginSummary.parse({ plugin }).plugin?.hideAgentCommands).toBeUndefined();
    expect(
      pluginSummary.parse({ plugin: { ...plugin, hideAgentCommands: true } }).plugin
        ?.hideAgentCommands,
    ).toBe(true);
  });
});
