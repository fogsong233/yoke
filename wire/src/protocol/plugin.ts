import { z } from "zod";
import { compileCron } from "./cron";

const name = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const key = z.string().min(1).max(200);
const label = z.string().min(1).max(500);
const text = z.string().max(64_000);
const list = <T extends z.ZodType>(item: T) => z.array(item).max(128);
const keyed = <T extends z.ZodType>(item: T) => z.record(name, item);
const jsonObject = z.record(key, z.json());
export const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const workspaceViewMode = z.enum(["fullscreen", "split", "launcher", "standalone"]);
export const workspaceView = z.strictObject({
  viewId: name,
  mode: workspaceViewMode,
});
export type WorkspaceView = z.infer<typeof workspaceView>;

const action = z.strictObject({
  action: name,
  confirm: label.optional(),
  value: z.json().optional(),
});
const cell = z.union([z.string().max(4000), z.number(), z.boolean(), z.null()]);
const option = z.strictObject({ label, value: key });
const field = z.strictObject({
  name,
  label,
  type: z.enum(["text", "number", "toggle", "select"]),
  value: cell.optional(),
  options: list(option).optional(),
});
const point = z.tuple([z.string().max(160), z.number()]);
const candle = z.tuple([z.string().max(160), z.number(), z.number(), z.number(), z.number()]);
const series = z.strictObject({ label, points: z.array(point).max(800) });
const chart = z.discriminatedUnion("chart", [
  z.strictObject({ chart: z.literal("candlestick"), candles: z.array(candle).max(800) }),
  z.strictObject({ chart: z.enum(["line", "bar", "area"]), series: z.array(series).min(1).max(8) }),
]);
const components = {
  chat_embed: z.strictObject({ type: z.literal("chat_embed") }),
  kv: z.strictObject({
    type: z.literal("kv"),
    items: list(z.strictObject({ label, value: cell })),
  }),
  table: z.strictObject({
    type: z.literal("table"),
    columns: z.array(label).min(1).max(20),
    rows: z.array(z.array(cell).max(20)).max(500),
  }),
  chart: z.strictObject({ type: z.literal("chart"), label: label.optional(), data: chart }),
  log_stream: z.strictObject({ type: z.literal("log_stream"), lines: list(z.string().max(4000)) }),
  markdown: z.strictObject({ type: z.literal("markdown"), text }),
  diff: z.strictObject({ type: z.literal("diff"), text }),
  button: action.extend({ type: z.literal("button"), label }),
  toggle: action.extend({ type: z.literal("toggle"), label, checked: z.boolean() }),
  select: action.extend({
    type: z.literal("select"),
    label,
    selected: key.optional(),
    options: list(option),
  }),
  form: action.extend({
    type: z.literal("form"),
    label,
    fields: list(field),
    submit: label.optional(),
  }),
} as const;

type Leaf = z.infer<(typeof components)[keyof typeof components]>;
type Container = {
  type: "page" | "column" | "row" | "grid" | "card" | "scroll";
  title?: string;
  columns?: number;
  children: UiNode[];
};
type Tabs = { type: "tabs"; tabs: { label: string; children: UiNode[] }[] };
export type UiNode = (Leaf | Container | Tabs) & { id: string };

const [firstLeaf, ...otherLeaves] = Object.values(components).map((schema) =>
  schema.extend({ id: key }),
);
const leafNode = z.discriminatedUnion("type", [firstLeaf, ...otherLeaves]);
const uiNode: z.ZodType<UiNode> = z.lazy(() =>
  z.union([
    leafNode,
    z.strictObject({
      id: key,
      type: z.enum(["page", "column", "row", "grid", "card", "scroll"]),
      title: label.optional(),
      columns: z.int().min(1).max(8).optional(),
      children: list(uiNode),
    }),
    z.strictObject({
      id: key,
      type: z.literal("tabs"),
      tabs: list(z.strictObject({ label, children: list(uiNode) })),
    }),
  ]),
);
export const uiComponentTypes = [
  "page",
  "column",
  "row",
  "grid",
  "tabs",
  "card",
  "scroll",
  ...Object.keys(components),
];

