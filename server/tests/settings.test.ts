import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../local/config/config";
import {
  scopedSettings,
  SettingsError,
  type HarnessSettingsAccess,
} from "../local/config/settings";
import { HarnessRuntime } from "avionics";
import {
  resolveIceOptions,
  resolveServerHost,
  resolveServerPort,
  resolveServerWebDir,
} from "../local/runtime";

const dirs: string[] = [];

describe("Harness settings", () => {
  it("preserves independent TOML, supports nested ACP config, and does not return secrets", async () => {
    const { dir, file } = makeBase(
      [
        "# local information",
        "[node]",
        "allow_remote_harness_config = true",
        "[harnesses.agy]",
        "enabled = false # keep this comment",
        "[harnesses.fixture]",
        'driver = "acp"',
        `executable = ${JSON.stringify(process.execPath)}`,
        'proxy = "https://someone:example@proxy.invalid"',
        "[harnesses.fixture.env]",
        'OLD = "secret-old"',
        'KEEP = "secret-keep"',
        "[[harnesses.fixture.models]]",
        'id = "old"',
        "",
      ].join("\n"),
    );
    const runtime = new HarnessRuntime();
    const access: HarnessSettingsAccess = {
      editable: true,
      statuses: (config) =>
        Promise.resolve(config?.fixture ? [runtime.status("fixture", config.fixture)] : []),
      install: () => false,
    };
    const first = await scopedSettings(dir, "device", undefined, undefined, access);
    const entry = first.harnesses?.entries.find(({ status }) => status.id === "fixture");
    expect(entry).toMatchObject({
      status: { source: "configured", available: true },
      config: { proxy: true },
      envKeys: ["OLD", "KEEP"],
    });
    expect(JSON.stringify(first)).not.toMatch(/secret-keep|someone:example/);
    const body = {
      harness: {
        action: "save",
        id: "fixture",
        version: first.version,
        config: {
          driver: "acp",
          executable: process.execPath,
          args: ["with spaces", ""],
          models: [{ id: "new", label: "New ACP" }],
        },
        env: { OLD: null, FRESH: "new secret" },
      },
    };
    await expect(scopedSettings(dir, "center", body, undefined, access)).rejects.toThrow(
      SettingsError,
    );
    await expect(
      scopedSettings(dir, "device", body, undefined, { ...access, editable: false }),
    ).rejects.toThrow(SettingsError);
    const saved = await scopedSettings(dir, "device", body, undefined, access);
    const raw = fs.readFileSync(file, "utf8");
    expect(raw).toContain("enabled = false # keep this comment");
    expect(parseConfig(raw).harnesses?.fixture).toMatchObject({
      args: ["with spaces", ""],
      env: { KEEP: "secret-keep", FRESH: "new secret" },
      proxy: "https://someone:example@proxy.invalid",
      models: [{ id: "new", label: "New ACP" }],
    });
    expect(JSON.stringify(saved)).not.toMatch(/new secret|secret-keep|someone:example/);
    await expect(scopedSettings(dir, "device", body, undefined, access)).rejects.toThrow(
      /changed on disk/,
    );
    await scopedSettings(
      dir,
      "device",
      { harness: { action: "remove", id: "fixture", version: saved.version } },
      undefined,
      access,
    );
    expect(Object.keys(parseConfig(fs.readFileSync(file, "utf8")).harnesses ?? {})).toEqual([
      "agy",
    ]);
  });

  it("checks the version and permission for install requests", async () => {
    const { dir, file } = makeBase("[harnesses.cursor]\nmode = 'managed'\n");
    const runtime = new HarnessRuntime();
    const calls: string[] = [];
    const access = {
      editable: true,
      statuses: runtime.statuses.bind(runtime),
      install: (id: string) => (calls.push(id), true),
    };
    const current = await scopedSettings(dir, "device", undefined, undefined, access);
    const body = { harness: { action: "install", id: "cursor", version: current.version } };
    await expect(
      scopedSettings(dir, "device", body, undefined, { ...access, editable: false }),
    ).rejects.toThrow();
    await scopedSettings(dir, "device", body, undefined, access);
    expect(calls).toEqual(["cursor"]);
    expect(fs.readFileSync(file, "utf8")).toBe("[harnesses.cursor]\nmode = 'managed'\n");
  });

  it("edits inline Harness tables without losing the neighboring entries", async () => {
    const { dir, file } = makeBase(
      "harnesses = { claude = { mode = 'system' }, agy = { mode = 'auto' } }\n",
    );
    const runtime = new HarnessRuntime();
    const access = {
      editable: true,
      statuses: runtime.statuses.bind(runtime),
      install: () => false,
    };
    const snapshot = await scopedSettings(dir, "device", undefined, undefined, access);
    await scopedSettings(
      dir,
      "device",
      {
        harness: {
          action: "save",
          version: snapshot.version,
          id: "agy",
          config: { enabled: false },
        },
      },
      undefined,
      access,
    );
    expect(parseConfig(fs.readFileSync(file, "utf8")).harnesses).toEqual({
      claude: { mode: "system" },
      agy: { enabled: false },
    });
  });
});
function makeBase(toml: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-team-settings-"));
  dirs.push(dir);
  const file = path.join(dir, "config.toml");
  fs.writeFileSync(file, toml, "utf8");
  return { dir, file };
}

