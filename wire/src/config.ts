import { z } from "zod";
import type { Backend } from "./models";
import type { HarnessConfig } from "./protocol/harness";
import type { ProbeEndpoint, UsagePricing } from "./protocol/usage";

// A named Claude account backed by a long-lived OAuth token from
// `claude setup-token`. The locally logged-in account needs no entry.
export interface AccountConfig {
  oauth_token: string;
}

export interface ProviderConfig {
  api_key: string;
  base_url: string;
}

// The model, and its effort, a new project's lead runs on, and the workers
// it starts without naming one.
export interface ProjectsConfig {
  model?: string;
  effort?: string;
}

// The Cursor API key the cursor/ models run on (a user or service account
// key, billed to its plan).
export interface CursorConfig {
  api_key: string;
}

// Browser control via the bundled `chrome-devtools` CLI (~/.config/cd4a/config.json).
// Absent means `agent-team` leaves cd4a untouched; an empty [browser] auto-connects
// to the local Chrome (or Windows Chrome on WSL2).
export interface BrowserConfig {
  user_data_dir?: string;
  // Remote Linux <- SSH -R Unix socket; bridged locally behind a per-boot token.
  socket?: string;
  ws_endpoint?: string;
  token?: string;
  background_new_pages: boolean;
  redact_network_headers: boolean;
  idle_timeout?: string;
}

export const liveBrowser = z.strictObject({
  desktop: z.boolean().optional(),
  target_id: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,128}$/)
    .optional(),
  profiles: z
    .array(
      z
        .string()
        .regex(/^[a-z][a-z0-9_-]{0,30}$/)
        .refine((v) => v !== "default"),
    )
    .max(8)
    .optional(),
  idle_seconds: z.int().min(15).max(86400).optional(),
  enabled: z.boolean().default(true),
  mode: z.enum(["isolated", "attach"]).default("isolated"),
  executable_path: z.string().min(1).optional(),
  ws_endpoint: z.url({ protocol: /^wss?$/ }).optional(),
  user_data_dir: z.string().min(1).optional(),
  token: z.string().min(1).optional(),
});
export type LiveBrowserConfig = z.infer<typeof liveBrowser>;

export const directSurface = z.strictObject({
  port: z.int().min(1).max(65_535),
  certificate: z.string().min(1),
  key: z.string().min(1),
  hostname: z
    .string()
    .regex(/^[a-z\d](?:[a-z\d.-]*[a-z\d])?$/i)
    .max(253)
    .optional(),
  origin: z.url({ protocol: /^https?$/ }).optional(),
});
export type DirectSurfaceConfig = z.infer<typeof directSurface>;

export interface NodeConfig {
  shares?: Record<string, { label?: string; path: string }>;
  enabled: boolean;
  portable?: boolean;
  proxy?: string;
  codex_home?: string;
  pdfimages?: string;
  plugin_env_allowlist?: string[];
  allow_remote_harness_config?: boolean;
  debug?: boolean;
  id: string;
  url: string;
  token: string;
}
export function nodeProxy(value: unknown): string | undefined {
  if (value === undefined) return;
  if (typeof value === "string" && /^https?:\/\/[^\s/?#\\]+\/?$/i.test(value)) {
    const url = URL.parse(value);
    if (url && url.port !== "0") {
      try {
        decodeURIComponent(url.username);
        decodeURIComponent(url.password);
        return url.href;
      } catch {
        throw Error("Invalid node proxy URL");
      }
    }
  }
  throw Error("Invalid node proxy URL");
}

export type ProxySetting = { url: string; noProxy?: readonly string[] } | false;
export interface ProxyOptions {
  proxy?: ProxySetting;
  harnessProxies?: Partial<Record<Backend, ProxySetting | undefined>>;
}

export interface DeviceConfig {
  node: NodeConfig;
  accounts: Record<string, AccountConfig>;
  providers: Record<string, ProviderConfig>;
  modelProbes?: Record<string, ProbeEndpoint>;
  usagePricing?: UsagePricing;
  cursor: CursorConfig | null;
  projects: ProjectsConfig;
  browser: BrowserConfig | null;
  liveBrowser?: LiveBrowserConfig;
  direct?: DirectSurfaceConfig;
  harnessProxy?: ProxyOptions;
  harnesses?: Record<string, HarnessConfig>;
}

// Which account a session should run on: an explicit per-agent account wins,
// otherwise the runtime default (when it still exists in config), otherwise
// the local login.
export function effectiveAccount(
  explicit: string | undefined,
  defaultAccount: string | null,
  accounts: Record<string, AccountConfig>,
): string | undefined {
  if (explicit && accounts[explicit]) return explicit;
  if (explicit) return undefined; // stale explicit account: fall back to local
  if (defaultAccount && accounts[defaultAccount]) return defaultAccount;
  return undefined;
}