export function walkUi(root: UiNode, visit: (node: UiNode) => void) {
  visit(root);
  if ("children" in root) for (const child of root.children) walkUi(child, visit);
  if (root.type === "tabs")
    for (const tab of root.tabs) for (const child of tab.children) walkUi(child, visit);
}

function boundedJson(value: unknown) {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length <= 128_000;
  } catch {
    return false;
  }
}
function boundedTree(value: unknown) {
  if (!boundedJson(value)) return false;
  const pending = [{ value, depth: 0 }];
  const ids = new Set<string>();
  while (pending.length) {
    const { value, depth } = pending.pop()!;
    if (
      depth > 16 ||
      ids.size >= 500 ||
      !value ||
      typeof value !== "object" ||
      !("id" in value) ||
      typeof value.id !== "string" ||
      ids.has(value.id)
    )
      return false;
    ids.add(value.id);
    if ("children" in value && Array.isArray(value.children)) {
      for (const child of value.children as unknown[])
        pending.push({ value: child, depth: depth + 1 });
    }
    if ("tabs" in value && Array.isArray(value.tabs)) {
      for (const tab of value.tabs as { children?: unknown[] }[]) {
        if (!Array.isArray(tab?.children)) return false;
        for (const child of tab.children) pending.push({ value: child, depth: depth + 1 });
      }
    }
  }
  return true;
}

const tree = z
  .unknown()
  .refine(boundedTree, "Invalid UI tree size, nesting or node IDs")
  .pipe(uiNode);
export const pluginUi = z.strictObject({ kind: z.literal("ui"), tree });
export type PluginUi = z.infer<typeof pluginUi>;
const output = z.union([
  z.strictObject({ text, ui: pluginUi.optional() }),
  z.strictObject({ text: text.optional(), ui: pluginUi }),
]);
export const pluginOutput = output;
export type PluginOutput = z.infer<typeof output>;

const asset = z.string().min(1).max(260);
export const webAppAssetTypes = {
  ".html": "text/html",
  ".htm": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".txt": "text/plain",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
} as const;
export const webAppAssetLimit = 512 * 1024;
export const webAppPackageLimit = 4 * 1024 * 1024;
const webAppPath = asset.regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/);
const webAppEntry = webAppPath.regex(/^widgets\/[^/]+\/.+\.html?$/i);

