import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RateLimitSnapshot } from "yoke-wire/protocol/session";
import { parseConfig } from "../../../server/local/config/config";
import { scopedSettings } from "../../../server/local/config/settings";
import { ExecutionNode } from "../../src/execution";
import { ModelDiscovery } from "../../src/models";
import { pdfProgram } from "../../src/pdf-images";
import { resolvePluginProxyConfig, serverSpec } from "../../src/plugins/runner";
import { containsSecrets, pluginEnv, referenceNames } from "../../src/plugins/snapshot";
import type { DeviceServices } from "../../src/runtime";

const netMock = vi.hoisted(() => ({
  httpRequests: [] as Array<{ hostname: string; port: string | number; path: string }>,
  httpsRequests: [] as Array<{ hostname?: string; path?: string }>,
}));

vi.mock("http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("http")>();
  const request = (opts: { hostname: string; port: string | number; path: string }) => {
    netMock.httpRequests.push({ hostname: opts.hostname, port: opts.port, path: opts.path });
    const req = Object.assign(new EventEmitter(), {
      end: () => queueMicrotask(() => req.emit("error", new Error("proxy-stub"))),
      destroy: () => req.emit("error", new Error("destroyed")),
    });
    return req;
  };
  return { ...actual, request, default: { ...actual, request } };
});

vi.mock("https", async (importOriginal) => {
  const actual = await importOriginal<typeof import("https")>();
  const request = (url: unknown, _opts: unknown, _cb?: unknown) => {
    netMock.httpsRequests.push({
      hostname: typeof url === "string" ? url : (url as { hostname?: string }).hostname,
    });
    const req = Object.assign(new EventEmitter(), {
      write: () => {},
      end: () => queueMicrotask(() => req.emit("error", new Error("https-stub"))),
      destroy: () => req.emit("error", new Error("destroyed")),
    });
    return req;
  };
  return { ...actual, request, default: { ...actual, request } };
});

const codexMock = vi.hoisted(() => ({
  envs: [] as NodeJS.ProcessEnv[],
}));
vi.mock("../../src/session/codex", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/session/codex")>();
  return {
    ...actual,
    readCodexRateLimits: (env?: NodeJS.ProcessEnv) => {
      codexMock.envs.push(env ?? {});
      return Promise.resolve<RateLimitSnapshot | null>(null);
    },
  };
});

import { QuotaMonitor } from "../../src/quota";

const dirs: string[] = [];
function tempDir(prefix: string) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}

const flush = () => new Promise((r) => setTimeout(r, 15));

