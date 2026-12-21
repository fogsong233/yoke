import { z } from "zod";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { bridgeMcpServers } from "avionics";
import {
  patchWidget,
  pluginActionResult,
  pluginCommandResult,
  pluginControlResult,
  pluginRuntime,
  pluginViewResult,
  type PluginTool,
} from "agent-team-wire/protocol/plugin";
import { Plugins } from "../../src/plugins/runtime";

const fixture = fileURLToPath(new URL("../fixtures/project-plugin", import.meta.url));
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

function sample() {
  const root = mkdtempSync(join(tmpdir(), "project-plugin-node-"));
  roots.push(root);
  cpSync(fixture, join(root, ".agent-team"), { recursive: true });
  const scope = { root, projectId: "test" };
  const plugins = new Plugins(root);
  const control = async (name: PluginTool, args: Record<string, unknown> = {}) =>
    pluginControlResult.parse(await plugins.request(scope, { op: "control", name, args }));
  const apply = async () => {
    const result = await control("plugin_apply");
    expect(result.runtime?.approval?.state).toBe("pending");
    return result.runtime!.approval!;
  };
  const decide = async (card: Awaited<ReturnType<typeof apply>>, decision: "approve" | "reject") =>
    pluginRuntime.parse(
      await plugins.request(scope, {
        op: "decide",
        request: {
          type: "plugin_decide",
          workspaceId: "cockpit",
          id: card.id,
          hash: card.hash,
          decision,
        },
      }),
    );
  return { root, scope, plugins, control, apply, decide };
}

it("runs approved commands, native views and local MCP and preserves the previous snapshot", async () => {
  const { root, scope, plugins, control, apply, decide } = sample();
  try {
    const { components } = z
      .object({ components: z.array(z.string()) })
      .parse((await control("plugin_schema")).result);
    expect(components).toContain("chart");
    expect(components).toContain("form");
    const preview = await control("plugin_preview", {
      view: { viewId: "cockpit", mode: "fullscreen" },
    });
    expect(preview.preview?.output.ui?.tree).toMatchObject({ title: "Operations" });
    const initial = await apply();
    expect(initial.files.some((file) => file.path === "mcp/operations.mjs")).toBe(true);
    expect((await decide(initial, "approve")).summary.hash).toBe(initial.hash);
    const status = async (service = plugins) =>
      pluginCommandResult.parse(
        await service.request(scope, {
          op: "command",
          content: "/status",
          workspaceId: "cockpit",
          requestId: crypto.randomUUID(),
        }),
      );
    expect(await status()).toMatchObject({ silentToAgent: true, text: "All systems operational" });

    const { widget } = pluginViewResult.parse(
      await plugins.request(scope, {
        op: "render",
        workspaceId: "cockpit",
        view: { viewId: "cockpit", mode: "fullscreen" },
      }),
    );
    const request = {
      type: "widget_action" as const,
      workspaceId: "cockpit",
      widgetId: widget.id,
      nodeId: "increment",
      revision: 0,
      actionId: crypto.randomUUID(),
    };
    await expect(plugins.request(scope, { op: "action", request, widget })).rejects.toThrow(
      "confirmation",
    );
    const action = {
      op: "action" as const,
      request: { ...request, confirmed: true as const },
      widget,
    };
    const patch = pluginActionResult.parse(await plugins.request(scope, action));
    expect(await plugins.request(scope, action)).toEqual(patch);
    expect(patchWidget(widget.ui, patch.operations).tree).toMatchObject({
      children: [
        { id: "counter", items: [{ value: 1 }] },
        { confirm: "Increment the counter?" },
        { type: "chat_embed" },
      ],
    });

    const mcp = await bridgeMcpServers(plugins.project(scope).mcp().servers, ["in_process"]);
    try {
      const server = mcp.servers["plugin:operations"];
      expect(server.transport).toBe("in_process");
      if (server.transport !== "in_process") throw Error("Expected native MCP tools");
      expect(await server.tools[0].call({}, AbortSignal.timeout(2000))).toBe("up");
    } finally {
      await mcp.close();
    }

    const script = join(root, ".agent-team", "scripts", "status.mjs");
    const original = readFileSync(script, "utf8");
    writeFileSync(script, original.replace("All systems operational", "Second snapshot"));
    const update = await apply();
    writeFileSync(script, original.replace("All systems operational", "Unapproved source edit"));
    expect((await status()).text).toBe("All systems operational");
    expect((await decide(update, "approve")).summary.previousHash).toBe(initial.hash);
    expect((await status()).text).toBe("Second snapshot");
    writeFileSync(script, "invalid ( if");
    await expect(control("plugin_validate")).rejects.toThrow("Invalid JavaScript");
    expect((await status()).text).toBe("Second snapshot");

    const restarted = new Plugins(root);
    try {
      expect((await status(restarted)).text).toBe("Second snapshot");
      await restarted.request(scope, { op: "control", name: "plugin_rollback", args: {} });
      expect((await status(restarted)).text).toBe("All systems operational");
    } finally {
      restarted.close();
    }
  } finally {
    plugins.close();
  }
});

it("rejects escaping stage paths, unknown refs and secret-bearing output", async () => {
  const { root, scope, plugins, control, apply, decide } = sample();
  const secret = "test-plugin-secret-value";
  vi.stubEnv("EXAMPLE_PLUGIN_TOKEN", secret);
  vi.stubEnv("ARTEAM_PLUGIN_ENV_ALLOWLIST", "");
  try {
    await expect(
      control("plugin_stage_write", {
        files: [{ path: ".agent-team/scripts/../../../outside.mjs", content: "error" }],
      }),
    ).rejects.toThrow("Invalid plugin path");
    const manifest = join(root, ".agent-team", "plugin.toml");
    writeFileSync(
      manifest,
      'env_refs = { TOKEN = "EXAMPLE_PLUGIN_TOKEN" }\n' + readFileSync(manifest, "utf8"),
    );
    await expect(control("plugin_validate")).rejects.toThrow("Environment reference unavailable");
    vi.stubEnv("ARTEAM_PLUGIN_ENV_ALLOWLIST", "EXAMPLE_PLUGIN_TOKEN");
    writeFileSync(
      join(root, ".agent-team", "scripts", "status.mjs"),
      "console.log(JSON.stringify({text: process.env.TOKEN}))",
    );
    expect(JSON.stringify(await control("plugin_inspect"))).not.toContain(secret);
    const approval = await apply();
    expect(JSON.stringify(approval)).not.toContain(secret);
    await decide(approval, "approve");
    await expect(
      plugins.request(scope, {
        op: "command",
        content: "/status",
        workspaceId: "w",
        requestId: crypto.randomUUID(),
      }),
    ).rejects.toThrow("environment secret");
  } finally {
    plugins.close();
  }
});