function parseIpv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function isBlockedIpv4(octets: number[]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

function parseIpv6(raw: string): number[] | null {
  const host = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
  const zoneIdx = host.indexOf("%");
  const clean = zoneIdx >= 0 ? host.slice(0, zoneIdx) : host;
  if (!clean.includes(":")) return null;
  const halves = clean.split("::");
  if (halves.length > 2) return null;
  const expandSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4(token);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(token)) return null;
        out.push(parseInt(token, 16));
      }
    }
    return out;
  };
  const left = expandSide(halves[0]);
  const right = halves.length === 2 ? expandSide(halves[1]) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6(groups: number[]): boolean {
  const allZero = groups.every((g) => g === 0);
  if (allZero) return true; // ::
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true; // ::1
  // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::/96
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    (groups[5] === 0xffff || groups[5] === 0)
  ) {
    const octets = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
    return isBlockedIpv4(octets);
  }
  // IPv4-translated ::ffff:0:0:0/96
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0xffff &&
    groups[5] === 0
  )
    return true;
  // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
  if (groups[0] === 0x0064 && groups[1] === 0xff9b) return true;
  // Discard 100::/64
  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true;
  // Teredo 2001::/32, Documentation 2001:db8::/32, 6to4 2002::/16
  if (groups[0] === 0x2001 && (groups[1] === 0x0000 || groups[1] === 0x0db8)) return true;
  if (groups[0] === 0x2002) return true;
  // Unique local fc00::/7
  if ((groups[0] & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10 & deprecated site-local fec0::/10
  if ((groups[0] & 0xffc0) === 0xfe80 || (groups[0] & 0xffc0) === 0xfec0) return true;
  // Multicast ff00::/8
  if ((groups[0] & 0xff00) === 0xff00) return true;
  return false;
}

export function isBlockedNetworkAddress(ip: string): boolean {
  const trimmed = ip.trim();
  const v4 = parseIpv4(trimmed);
  if (v4) return isBlockedIpv4(v4);
  const v6 = parseIpv6(trimmed);
  if (v6) return isBlockedIpv6(v6);
  return true;
}

export function isBlockedNetworkHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (!normalized) return true;
  if (normalized.includes("*") || normalized.includes("%")) return true;
  if (normalized.startsWith("[") && normalized.endsWith("]")) {
    const v6 = parseIpv6(normalized);
    return !v6 || isBlockedIpv6(v6);
  }
  if (normalized.includes(":")) {
    const v6 = parseIpv6(normalized);
    return !v6 || isBlockedIpv6(v6);
  }
  const v4 = parseIpv4(normalized);
  if (v4) return isBlockedIpv4(v4);
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".localdomain") ||
    normalized.endsWith(".internal") ||
    normalized.endsWith(".home.arpa") ||
    normalized.endsWith(".lan") ||
    normalized.endsWith(".intranet") ||
    !normalized.includes(".")
  ) {
    return true;
  }
  return false;
}

export const webAppOrigin = z
  .string()
  .min(8)
  .max(256)
  .refine((value) => {
    if (value.includes("*") || /\s/.test(value)) return false;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return false;
    }
    if (url.protocol !== "https:") return false;
    if (url.username || url.password) return false;
    if (url.pathname !== "/" || url.search || url.hash) return false;
    if (url.origin !== value) return false;
    if (url.port === "0") return false;
    return !isBlockedNetworkHost(url.hostname);
  }, "Allow origins must be exact public https:// origins without wildcards, paths or credentials");

export const webAppFetchMethod = z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
export const webAppFetchHeaders = z
  .record(z.string().min(1).max(128), z.string().max(4096))
  .refine((headers) => Object.keys(headers).length <= 32, "Too many request headers");
export const webAppFetchInit = z.strictObject({
  method: webAppFetchMethod.optional(),
  headers: webAppFetchHeaders.optional(),
  body: z.string().max(64_000).optional(),
});
export type WebAppFetchInit = z.infer<typeof webAppFetchInit>;
const webAppData = z.unknown().refine(boundedJson, "Widget data exceeds its limit").pipe(z.json());
export const webAppView = z.strictObject({
  kind: z.literal("web_app"),
  viewId: name,
  actions: list(z.strictObject({ id: name, confirm: label.optional() })),
  allowOrigins: list(webAppOrigin).optional(),
  data: webAppData.optional(),
});
export const webAppBundle = z.strictObject({
  entry: webAppPath,
  assets: z
    .record(webAppPath, z.string().max(Math.ceil(webAppAssetLimit / 3) * 4))
    .refine(
      (assets) =>
        Object.keys(assets).length <= 384 &&
        Object.values(assets).reduce((size, body) => size + body.length, 0) <=
          Math.ceil(webAppPackageLimit / 3) * 4,
      "Web app assets exceed their limit",
    ),
});

const script = z.strictObject({
  script: asset,
  args: list(z.string().max(4000)).optional(),
  timeout_ms: z.int().min(50).max(15_000).optional(),
});
const command = z
  .strictObject({
    id: name,
    description: label.optional(),
    silent_to_agent: z.boolean().optional(),
    content: output.optional(),
    run: script.optional(),
  })
  .refine((c) => !!c.content !== !!c.run, "Use exactly one of content and run");
