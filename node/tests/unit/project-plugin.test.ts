import { z } from "zod";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  webAppActionResult,
  webAppBundle,
  type PluginEvent,
  type PluginTool,
} from "agent-team-wire/protocol/plugin";
import { Plugins } from "../../src/plugins/runtime";

const fixture = fileURLToPath(new URL("../fixtures/project-plugin", import.meta.url));
const roots: string[] = [];
const services = new Set<Plugins>();
const windowsIntegrationTimeout = process.platform === "win32" ? 20_000 : undefined;
afterEach(() => {
  vi.unstubAllEnvs();
  for (const service of services) service.close();
  services.clear();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    expect(existsSync(root)).toBe(false);
  }
});

function sample(
  publish?: (scope: { projectId: string; root: string }, event: PluginEvent) => Promise<boolean>,
) {
  const root = mkdtempSync(join(tmpdir(), "project-plugin-node-"));
  roots.push(root);
  cpSync(fixture, join(root, ".agent-team"), { recursive: true });
  const scope = { root, projectId: "test" };
  const plugins = new Plugins(root, publish);
  services.add(plugins);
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

it("auto-applies completion visibility and restores the default after rollback", async () => {
  const { root, plugins, control, apply, decide } = sample();
  try {
    const original = await apply();
    expect((await decide(original, "approve")).summary.plugin?.hideAgentCommands).toBe(false);
    const manifest = join(root, ".agent-team", "plugin.toml");
    writeFileSync(manifest, "hide_agent_commands = true\n" + readFileSync(manifest, "utf8"));
    expect((await control("plugin_validate")).result).toMatchObject({ risk: "auto" });
    const applied = await control("plugin_apply");
    expect(applied.result).toBe("Applied");
    expect(applied.runtime?.summary.plugin?.hideAgentCommands).toBe(true);
    expect((await control("plugin_rollback")).runtime?.summary.plugin?.hideAgentCommands).toBe(
      false,
    );
  } finally {
    plugins.close();
  }
});

it(
  "runs approved commands, native views and local MCP and preserves the previous snapshot",
  async () => {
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
      expect(await status()).toMatchObject({
        silentToAgent: true,
        text: "All systems operational",
      });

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
      if (widget.ui.kind !== "ui") throw Error("Expected native view");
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
      services.add(restarted);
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
  },
  windowsIntegrationTimeout,
);

it(
  "serves web app assets and scoped actions from the current approved hash",
  async () => {
    const { root, scope, plugins, control, apply, decide } = sample();
    try {
      const approval = await apply();
      const assets = (hash: string) =>
        plugins.request(scope, { op: "web_app", hash, viewId: "dashboard" });
      await expect(assets(approval.hash)).rejects.toThrow("out of date");
      await decide(approval, "approve");
      const original = webAppBundle.parse(await assets(approval.hash));
      expect(Object.keys(original.assets)).toEqual(["app.js", "index.html", "style.css"]);
      const { widget } = pluginViewResult.parse(
        await plugins.request(scope, {
          op: "render",
          view: { viewId: "dashboard", mode: "split" },
          workspaceId: "dashboard",
        }),
      );
      const request = {
        type: "widget_action" as const,
        workspaceId: "dashboard",
        widgetId: widget.id,
        revision: 0,
        actionId: crypto.randomUUID(),
        nodeId: "set-count",
        value: { step: 2 },
      };
      await expect(plugins.request(scope, { op: "action", request, widget })).rejects.toThrow(
        "confirmation",
      );
      const action = {
        op: "action" as const,
        widget,
        request: { ...request, confirmed: true as const },
      };
      const result = webAppActionResult.parse(await plugins.request(scope, action));
      expect(result.data).toEqual({ count: 2 });
      expect(await plugins.request(scope, action)).toEqual(result);
      await expect(
        plugins.request(scope, { ...action, request: { ...action.request, nodeId: "increment" } }),
      ).rejects.toThrow("already in use");
      const entry = join(root, ".agent-team", "widgets", "dashboard", "index.html");
      const html = readFileSync(entry, "utf8");
      writeFileSync(entry, html.replace('src="app.js"', 'src="https://example.invalid/app.js"'));
      await expect(control("plugin_validate")).rejects.toThrow("approved local assets");
      writeFileSync(entry, html + '<template><canvas onpointermove="draw()"></canvas></template>');
      await expect(control("plugin_validate")).rejects.toThrow("script event listeners");
      writeFileSync(
        entry,
        html + '<section style="background: url(https://example.invalid/a.png)"></section>',
      );
      await expect(control("plugin_validate")).rejects.toThrow("approved local assets");
      writeFileSync(entry, html + '<a href="https://example.invalid/">External</a>');
      await expect(control("plugin_validate")).rejects.toThrow("approved local assets");
      expect(await assets(approval.hash)).toEqual(original);
      writeFileSync(
        entry,
        html.replace("Operations", "Second dashboard") +
          '<canvas id="plot"></canvas><svg><g id="chart"></g></svg>',
      );
      const next = await apply();
      expect(next.hash).not.toBe(approval.hash);
      await expect(assets(next.hash)).rejects.toThrow("out of date");
      await decide(next, "approve");
      await expect(assets(approval.hash)).rejects.toThrow("out of date");
      await control("plugin_rollback");
      expect(await assets(approval.hash)).toEqual(original);
    } finally {
      plugins.close();
    }
  },
  windowsIntegrationTimeout,
);

it("gates probe events, runs read-only workers, and restores trigger controls", async () => {
  const events: PluginEvent[] = [];
  const publish = (_scope: unknown, event: PluginEvent) => {
    events.push(event);
    return Promise.resolve(true);
  };
  const { root, scope, plugins, apply, decide } = sample(publish);
  const manifest = join(root, ".agent-team", "plugin.toml");
  const path = join(root, ".agent-team", "scripts", "health.mjs");
  const worker = join(root, ".agent-team", "scripts", "outage-worker.mjs");
  const envValue = "fixture:healthy:sample-secret-1";
  vi.stubEnv("ARTEAM_PLUGIN_ENV_ALLOWLIST", "TEST_PLUGIN_HEALTH");
  vi.stubEnv("TEST_PLUGIN_HEALTH", envValue);
  writeFileSync(
    manifest,
    readFileSync(manifest, "utf8").replace(
      "[[commands]]",
      '[env_refs]\nHEALTH = "TEST_PLUGIN_HEALTH"\n\n[[commands]]',
    ),
  );
  writeFileSync(
    path,
    'process.exitCode = process.env.HEALTH?.startsWith("fixture:healthy:") ? 0 : 1;',
  );
  writeFileSync(
    worker,
    `function analyze(input) {
    return {
      summary: "Reviewed " + (input.gate?.payload?.probe ?? input.input.probe),
      payload: { filesystem: typeof require, process: typeof process, network: typeof fetch, token: typeof HEALTH }
    };
  }`,
  );
  const current = async (service = plugins) =>
    pluginRuntime.parse(await service.request(scope, { op: "inspect", probe: true }));
  const configure = (hash: string, operation: "test" | "enable" | "disable", service = plugins) =>
    service.request(scope, {
      op: "trigger",
      request: {
        type: "plugin_trigger",
        workspaceId: "dashboard",
        hash,
        triggerId: "inspect-outage",
        operation,
      },
    });
  try {
    const approval = await apply();
    expect(approval.reasons).toContain("triggers declarations changed");
    await decide(approval, "approve");
    expect((await current()).summary.plugin?.probes[0]?.status).toBe("up");
    const dry = pluginRuntime.parse(await configure(approval.hash, "test"));
    expect(dry.summary.plugin?.triggerStates?.[0]?.lastGate).toMatchObject({
      dryRun: true,
      outcome: "skipped",
    });
    expect(events).toEqual([]);
    vi.stubEnv("TEST_PLUGIN_HEALTH", "fixture:down:sample-secret-2");
    await current();
    await vi.waitFor(() => expect(events.map((event) => event.op)).toEqual(["permit", "deliver"]), {
      timeout: 6000,
    });
    expect(events[1]).toMatchObject({
      result: {
        summary: "Reviewed service",
        payload: {
          filesystem: "undefined",
          process: "undefined",
          network: "undefined",
          token: "undefined",
        },
      },
    });
    await configure(approval.hash, "disable");
    const inquire = (caller: string) =>
      plugins.request(scope, {
        op: "inquire",
        caller,
        inquiry: { role: "analyst", query: "health", input: { probe: "inquiry" } },
      });
    await expect(inquire("dashboard")).rejects.toThrow("Role inquiry not allowed");
    expect(await inquire("lead")).toMatchObject({ summary: "Reviewed inquiry" });
    plugins.close();
    const restarted = new Plugins(root, publish);
    services.add(restarted);
    try {
      const state = await current(restarted);
      expect(state.summary.plugin?.triggerStates?.[0]).toMatchObject({
        enabled: false,
        running: 0,
        lastGate: { outcome: "passed" },
        lastWorker: { outcome: "delivered" },
      });
      expect(state.summary.plugin?.triggerStates?.[0]?.cooldownUntil).toBeGreaterThan(Date.now());
      expect(events).toHaveLength(2);
    } finally {
      restarted.close();
    }
  } finally {
    plugins.close();
  }
}, 15_000);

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