beforeEach(() => {
  netMock.httpRequests.length = 0;
  netMock.httpsRequests.length = 0;
  codexMock.envs.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("node config.toml wiring and env-var fallback", () => {
  it("ModelDiscovery prefers dynamic getCodexHome and detects directory switches", async () => {
    const dirA = tempDir("codex-a-");
    const dirB = tempDir("codex-b-");
    const makeCache = (slug: string) =>
      JSON.stringify({
        models: [
          {
            slug,
            display_name: slug,
            visibility: "list",
            default_reasoning_level: "medium",
            supported_reasoning_levels: [{ effort: "medium" }],
          },
        ],
      });
    fs.writeFileSync(path.join(dirA, "models_cache.json"), makeCache("gpt-from-a"));
    fs.writeFileSync(path.join(dirB, "models_cache.json"), makeCache("gpt-from-b"));
    const fixedTime = new Date(1_700_000_000_000);
    fs.utimesSync(path.join(dirA, "models_cache.json"), fixedTime, fixedTime);
    fs.utimesSync(path.join(dirB, "models_cache.json"), fixedTime, fixedTime);

    let currentHome: string | undefined = dirA;
    vi.stubEnv("CODEX_HOME", dirB);
    const discovery = new ModelDiscovery({
      autoStart: false,
      getCodexHome: () => currentHome,
      probeAgy: () => Promise.resolve(null),
      statAgy: () => null,
      readAgyVersion: () => Promise.resolve(null),
    });
    await discovery.refresh({ force: true });
    expect(discovery.models.some((m) => m.id === "gpt-from-a")).toBe(true);
    expect(discovery.models.some((m) => m.id === "gpt-from-b")).toBe(false);

    // Same file size & mtime in dirB: including path in signature forces re-read.
    currentHome = dirB;
    expect(await discovery.checkForUpdates()).toBe(true);
    expect(discovery.models.some((m) => m.id === "gpt-from-b")).toBe(true);
    discovery.close();
  });

  it("QuotaMonitor uses configured codexHome and proxy precedence (including false direct mode)", async () => {
    const fakeHome = tempDir("quota-home-");
    const customCodex = tempDir("quota-codex-");
    fs.mkdirSync(path.join(fakeHome, ".claude"));
    fs.writeFileSync(
      path.join(fakeHome, ".claude", ".credentials.json"),
      JSON.stringify({ claudeAiOauth: { accessToken: "tok" } }),
    );
    fs.writeFileSync(path.join(customCodex, "auth.json"), "{}");
    vi.stubEnv("HOME", fakeHome);
    vi.stubEnv("USERPROFILE", fakeHome);
    vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:9001");

    let configuredProxy: string | false | undefined = "http://127.0.0.1:9002";
    const quota = new QuotaMonitor(
      () => ({}),
      () => customCodex,
      () => false,
      undefined,
      () => false,
      () => configuredProxy,
    );

    quota.refreshIfStale();
    await flush();
    expect(codexMock.envs[0]?.CODEX_HOME).toBe(customCodex);
    expect(netMock.httpRequests).toEqual([
      { hostname: "127.0.0.1", port: "9002", path: "api.anthropic.com:443" },
    ]);

    // false bypasses env proxy completely.
    netMock.httpRequests.length = 0;
    netMock.httpsRequests.length = 0;
    configuredProxy = false;
    quota.invalidate();
    quota.refreshIfStale();
    await flush();
    expect(netMock.httpRequests).toEqual([]);
    expect(netMock.httpsRequests).toHaveLength(1);

    // undefined falls back to process.env.HTTPS_PROXY.
    netMock.httpRequests.length = 0;
    netMock.httpsRequests.length = 0;
    configuredProxy = undefined;
    quota.invalidate();
    quota.refreshIfStale();
    await flush();
    expect(netMock.httpRequests).toEqual([
      { hostname: "127.0.0.1", port: "9001", path: "api.anthropic.com:443" },
    ]);
  });

  it("pdfProgram prefers configured path over AGENT_TEAM_PDFIMAGES", () => {
    const dir = tempDir("pdf-bin-");
    const name = process.platform === "win32" ? "pdfimages.exe" : "pdfimages";
    const cfgBin = path.join(dir, name);
    const envDir = tempDir("pdf-env-");
    const envBin = path.join(envDir, name);
    fs.writeFileSync(cfgBin, "stub");
    fs.writeFileSync(envBin, "stub");
    vi.stubEnv("AGENT_TEAM_PDFIMAGES", envBin);

    expect(pdfProgram(cfgBin)).toBe(cfgBin);
    expect(pdfProgram(undefined)).toBe(envBin);
    expect(pdfProgram("relative/pdfimages")).toBeUndefined();
    expect(pdfProgram(path.join(dir, "other.exe"))).toBeUndefined();
  });

  it("plugin helpers honor configured allowlist, proxy, false direct mode, and noProxy", () => {
    vi.stubEnv("ARTEAM_PLUGIN_ENV_ALLOWLIST", "ENV_ONLY_KEY");
    vi.stubEnv("ENV_ONLY_KEY", "env-secret-value");
    vi.stubEnv("CFG_ONLY_KEY", "cfg-secret-value");
    vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:7001");
    vi.stubEnv("NO_PROXY", "env.local");

    // Configured allowlist wins over env var; empty array disables env allowlist.
    expect(referenceNames(["CFG_ONLY_KEY"])).toEqual(["CFG_ONLY_KEY"]);
    expect(referenceNames([])).toEqual([]);
    expect(referenceNames(undefined)).toEqual(["ENV_ONLY_KEY"]);

    expect(pluginEnv({ MY_KEY: "CFG_ONLY_KEY" }, ["CFG_ONLY_KEY"])).toEqual({
      MY_KEY: "cfg-secret-value",
    });
    expect(() => pluginEnv({ MY_KEY: "ENV_ONLY_KEY" }, ["CFG_ONLY_KEY"])).toThrow();
    expect(containsSecrets("has cfg-secret-value", undefined, ["CFG_ONLY_KEY"])).toBe(true);
    expect(containsSecrets("has env-secret-value", undefined, ["CFG_ONLY_KEY"])).toBe(false);

    // Proxy config resolution.
    expect(resolvePluginProxyConfig(false)).toEqual({ proxy: undefined });
    expect(
      resolvePluginProxyConfig({ url: "http://127.0.0.1:7002", noProxy: ["corp.local"] }),
    ).toEqual({ proxy: "http://127.0.0.1:7002/", noProxy: ["corp.local"] });
    expect(resolvePluginProxyConfig(undefined)).toEqual({ proxy: "http://127.0.0.1:7001/" });

    const pkg = {
      manifest: { id: "p", title: "P", version: "1", env_refs: { K: "CFG_ONLY_KEY" } },
      files: {},
    };
    const proxied = serverSpec(
      "/tmp/p",
      { script: "scripts/mcp.mjs" },
      pkg,
      { url: "http://127.0.0.1:7002", noProxy: ["corp.local"] },
      ["CFG_ONLY_KEY"],
    );
    expect(proxied.transport).toBe("stdio");
    if (proxied.transport === "stdio") {
      expect(proxied.env).toMatchObject({
        HTTP_PROXY: "http://127.0.0.1:7002/",
        HTTPS_PROXY: "http://127.0.0.1:7002/",
        NO_PROXY: "127.0.0.1,localhost,::1,corp.local",
        K: "cfg-secret-value",
      });
    }

    const direct = serverSpec("/tmp/p", { script: "scripts/mcp.mjs" }, pkg, false, [
      "CFG_ONLY_KEY",
    ]);
    expect(direct.transport).toBe("stdio");
    if (direct.transport === "stdio") {
      expect(direct.env?.HTTP_PROXY).toBeUndefined();
      expect(direct.env?.HTTPS_PROXY).toBeUndefined();
      expect(direct.env?.K).toBe("cfg-secret-value");
    }
  });

  it("ExecutionNode immediately hot-reloads config after a settings PATCH", async () => {
    const base = tempDir("node-reload-");
    const shareDir = tempDir("node-share-");
    const binName = process.platform === "win32" ? "pdfimages.exe" : "pdfimages";
    const pdfBin = path.join(base, binName);
    fs.writeFileSync(pdfBin, "stub");
    const token = "z".repeat(48);
    fs.writeFileSync(
      path.join(base, "config.toml"),
      `
[server]
enabled = false

[node]
enabled = true
id = "node-test"
url = "ws://127.0.0.1:65535/api/node"
token = "${token}"
idle_reap_sec = 0
`,
    );

    const services: DeviceServices = {
      files: {
        makePrivate: () => {},
        restrictDirectory: () => {},
        writePrivateFile: (file, data) => fs.writeFileSync(file, data, "utf8"),
        read: (file) => fs.readFileSync(file),
      },
      localEndpoint: (() => {}) as unknown as DeviceServices["localEndpoint"],
      repo: {} as DeviceServices["repo"],
      loadConfig: (b) => parseConfig(fs.readFileSync(path.join(b, "config.toml"), "utf8")),
      loadDefaultAccount: () => null,
      saveDefaultAccount: () => {},
      settings: (b, body, models) => scopedSettings(b, "device", body, models),
      system: () => ({ snapshot: () => ({ cpuUsage: 0, memUsed: 0, memTotal: 1 }) }),
    };

    const node = new ExecutionNode(base, services, undefined, { autoStart: false });
    try {
      const internal = node as unknown as {
        handle(method: string, data: unknown): unknown;
        config: ReturnType<typeof parseConfig>;
        shares: { list(): Array<{ id: string; label: string }> };
        pdf: { program?: string };
      };
      const read = (await internal.handle("settings", {})) as { version: string };
      expect(internal.pdf.program).toBeUndefined();
      expect(internal.shares.list()).toEqual([]);

      await internal.handle("settings", {
        body: {
          version: read.version,
          changes: [
            {
              section: "node",
              values: {
                idle_reap_sec: 120,
                pdfimages: pdfBin,
                plugin_env_allowlist: "MY_SECRET",
              },
            },
            {
              section: "shares",
              name: "work",
              values: { label: "Work", path: shareDir },
            },
          ],
        },
      });

      expect(internal.config.node.idle_reap_sec).toBe(120);
      expect(internal.config.node.plugin_env_allowlist).toEqual(["MY_SECRET"]);
      expect(internal.pdf.program).toBe(pdfBin);
      expect(internal.shares.list()).toEqual([
        expect.objectContaining({ id: "work", label: "Work" }),
      ]);
    } finally {
      node.close();
    }
  });
});