const nativeView = z
  .strictObject({
    id: name,
    title: label,
    kind: z.literal("ui").optional(),
    mode: workspaceViewMode.optional(),
    ui: pluginUi.optional(),
    widget: asset.optional(),
    run: script.optional(),
  })
  .refine(
    (v) => Number(!!v.ui) + Number(!!v.widget) + Number(!!v.run) === 1,
    "Use exactly one of ui, widget and run",
  );
const view = z.discriminatedUnion("kind", [
  nativeView,
  z.strictObject({
    kind: z.literal("web_app"),
    id: name,
    title: label,
    mode: workspaceViewMode.optional(),
    entry: webAppEntry,
    actions: list(name).optional(),
    allow_origins: list(webAppOrigin).optional(),
  }),
]);
const actionSpec = z.strictObject({ id: name, run: script, confirm: label.optional() });
const mcp = z.strictObject({ name, run: script });
const probeBase = {
  id: name,
  label: label.optional(),
  interval_sec: z.int().min(5).max(3600).optional(),
};
const probe = z.discriminatedUnion("type", [
  z.strictObject({ ...probeBase, type: z.literal("http"), url: z.url({ protocol: /^https?$/ }) }),
  z.strictObject({
    ...probeBase,
    type: z.literal("tcp"),
    host: key,
    port: z.int().min(1).max(65535),
  }),
  z.strictObject({ ...probeBase, type: z.literal("command"), run: script }),
]);
const readonlyProgram = z.strictObject({
  script: asset,
  timeout_ms: script.shape.timeout_ms,
});
export type ReadonlyProgram = z.infer<typeof readonlyProgram>;
const triggerTarget = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("lead") }),
  z.strictObject({ kind: z.literal("workspace"), workspace_id: key }),
  z.strictObject({ kind: z.literal("widget"), workspace_id: key, node_id: key.optional() }),
]);
const triggerBase = {
  id: name,
  label: label.optional(),
  enabled: z.boolean().optional(),
  cooldown_sec: z.int().min(1).max(86_400),
  max_concurrency: z
    .int()
    .min(1)
    .max(4)
    .optional()
    .describe("Maximum simultaneous runs. Defaults to 1."),
  gate: script,
  worker: readonlyProgram,
  target: triggerTarget.optional(),
};
export const pluginTrigger = z.discriminatedUnion("type", [
  z.strictObject({
    ...triggerBase,
    type: z.literal("cron"),
    cron: z
      .string()
      .max(160)
      .refine((text) => {
        try {
          compileCron(text);
          return true;
        } catch {
          return false;
        }
      }, "Invalid five-field cron expression"),
  }),
  z.strictObject({
    ...triggerBase,
    type: z.enum(["probe_down", "probe_change"]),
    probe: name,
  }),
]);
export type PluginTrigger = z.infer<typeof pluginTrigger>;
const role = z.strictObject({
  workspace_id: key,
  description: label.optional(),
  queries: keyed(z.strictObject({ from: list(name).min(1), run: readonlyProgram })).optional(),
});
export const roleInquiry = z.strictObject({
  role: name,
  query: name,
  input: webAppData.optional(),
});
export const gateResult = z.discriminatedUnion("trigger", [
  z.strictObject({ trigger: z.literal(false) }),
  z.strictObject({
    trigger: z.literal(true),
    summary: z.string().max(4000).optional(),
    payload: webAppData.optional(),
  }),
]);
export const workerResult = z
  .strictObject({
    summary: z.string().min(1).max(4000),
    payload: webAppData.optional(),
  })
  .refine(
    (result) => new TextEncoder().encode(JSON.stringify(result)).length <= 124_000,
    "Worker output exceeds its limit",
  );
