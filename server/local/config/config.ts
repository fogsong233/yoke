import { probeEndpoint, usagePricing, type UsagePricing } from "yoke-wire/protocol/usage";
import { storageSchema, type StorageFields } from "./storage";
import { configurationFile } from "yoke-wire/runtime-storage";
import * as fs from "fs";
import * as path from "path";
import TOML from "@iarna/toml";
import { z } from "zod";
import { shareId } from "yoke-wire/protocol/shares";
import { harnessConfigs } from "yoke-wire/protocol/harness";
import {
  liveBrowser,
  directSurface,
  nodeProxy,
  type AccountConfig,
  type BrowserConfig,
  type DeviceConfig,
  type NodeConfig,
  type ProjectsConfig,
  type ProviderConfig,
  type ProxyOptions,
  type ProxySetting,
} from "yoke-wire/config";

export interface ServerConfig {
  remote_uploads_url?: string;
  port?: number;
  host?: string;
  web_dir?: string;
  debug?: boolean;
}

export interface RtcConfig {
  stun?: string;
  turn_urls?: string;
  turn_secret?: string;
  turn_key_id?: string;
  turn_key_api_token?: string;
}

export interface WorkspaceConfig {
  // Workspaces idle for this long are archived automatically: their messages
  // leave memory, idle CLI processes are shut down and the sidebar folds them
  // into an "Archived" section. 0 disables the sweep.
  archive_after_days: number;
}

export const DEFAULT_ARCHIVE_AFTER_DAYS = 14;

export interface AuthConfig {
  username: string;
  password: string;
  session_secret: string;
  max_age_days: number;
}

export interface HostConfig {
  label: string;
  type: "local";
}

const configuredShares = z
  .record(
    shareId,
    z
      .object({
        label: z.string().trim().min(1).max(128).optional(),
        path: z
          .string()
          .min(1)
          .refine((p) => path.isAbsolute(p) && !p.includes("\0")),
      })
      .strict(),
  )
  .refine((items) => Object.keys(items).length <= 64);
const proxySetting = z.union([z.string(), z.literal(false)]);
const harnessProxy = z.strictObject({
  default: proxySetting.optional(),
  claude: proxySetting.optional(),
  codex: proxySetting.optional(),
  cursor: proxySetting.optional(),
  agy: proxySetting.optional(),
  qoder: proxySetting.optional(),
  no_proxy: z.array(z.string().trim().min(1)).optional(),
});

function harnessProxyOptions(input: unknown): ProxyOptions {
  const { default: common, no_proxy: noProxy, ...overrides } = harnessProxy.parse(input);
  const parse = (value: string | false | undefined): ProxySetting | undefined => {
    if (value === false) return false;
    const url = nodeProxy(value);
    return url ? { url, noProxy } : undefined;
  };
  return {
    proxy: parse(common),
    harnessProxies: Object.fromEntries(
      Object.entries(overrides).map(([id, value]) => [id, parse(value)]),
    ),
  };
}

const nonEmptyNoNul = z
  .string()
  .trim()
  .min(1)
  .refine((s) => !s.includes("\0"));
const envVarName = z
  .string()
  .trim()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const rtcConfig = z.strictObject({
  stun: nonEmptyNoNul.optional(),
  turn_urls: nonEmptyNoNul.optional(),
  turn_secret: nonEmptyNoNul.optional(),
  turn_key_id: nonEmptyNoNul.optional(),
  turn_key_api_token: nonEmptyNoNul.optional(),
});

export function isSetupPending(raw: string) {
  const doc = TOML.parse(raw);
  return Object.hasOwn(doc, "storage") && Object.keys(doc).length === 1;
}

export interface AppConfig extends DeviceConfig {
  usagePricing?: UsagePricing;
  storage?: StorageFields;
  node: NodeConfig & { idle_reap_sec: number };
  serverEnabled: boolean;
  nodes: Record<string, { label: string; tokenHash: string }>;
  server: ServerConfig;
  rtc?: RtcConfig;
  workspace: WorkspaceConfig;
  auth: AuthConfig | null;
  hosts: Record<string, HostConfig>;
}

export function loadConfig(baseDir: string): AppConfig {
  const configPath = configurationFile(baseDir, path.join);
  if (!fs.existsSync(configPath)) {
    throw new Error(
      `Config file not found: ${configPath}\nCopy config.example.toml to config.toml to get started.`,
    );
  }
  const raw = fs.readFileSync(configPath, "utf-8");
  return parseConfig(raw);
}