function getGroup(
  data: { groups: { section: string; name?: string; values: Record<string, unknown> }[] },
  section: string,
  name?: string,
) {
  return data.groups.find((g) => g.section === section && g.name === name);
}

afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("config.toml self-contained options & env fallback", () => {
  it("parses [server], [rtc], and [node] fields and validates bad input", () => {
    const cfg = parseConfig(`
[server]
enabled = true
port = 8443
host = "127.0.0.1"
web_dir = "./dist/web"
debug = false

[rtc]
stun = "stun:stun.example.com:3478"
turn_urls = "turns:turn.example.com:5349"
turn_secret = "super-secret"
turn_key_id = "cf-key-id"
turn_key_api_token = "cf-api-token"

[node]
enabled = true
codex_home = "/custom/codex"
pdfimages = "/usr/bin/pdfimages"
plugin_env_allowlist = ["MY_TOKEN", "OTHER_VAR"]
debug = true
`);
    expect(cfg.server).toMatchObject({
      port: 8443,
      host: "127.0.0.1",
      web_dir: "./dist/web",
      debug: false,
    });
    expect(cfg.rtc).toEqual({
      stun: "stun:stun.example.com:3478",
      turn_urls: "turns:turn.example.com:5349",
      turn_secret: "super-secret",
      turn_key_id: "cf-key-id",
      turn_key_api_token: "cf-api-token",
    });
    expect(cfg.node).toMatchObject({
      codex_home: "/custom/codex",
      pdfimages: "/usr/bin/pdfimages",
      plugin_env_allowlist: ["MY_TOKEN", "OTHER_VAR"],
      debug: true,
    });

    // Empty allowlist array is preserved as an explicit override (distinct from undefined).
    expect(parseConfig(`[node]\nplugin_env_allowlist = []\n`).node.plugin_env_allowlist).toEqual(
      [],
    );

    expect(() => parseConfig(`[server]\nport = 0\n`)).toThrow();
    expect(() => parseConfig(`[server]\nport = 70000\n`)).toThrow();
    expect(() => parseConfig(`[server]\nhost = "  "\n`)).toThrow();
    expect(() => parseConfig(`[server]\nweb_dir = "a\\u0000b"\n`)).toThrow();
    expect(() => parseConfig(`[server]\ndebug = "yes"\n`)).toThrow();
    expect(() => parseConfig(`[rtc]\nunknown = "x"\n`)).toThrow();
    expect(() => parseConfig(`[node]\nplugin_env_allowlist = ["BAD-NAME"]\n`)).toThrow();
    expect(() => parseConfig(`[node]\ndebug = 1\n`)).toThrow();
  });

  it("prefers config.toml over env vars and falls back to env vars when omitted", () => {
    const env: NodeJS.ProcessEnv = {
      AGENT_TEAM_PORT: "9999",
      AGENT_TEAM_HOST: "10.0.0.1",
      AGENT_TEAM_WEB_DIR: "/env/web",
      AGENT_TEAM_STUN: "stun:env.example.com:3478",
      TURN_KEY_ID: "env-key",
      TURN_KEY_API_TOKEN: "env-token",
      TURN_URLS: "turns:env.turn:5349",
      TURN_SECRET: "env-secret",
    };

    const configured = parseConfig(`
[server]
port = 8080
host = "127.0.0.1"
web_dir = "relative-web"

[rtc]
stun = "stun:cfg.example.com:3478"
turn_secret = "cfg-secret"
`);
    expect(resolveServerPort(configured, env)).toBe(8080);
    expect(resolveServerHost(configured, env)).toBe("127.0.0.1");
    expect(resolveServerWebDir(configured, "/base/dir", env)).toBe(
      path.resolve("/base/dir", "relative-web"),
    );
    expect(resolveIceOptions(configured, env)).toEqual({
      YOKE_STUN: "stun:cfg.example.com:3478",
      TURN_KEY_ID: "env-key",
      TURN_KEY_API_TOKEN: "env-token",
      TURN_URLS: "turns:env.turn:5349",
      TURN_SECRET: "cfg-secret",
    });

    const empty = parseConfig("");
    expect(resolveServerPort(empty, env)).toBe(9999);
    expect(resolveServerHost(empty, env)).toBe("10.0.0.1");
    expect(resolveServerWebDir(empty, "/base/dir", env)).toBe("/env/web");
    expect(resolveIceOptions(empty, env)).toEqual({
      YOKE_STUN: "stun:env.example.com:3478",
      TURN_KEY_ID: "env-key",
      TURN_KEY_API_TOKEN: "env-token",
      TURN_URLS: "turns:env.turn:5349",
      TURN_SECRET: "env-secret",
    });
    expect(resolveServerPort(empty, {})).toBe(9800);
    expect(resolveServerHost(empty, {})).toBe("0.0.0.0");
    expect(resolveServerWebDir(empty, "/base/dir", {}, "/fallback")).toBe("/fallback");
  });
});