export const gateStatus = z.strictObject({
  at: z.number(),
  dryRun: z.boolean(),
  outcome: z.enum(["skipped", "passed", "error"]),
  summary: z.string().max(4000).optional(),
});
export const workerStatus = z.strictObject({
  at: z.number(),
  outcome: z.enum(["delivered", "pending", "error", "interrupted"]),
});
export const triggerStatus = z.strictObject({
  id: name,
  label: label.optional(),
  type: z.enum(["cron", "probe_down", "probe_change"]),
  enabled: z.boolean(),
  target: triggerTarget.optional(),
  running: z.int().nonnegative(),
  cooldownUntil: z.number().optional(),
  lastGate: gateStatus.optional(),
  lastWorker: workerStatus.optional(),
});
export type TriggerStatus = z.infer<typeof triggerStatus>;
export const triggerSource = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("cron"), at: z.number() }),
  z.strictObject({
    type: z.enum(["probe_down", "probe_change"]),
    at: z.number(),
    probe: name,
    previous: z.enum(["unknown", "up", "down"]),
    status: z.enum(["up", "down"]),
    latencyMs: z.number().optional(),
  }),
]);
export type TriggerSource = z.infer<typeof triggerSource>;
export const envRefs = z.record(
  z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/),
  z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/),
);
export const pluginManifest = z.strictObject({
  id: name,
  version: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,79}$/),
  title: label.optional(),
  hide_agent_commands: z.boolean().optional().meta({ default: false }),
  commands: list(command).optional(),
  views: list(view).optional(),
  actions: list(actionSpec).optional(),
  config: jsonObject.optional(),
  env_refs: envRefs.optional(),
  mcp: list(mcp).optional(),
  probes: list(probe).optional(),
  triggers: list(pluginTrigger).optional(),
  roles: keyed(role).optional(),
});
export type PluginManifest = z.infer<typeof pluginManifest>;
export type PluginScript = z.infer<typeof script>;
export type PluginProbe = z.infer<typeof probe>;

const probeStatus = z.object({
  id: name,
  label: label.optional(),
  status: z.enum(["unknown", "up", "down"]),
  checkedAt: z.number().optional(),
  latencyMs: z.number().optional(),
});
export const pluginDetails = z.object({
  id: name,
  title: label.optional(),
  version: pluginManifest.shape.version,
  hideAgentCommands: z.boolean().optional(),
  commands: list(z.object({ id: name, description: label.optional(), silentToAgent: z.boolean() })),
  views: list(
    z.object({
      id: name,
      title: label,
      kind: z.enum(["ui", "web_app"]).optional(),
      mode: workspaceViewMode.optional(),
    }),
  ),
  probes: list(probeStatus),
  triggers: list(name).optional(),
  triggerStates: list(triggerStatus).optional(),
  roles: list(name).optional(),
  roleCallers: list(key).optional(),
});
export const pluginSummary = z.object({
  hash: sha256.optional(),
  previousHash: sha256.optional(),
  plugin: pluginDetails.optional(),
  error: z.string().optional(),
});
export type PluginSummary = z.infer<typeof pluginSummary>;

export const pluginCommandRequest = z.object({
  type: z.literal("plugin_command"),
  workspaceId: key,
  requestId: z.uuid(),
  content: text,
});
export const pluginCommandResult = z
  .object({
    text: text.optional(),
    ui: pluginUi.optional(),
    command: name,
    hash: sha256,
    silentToAgent: z.boolean(),
  })
  .refine((reply) => reply.text !== undefined || !!reply.ui, "Missing plugin command output");
export const widget = z.object({
  id: key,
  hash: sha256,
  revision: z.int().nonnegative(),
  ui: z.discriminatedUnion("kind", [pluginUi, webAppView]),
  preview: z.literal(true).optional(),
  lastActionId: z.uuid().optional(),
  lastEventId: z.uuid().optional(),
});
export type Widget = z.infer<typeof widget>;
const replacement = z.strictObject({ op: z.literal("replace"), nodeId: key, node: tree });
const logs = z.strictObject({
  op: z.literal("append_logs"),
  nodeId: key,
  lines: list(z.string().max(4000)),
});
export const widgetOperations = z
  .array(z.discriminatedUnion("op", [replacement, logs]))
  .min(1)
  .max(64);