export function parseConfig(raw: string): AppConfig {
  const parsed = TOML.parse(raw) as Record<string, unknown>;

  const serverSection = parsed.server as Record<string, unknown> | undefined;
  const server: ServerConfig = {
    remote_uploads_url: (serverSection?.remote_uploads_url as string) || undefined,
    ...(serverSection?.port !== undefined
      ? { port: z.int().min(1).max(65535).parse(serverSection.port) }
      : {}),
    ...(serverSection?.host !== undefined ? { host: nonEmptyNoNul.parse(serverSection.host) } : {}),
    ...(serverSection?.web_dir !== undefined
      ? { web_dir: nonEmptyNoNul.parse(serverSection.web_dir) }
      : {}),
    ...(serverSection?.debug !== undefined
      ? { debug: z.boolean().parse(serverSection.debug) }
      : {}),
  };

  const wsSection = parsed.workspace as Record<string, unknown> | undefined;
  const archiveDays = wsSection?.archive_after_days;
  const workspace: WorkspaceConfig = {
    archive_after_days:
      typeof archiveDays === "number" && archiveDays >= 0
        ? archiveDays
        : DEFAULT_ARCHIVE_AFTER_DAYS,
  };

  const hosts: Record<string, HostConfig> = {};
  const rawHosts = parsed.hosts;
  if (rawHosts && typeof rawHosts === "object") {
    for (const [id, cfg] of Object.entries(rawHosts as Record<string, unknown>)) {
      if (cfg && typeof cfg === "object") {
        const c = cfg as Record<string, string>;
        hosts[id] = {
          label: c.label ?? id,
          type: "local",
        };
      }
    }
  }
  if (Object.keys(hosts).length === 0) {
    hosts["local"] = { label: "Local", type: "local" };
  }

  const providers: Record<string, ProviderConfig> = {};
  const rawProviders = parsed.providers;
  if (rawProviders && typeof rawProviders === "object") {
    for (const [name, cfg] of Object.entries(rawProviders as Record<string, unknown>)) {
      if (cfg && typeof cfg === "object") {
        const c = cfg as Record<string, string>;
        if (c.api_key && c.base_url) {
          providers[name] = { api_key: c.api_key, base_url: c.base_url };
        }
      }
    }
  }

  let auth: AuthConfig | null = null;
  const rawAuth = parsed.auth as Record<string, unknown> | undefined;
  if (rawAuth) {
    // A half-filled [auth] must not silently turn login off.
    for (const key of ["username", "password", "session_secret"]) {
      if (!rawAuth[key]) throw new Error(`[auth] is missing ${key}`);
    }
    auth = {
      username: rawAuth.username as string,
      password: rawAuth.password as string,
      session_secret: rawAuth.session_secret as string,
      max_age_days: (rawAuth.max_age_days as number) ?? 30,
    };
  }

  const accounts: Record<string, AccountConfig> = {};
  const rawAccounts = parsed.accounts;
  if (rawAccounts && typeof rawAccounts === "object") {
    for (const [name, val] of Object.entries(rawAccounts as Record<string, unknown>)) {
      const c = val as Record<string, string>;
      if (c?.oauth_token) accounts[name] = { oauth_token: c.oauth_token };
    }
  }

  const rawCursor = parsed.cursor as Record<string, unknown> | undefined;
  const cursor =
    typeof rawCursor?.api_key === "string" && rawCursor.api_key
      ? { api_key: rawCursor.api_key }
      : null;

  const rawProjects = parsed.projects as Record<string, unknown> | undefined;
  const projects: ProjectsConfig = {
    ...(typeof rawProjects?.model === "string" &&
      rawProjects.model && { model: rawProjects.model }),
    ...(typeof rawProjects?.effort === "string" &&
      rawProjects.effort && { effort: rawProjects.effort }),
  };

  let browser: BrowserConfig | null = null;
  const rawBrowser = parsed.browser as Record<string, unknown> | undefined;
  if (rawBrowser && typeof rawBrowser === "object") {
    const str = (k: string) =>
      typeof rawBrowser[k] === "string" && rawBrowser[k].trim() ? rawBrowser[k].trim() : undefined;
    const socket = str("socket");
    const ws_endpoint = str("ws_endpoint");
    const user_data_dir = str("user_data_dir");
    const token = str("token");
    const idle_timeout = str("idle_timeout");
    const modes = [
      socket && "socket",
      ws_endpoint && "ws_endpoint",
      user_data_dir && "user_data_dir",
    ].filter(Boolean);
    if (modes.length > 1) {
      throw new Error(`[browser] ${modes.join(" and ")} are mutually exclusive`);
    }
    if (ws_endpoint && !/^wss?:\/\//.test(ws_endpoint)) {
      throw new Error(`[browser] ws_endpoint must start with ws:// or wss://`);
    }
    if (token && !ws_endpoint) {
      throw new Error(`[browser] token requires ws_endpoint`);
    }
    browser = {
      ...(user_data_dir && { user_data_dir }),
      ...(socket && { socket }),
      ...(ws_endpoint && { ws_endpoint }),
      ...(token && { token }),
      background_new_pages:
        typeof rawBrowser.background_new_pages === "boolean"
          ? rawBrowser.background_new_pages
          : true,
      redact_network_headers:
        typeof rawBrowser.redact_network_headers === "boolean"
          ? rawBrowser.redact_network_headers
          : true,
      ...(idle_timeout && { idle_timeout }),
    };
  }

  const flag = (v: unknown) => {
    if (v !== undefined && typeof v !== "boolean") throw Error("Expected boolean enabled");
    return v !== false;
  };
  const serverEnabled = flag(serverSection?.enabled);
  const n = parsed.node as Record<string, unknown> | undefined;
  const node: AppConfig["node"] = {
    enabled: flag(n?.enabled),
    idle_reap_sec: z.int().min(0).max(2_147_483).default(0).parse(n?.idle_reap_sec),
    portable: n?.portable !== undefined && flag(n.portable),
    proxy: nodeProxy(n?.proxy),
    ...(n?.codex_home !== undefined ? { codex_home: nonEmptyNoNul.parse(n.codex_home) } : {}),
    ...(n?.pdfimages !== undefined ? { pdfimages: nonEmptyNoNul.parse(n.pdfimages) } : {}),
    ...(n?.plugin_env_allowlist !== undefined
      ? { plugin_env_allowlist: z.array(envVarName).parse(n.plugin_env_allowlist) }
      : {}),
    ...(n?.debug !== undefined ? { debug: z.boolean().parse(n.debug) } : {}),
    ...(n?.allow_remote_harness_config !== undefined
      ? { allow_remote_harness_config: z.boolean().parse(n.allow_remote_harness_config) }
      : {}),
    ...(n?.shares !== undefined ? { shares: configuredShares.parse(n.shares) } : {}),
    id: typeof n?.id === "string" ? n.id : "local",
    url: typeof n?.url === "string" ? n.url : "",
    token: typeof n?.token === "string" ? n.token : "",
  };
  const validId = (id: string) =>
    /^[a-zA-Z0-9_-]{1,64}$/.test(id) && !Object.hasOwn(Object.prototype, id);
  if (!serverEnabled && node.enabled) {
    if (!validId(node.id) || node.id === "local" || !/^[-_a-zA-Z0-9]{43,}$/.test(node.token))
      throw Error("Invalid node id or token");
    let url: URL;
    try {
      url = new URL(node.url);
    } catch {
      throw Error("Invalid node URL");
    }
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(
        url.protocol === "wss:" ||
        (url.protocol === "ws:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))
      )
    )
      throw Error("Use wss for remote nodes");
  }
  if (!node.enabled) for (const id of Object.keys(hosts)) delete hosts[id];
  const nodes: AppConfig["nodes"] = {};
  for (const [id, c] of Object.entries(
    (parsed.nodes ?? {}) as Record<string, Record<string, string>>,
  )) {
    if (
      !auth ||
      !validId(id) ||
      id === "local" ||
      hosts[id] ||
      !/^[a-f0-9]{64}$/.test(c.token_sha256) ||
      Object.values(nodes).some((n) => n.tokenHash === c.token_sha256)
    )
      throw Error("Each remote node needs panel login and a unique id and token_sha256");
    nodes[id] = { label: c.label ?? id, tokenHash: c.token_sha256 };
  }
  return {
    ...(parsed.storage !== undefined ? { storage: storageSchema.parse(parsed.storage) } : {}),
    ...(parsed.usage_pricing !== undefined
      ? { usagePricing: usagePricing.parse(parsed.usage_pricing) }
      : {}),
    ...(parsed.model_probes !== undefined
      ? {
          modelProbes: z
            .record(z.string().min(1).max(200), probeEndpoint)
            .parse(parsed.model_probes),
        }
      : {}),
    serverEnabled,
    node,
    nodes,
    server,
    ...(parsed.rtc !== undefined ? { rtc: rtcConfig.parse(parsed.rtc) } : {}),
    workspace,
    auth,
    hosts,
    providers,
    accounts,
    cursor,
    projects,
    browser,
    ...(parsed.harnesses === undefined
      ? {}
      : { harnesses: harnessConfigs.parse(parsed.harnesses) }),
    ...(parsed.harness_proxy === undefined
      ? {}
      : { harnessProxy: harnessProxyOptions(parsed.harness_proxy) }),
    ...(parsed.live_browser === undefined
      ? {}
      : { liveBrowser: liveBrowser.parse(parsed.live_browser) }),
    ...(parsed.direct === undefined ? {} : { direct: directSurface.parse(parsed.direct) }),
  };
}

// Where to fail over when `current` (undefined = local) hits a weekly-type
// limit: the first other configured account, else back to local, else
// nowhere (returns undefined). null = local login.
export function pickFailoverAccount(
  current: string | undefined,
  accounts: Record<string, AccountConfig>,
): string | null | undefined {
  const others = Object.keys(accounts).filter((a) => a !== current);
  if (others.length > 0) return others[0];
  if (current !== undefined) return null;
  return undefined;
}