describe("scopedSettings expanded remote management", () => {
  const sampleAbs = process.platform === "win32" ? "D:\\Books" : "/home/me/Books";
  const sampleAbs2 = process.platform === "win32" ? "D:\\Docs" : "/home/me/Docs";
  const nodeToken = "t".repeat(48);

  it("enforces scope boundaries and never exposes or allows editing node identity/server.enabled", async () => {
    const { dir, file } = makeBase(`
[server]
enabled = false
port = 9100
host = "127.0.0.1"
web_dir = "/var/www/yoke"
debug = true

[rtc]
stun = "stun:stun.example.com:3478"
turn_urls = "turns:user:secretpass@turn.example.com:5349"
turn_secret = "very-secret-turn"
turn_key_id = "key-123"
turn_key_api_token = "very-secret-api"

[node]
enabled = true
id = "wsl-box"
url = "wss://panel.example.org/api/node"
token = "${nodeToken}"
portable = false
idle_reap_sec = 60
proxy = "http://user:proxypass@127.0.0.1:7897"
codex_home = "/home/me/.codex"
pdfimages = "/usr/bin/pdfimages"
plugin_env_allowlist = ["ALPHA", "BETA"]
debug = false

[node.shares.books]
label = "Books"
path = ${JSON.stringify(sampleAbs)}

[harness_proxy]
default = "http://huser:hpass@127.0.0.1:7898"
claude = "http://127.0.0.1:7899"
agy = false
no_proxy = ["internal.example.com", "corp.local"]

[live_browser]
enabled = true
`);

    const all = await scopedSettings(dir, "all");
    const serialized = JSON.stringify(all);
    expect(serialized).not.toContain(nodeToken);
    expect(serialized).not.toContain("wsl-box");
    expect(serialized).not.toContain("panel.example.org");
    expect(serialized).not.toContain("proxypass");
    expect(serialized).not.toContain("hpass");
    expect(serialized).not.toContain("very-secret-turn");
    expect(serialized).not.toContain("very-secret-api");
    expect(serialized).not.toContain("secretpass");

    expect(getGroup(all, "node")?.values).toEqual({
      portable: false,
      idle_reap_sec: 60,
      proxy: true,
      codex_home: "/home/me/.codex",
      pdfimages: "/usr/bin/pdfimages",
      plugin_env_allowlist: "ALPHA, BETA",
      debug: false,
    });
    expect(getGroup(all, "shares", "books")?.values).toEqual({
      label: "Books",
      path: sampleAbs,
    });
    expect(getGroup(all, "harness_proxy")?.values).toEqual({
      default: true,
      claude: "http://127.0.0.1:7899/",
      agy: false,
      no_proxy: "internal.example.com, corp.local",
    });
    expect(getGroup(all, "live_browser")?.values).toEqual({ enabled: true });
    expect(getGroup(all, "server")?.values).toEqual({
      port: 9100,
      host: "127.0.0.1",
      web_dir: "/var/www/yoke",
      debug: true,
    });
    expect(getGroup(all, "rtc")?.values).toEqual({
      stun: "stun:stun.example.com:3478",
      turn_urls: true,
      turn_secret: true,
      turn_key_id: "key-123",
      turn_key_api_token: true,
    });

    const center = await scopedSettings(dir, "center");
    expect(center.groups.map((g) => g.section).sort()).toEqual(["rtc", "server", "workspace"]);

    const device = await scopedSettings(dir, "device");
    expect(device.groups.map((g) => g.section)).toContain("node");
    expect(device.groups.map((g) => g.section)).toContain("shares");
    expect(device.groups.map((g) => g.section)).toContain("harness_proxy");
    expect(device.groups.map((g) => g.section)).toContain("live_browser");
    expect(
      device.groups.some((g) => ["workspace", "server", "rtc", "auth"].includes(g.section)),
    ).toBe(false);

    // Cross-scope PATCH rejected with 403.
    await expect(
      scopedSettings(dir, "device", {
        version: device.version,
        changes: [{ section: "rtc", values: { stun: "stun:other:3478" } }],
      }),
    ).rejects.toThrow(expect.objectContaining({ status: 403 }));
    await expect(
      scopedSettings(dir, "center", {
        version: center.version,
        changes: [{ section: "node", values: { debug: true } }],
      }),
    ).rejects.toThrow(expect.objectContaining({ status: 403 }));

    // Protected fields and non-removable node table are rejected.
    for (const change of [
      { section: "node", values: { token: "x".repeat(48) } },
      { section: "node", values: { id: "other" } },
      { section: "node", values: { url: "wss://other/api/node" } },
      { section: "node", values: { enabled: false } },
      { section: "node", values: null },
      { section: "server", values: { enabled: true } },
    ]) {
      await expect(
        scopedSettings(dir, "all", { version: all.version, changes: [change] }),
      ).rejects.toThrow(SettingsError);
    }

    // File untouched after rejections.
    expect(fs.readFileSync(file, "utf8")).toContain(nodeToken);
  });

  it("round-trips node, shares, harness_proxy, live_browser, server, and rtc edits cleanly", async () => {
    const { dir, file } = makeBase(`
[server]
enabled = true
port = 9800

[node]
enabled = true
id = "node-a"
url = "wss://center.example.com/api/node"
token = "${nodeToken}"
`);
    let snap = await scopedSettings(dir, "all");

    // 1. Edit node fields without disturbing id/url/token/enabled.
    snap = await scopedSettings(dir, "device", {
      version: snap.version,
      changes: [
        {
          section: "node",
          values: {
            portable: true,
            idle_reap_sec: 300,
            proxy: "http://127.0.0.1:7897",
            codex_home: "/opt/codex",
            pdfimages: "/usr/local/bin/pdfimages",
            plugin_env_allowlist: "FOO, BAR, FOO",
            debug: true,
          },
        },
        {
          section: "shares",
          name: "docs",
          values: { label: "Docs", path: sampleAbs2 },
        },
        {
          section: "harness_proxy",
          values: {
            default: "http://127.0.0.1:8001",
            codex: false,
            no_proxy: "a.local, b.local, a.local",
          },
        },
        {
          section: "live_browser",
          values: { enabled: true },
        },
      ],
    });
    expect(getGroup(snap, "node")?.values).toEqual({
      portable: true,
      idle_reap_sec: 300,
      proxy: "http://127.0.0.1:7897/",
      codex_home: "/opt/codex",
      pdfimages: "/usr/local/bin/pdfimages",
      plugin_env_allowlist: "FOO, BAR",
      debug: true,
    });
    expect(getGroup(snap, "shares", "docs")?.values).toEqual({ label: "Docs", path: sampleAbs2 });
    expect(getGroup(snap, "harness_proxy")?.values).toEqual({
      default: "http://127.0.0.1:8001/",
      codex: false,
      no_proxy: "a.local, b.local",
    });
    expect(getGroup(snap, "live_browser")?.values).toEqual({ enabled: true });

    let parsed = parseConfig(fs.readFileSync(file, "utf8"));
    expect(parsed.node.id).toBe("node-a");
    expect(parsed.node.token).toBe(nodeToken);
    expect(parsed.node.plugin_env_allowlist).toEqual(["FOO", "BAR"]);
    expect(parsed.node.shares?.docs).toEqual({ label: "Docs", path: sampleAbs2 });
    expect(parsed.harnessProxy?.proxy).toEqual({
      url: "http://127.0.0.1:8001/",
      noProxy: ["a.local", "b.local"],
    });
    expect(parsed.harnessProxy?.harnessProxies?.codex).toBe(false);
    expect(parsed.liveBrowser?.enabled).toBe(true);

    // 2. Empty CSV removes allowlist and no_proxy; share label can be cleared; stale version fails with 409.
    const staleVersion = snap.version;
    snap = await scopedSettings(dir, "all", {
      version: snap.version,
      changes: [
        { section: "node", values: { plugin_env_allowlist: "  ", proxy: null } },
        { section: "shares", name: "docs", values: { label: null } },
        { section: "harness_proxy", values: { no_proxy: "", codex: null } },
        {
          section: "server",
          values: { port: 8888, host: "127.0.0.1", web_dir: "./w", debug: true },
        },
        {
          section: "rtc",
          values: {
            stun: "stun:stun.example.com:3478",
            turn_urls: "turns:turn.example.com:5349",
            turn_secret: "secret-1",
          },
        },
      ],
    });
    await expect(
      scopedSettings(dir, "all", {
        version: staleVersion,
        changes: [{ section: "node", values: { debug: false } }],
      }),
    ).rejects.toThrow(expect.objectContaining({ status: 409 }));

    expect(getGroup(snap, "node")?.values.plugin_env_allowlist).toBeUndefined();
    expect(getGroup(snap, "node")?.values.proxy).toBeUndefined();
    expect(getGroup(snap, "shares", "docs")?.values).toEqual({ path: sampleAbs2 });
    expect(getGroup(snap, "harness_proxy")?.values.no_proxy).toBeUndefined();
    expect(getGroup(snap, "harness_proxy")?.values.codex).toBeUndefined();
    expect(getGroup(snap, "server")?.values).toEqual({
      port: 8888,
      host: "127.0.0.1",
      web_dir: "./w",
      debug: true,
    });
    expect(getGroup(snap, "rtc")?.values).toEqual({
      stun: "stun:stun.example.com:3478",
      turn_urls: "turns:turn.example.com:5349",
      turn_secret: true,
    });

    // 3. Remove share, harness_proxy, live_browser, and rtc.
    snap = await scopedSettings(dir, "all", {
      version: snap.version,
      changes: [
        { section: "shares", name: "docs", values: null },
        { section: "harness_proxy", values: null },
        { section: "live_browser", values: null },
        { section: "rtc", values: null },
      ],
    });
    expect(getGroup(snap, "shares", "docs")).toBeUndefined();
    expect(getGroup(snap, "harness_proxy")).toBeUndefined();
    expect(getGroup(snap, "live_browser")).toBeUndefined();
    expect(getGroup(snap, "rtc")).toBeUndefined();
    parsed = parseConfig(fs.readFileSync(file, "utf8"));
    expect(parsed.node.shares).toBeUndefined();
    expect(parsed.harnessProxy).toBeUndefined();
    expect(parsed.liveBrowser).toBeUndefined();
    expect(parsed.rtc).toBeUndefined();
    expect(parsed.node.id).toBe("node-a");
    expect(parsed.node.token).toBe(nodeToken);
  });

  it("validates share IDs, paths, proxy URLs, allowlist entries, and custom fields in live_browser", async () => {
    const { dir } = makeBase(`
[live_browser]
enabled = true
executable_path = "/usr/bin/chromium"
`);
    const snap = await scopedSettings(dir, "all");
    for (const change of [
      { section: "shares", name: "bad/id", values: { path: sampleAbs } },
      { section: "shares", name: "ok", values: { path: "relative/path" } },
      { section: "shares", name: "ok", values: { label: "Missing path" } },
      { section: "shares", values: { path: sampleAbs } },
      { section: "node", values: { proxy: "ftp://bad" } },
      { section: "node", values: { plugin_env_allowlist: "1INVALID" } },
      { section: "harness_proxy", values: { claude: "http://127.0.0.1:8080?x=1" } },
      { section: "live_browser", values: null },
      { section: "live_browser", values: { desktop: true } },
      { section: "live_browser", values: { target_id: "tab" } },
      { section: "live_browser", values: { idle_seconds: 5 } },
    ]) {
      await expect(
        scopedSettings(dir, "all", { version: snap.version, changes: [change] }),
      ).rejects.toThrow(SettingsError);
    }

    // Editing live_browser.enabled succeeds and preserves executable_path.
    const updated = await scopedSettings(dir, "device", {
      version: snap.version,
      changes: [{ section: "live_browser", values: { enabled: false } }],
    });
    expect(getGroup(updated, "live_browser")?.values).toEqual({ enabled: false });
    expect(parseConfig(fs.readFileSync(path.join(dir, "config.toml"), "utf8")).liveBrowser).toEqual(
      {
        enabled: false,
        mode: "isolated",
        executable_path: "/usr/bin/chromium",
      },
    );
  });
});