export type WidgetOperations = z.infer<typeof widgetOperations>;
export const widgetAction = z.object({
  type: z.literal("widget_action"),
  workspaceId: key,
  widgetId: key,
  nodeId: key,
  actionId: z.uuid(),
  revision: z.int().nonnegative(),
  value: webAppData.optional(),
  confirmed: z.literal(true).optional(),
});
export const widgetPatch = z.object({
  type: z.literal("widget_patch"),
  workspaceId: key,
  actionId: z.uuid(),
  widget,
  messageId: key.optional(),
});
export const widgetActionError = z.object({
  type: z.literal("widget_action_error"),
  workspaceId: key,
  actionId: z.uuid(),
  message: label,
});
export const widgetActionReply = z.discriminatedUnion("type", [
  widgetActionError,
  z.object({
    type: z.literal("widget_action_reply"),
    workspaceId: key,
    actionId: z.uuid(),
    value: webAppData,
  }),
]);
export function patchWidget(ui: PluginUi, operations: WidgetOperations): PluginUi {
  const next = structuredClone(ui);
  for (const op of operations) {
    const matches: UiNode[] = [];
    walkUi(next.tree, (node) => {
      if (node.id === op.nodeId) matches.push(node);
    });
    const node = matches[0];
    if (!node || matches.length !== 1) throw Error("Unknown or ambiguous widget patch target");
    if (op.op === "replace") {
      if (op.node.id !== op.nodeId) throw Error("Widget patch must preserve the node ID");
      for (const key of Object.keys(node)) Reflect.deleteProperty(node, key);
      Object.assign(node, structuredClone(op.node));
    } else {
      if (node.type !== "log_stream") throw Error("Widget patch requires a log stream");
      node.lines = [...node.lines, ...op.lines].slice(-128);
    }
  }
  return pluginUi.parse(next);
}

const fileDiff = z.object({
  path: z.string().max(420),
  before: sha256.optional(),
  after: sha256.optional(),
  diff: z.string().max(32_000).optional(),
});
export const pluginApproval = z.object({
  kind: z.literal("plugin_approval"),
  id: z.uuid(),
  base: sha256.optional(),
  hash: sha256,
  reasons: list(label),
  files: z.array(fileDiff).max(512),
  state: z.enum(["pending", "approved", "rejected", "superseded"]),
  createdAt: z.number(),
  decidedAt: z.number().optional(),
});
export type PluginApproval = z.infer<typeof pluginApproval>;
export const pluginState = z.object({
  type: z.literal("plugin_state"),
  workspaceId: key,
  summary: pluginSummary,
  approvals: z.array(pluginApproval),
  view: widget.optional(),
});
export const approvalDecision = z.object({
  type: z.literal("plugin_decide"),
  workspaceId: key,
  id: z.uuid(),
  hash: sha256,
  decision: z.enum(["approve", "reject"]),
});
const webAppRequest = z.object({
  type: z.literal("plugin_web_app"),
  workspaceId: key,
  widgetId: key,
  hash: sha256,
});
export const webAppResponse = webAppRequest.extend({ bundle: webAppBundle });
export type WebAppResponse = z.infer<typeof webAppResponse>;
export const pluginFetchRequest = z.object({
  type: z.literal("plugin_fetch"),
  workspaceId: key,
  widgetId: key,
  hash: sha256,
  requestId: z.uuid(),
  url: z.string().min(1).max(4096),
  method: webAppFetchMethod.optional(),
  headers: webAppFetchHeaders.optional(),
  body: z.string().max(64_000).optional(),
});
export type PluginFetchRequest = z.infer<typeof pluginFetchRequest>;
export const pluginFetchResult = z.strictObject({
  ok: z.boolean(),
  status: z.int().min(100).max(599),
  statusText: z.string().max(256),
  url: z.string().max(4096),
  headers: z.record(z.string().max(128), z.string().max(4096)),
  body: z.string(),
  encoding: z.enum(["utf8", "base64"]),
  contentType: z.string().max(256).optional(),
});
export type PluginFetchResult = z.infer<typeof pluginFetchResult>;
export const pluginFetchReply = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("plugin_fetch_reply"),
    workspaceId: key,
    requestId: z.uuid(),
    response: pluginFetchResult,
  }),
  z.object({
    type: z.literal("plugin_fetch_error"),
    workspaceId: key,
    requestId: z.uuid(),
    message: label,
  }),
]);
export type PluginFetchReply = z.infer<typeof pluginFetchReply>;
const rpc = { type: z.literal("rpc"), id: z.int().positive() };
export const webAppRpc = z.discriminatedUnion("method", [
  z.strictObject({
    ...rpc,
    method: z.literal("call"),
    args: z.tuple([name, webAppData.optional()]),
  }),
  z.strictObject({
    ...rpc,
    method: z.literal("fetch"),
    args: z.tuple([z.string().min(1).max(4096), webAppFetchInit.nullish()]),
  }),
  z.strictObject({
    ...rpc,
    method: z.literal("sendChat"),
    args: z.tuple([
      z.string().trim().min(1).max(8000),
      z.strictObject({ send: z.boolean().optional() }).nullish(),
    ]),
  }),
]);
const triggerControl = z.object({
  type: z.literal("plugin_trigger"),
  workspaceId: key,
  hash: sha256,
  triggerId: name,
  operation: z.enum(["enable", "disable", "test"]),
});
export const pluginClientRequest = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("plugin_state"),
    workspaceId: key,
    probe: z.literal(true).optional(),
  }),
  pluginCommandRequest,
  widgetAction,
  approvalDecision,
  webAppRequest,
  pluginFetchRequest,
  triggerControl,
]);
export type PluginClientRequest = z.infer<typeof pluginClientRequest>;
export const pluginClientTypes = new Set([
  "plugin_state",
  "plugin_command",
  "plugin_decide",
  "widget_action",
  "plugin_web_app",
  "plugin_fetch",
  "plugin_trigger",
]);
export function pluginNeedsConfirmation(request: PluginClientRequest) {
  return (
    request.type === "plugin_decide" ||
    request.type === "plugin_trigger" ||
    (request.type === "widget_action" && request.confirmed === true)
  );
}
export const portablePluginRequest = z.object({
  body: pluginClientRequest,
  canConfirm: z.literal(true).optional(),
});
export const pluginClientReply = z.union([
  pluginState,
  webAppResponse,
  widgetActionReply,
  pluginFetchReply,
]);
export type PluginClientReply = z.infer<typeof pluginClientReply>;
export const pluginChanged = z.union([
  z.strictObject({ type: z.literal("plugin_changed"), workspaceId: key }),
  z.strictObject({ type: z.literal("plugin_changed"), projectId: key }),
]);

export const pluginScope = z.strictObject({ projectId: key, root: z.string().min(1).max(4096) });
export type PluginScope = z.infer<typeof pluginScope>;
const empty = {};
export const pluginTools = {
  plugin_schema: {
    description: "Read the plugin manifest, view schemas and web app bridge contract.",
    shape: empty,
  },
  plugin_inspect: {
    description:
      "Inspect approved plugins, probes, triggers and available environment reference names.",
    shape: empty,
  },
  plugin_stage_write: {
    description:
      "Atomically stage text files under the project's .agent-team directory. Use null to delete.",
    shape: { files: list(z.strictObject({ path: asset, content: text.nullable() })).min(1) },
  },
  plugin_validate: {
    description: "Statically validate the staged plugin snapshot and determine its approval risk.",
    shape: empty,
  },
  plugin_preview: {
    description: "Preview a static slash command or native view. Set post to show a PREVIEW card.",
    shape: {
      command: text.optional(),
      view: workspaceView.optional(),
      post: z.literal(true).optional(),
    },
  },
  plugin_apply: {
    description:
      "Activate a validated plugin snapshot or submit a SHA-256 approval card to the user.",
    shape: { hash: sha256.optional() },
  },
  plugin_rollback: {
    description: "Restore the previous approved plugin snapshot.",
    shape: empty,
  },
  plugin_bind_workspace: {
    description:
      "Bind an approved view to workspaceId, or clear it with view: null. To create a workspace with no agents, provide title and a standalone view instead of workspaceId.",
    shape: {
      workspaceId: key.optional(),
      title: label.trim().min(1).optional(),
      view: workspaceView.partial({ mode: true }).nullable(),
    },
  },
} as const;
export type PluginTool = keyof typeof pluginTools;
export function isPluginTool(value: string): value is PluginTool {
  return Object.hasOwn(pluginTools, value);
}
export const pluginRuntime = z.object({
  summary: pluginSummary,
  approval: pluginApproval.optional(),
});
export const pluginCommandText = /^\/([a-z][a-z0-9_-]*)(?:\s+([\s\S]*))?$/;
export function pluginCompletions(summary: PluginSummary) {
  return (summary.plugin?.commands ?? []).map(({ id, description }) => ({
    name: id,
    description: description ?? "",
    argumentHint: "",
  }));
}
export const pluginNodeRequest = z.discriminatedUnion("op", [
  z.object({ op: z.literal("inspect"), probe: z.literal(true).optional() }),
  z.object({
    op: z.literal("control"),
    name: z.enum(Object.keys(pluginTools) as PluginTool[]),
    args: z.record(z.string(), z.unknown()),
  }),
  z.object({ op: z.literal("command"), content: text, requestId: z.uuid(), workspaceId: key }),
  z.object({ op: z.literal("render"), view: workspaceView, workspaceId: key }),
  z.object({ op: z.literal("action"), request: widgetAction, widget }),
  z.object({ op: z.literal("web_app"), viewId: name, hash: sha256 }),
  z.object({
    op: z.literal("web_app_fetch"),
    viewId: name,
    hash: sha256,
    url: z.string().min(1).max(4096),
    method: webAppFetchMethod.optional(),
    headers: webAppFetchHeaders.optional(),
    body: z.string().max(64_000).optional(),
  }),
  z.object({ op: z.literal("trigger"), request: triggerControl }),
  z.object({ op: z.literal("inquire"), caller: key, inquiry: roleInquiry }),
  z.object({ op: z.literal("decide"), request: approvalDecision }),
]);
export type PluginNodeRequest = z.infer<typeof pluginNodeRequest>;
export const pluginNodeEnvelope = z.object({ scope: pluginScope, request: pluginNodeRequest });
const eventBase = { hash: sha256, triggerId: name, eventId: z.uuid(), target: triggerTarget };
export const pluginDelivery = z.strictObject({
  ...eventBase,
  op: z.literal("deliver"),
  result: workerResult,
});
export const pluginEvent = z.discriminatedUnion("op", [
  z.strictObject({ ...eventBase, op: z.literal("permit") }),
  pluginDelivery,
]);
export type PluginEvent = z.infer<typeof pluginEvent>;
export const pluginEventEnvelope = z.strictObject({ scope: pluginScope, event: pluginEvent });
export const pluginActionResult = z.object({ operations: widgetOperations });
export const webAppActionResult = z.strictObject({ data: webAppData });
export const pluginViewResult = z.object({ widget });
export const pluginControlResult = z.object({
  runtime: pluginRuntime.optional(),
  preview: z.object({ hash: sha256, output }).optional(),
  result: z.unknown().optional(),
});
export type PluginControlResult = z.infer<typeof pluginControlResult>;
