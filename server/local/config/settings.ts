import { configurationFile } from "yoke-wire/runtime-storage";
import { createHmac, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import TOML from "@iarna/toml";
import { parseTOML, type AST } from "toml-eslint-parser";
import { z } from "zod";
import { nodeProxy } from "yoke-wire/config";
import { shareId } from "yoke-wire/protocol/shares";
import {
  harnessRequest,
  isHarnessRequest,
  type HarnessConfig,
  type HarnessSettings,
  type HarnessStatus,
} from "yoke-wire/protocol/harness";
import { writePrivateFile } from "../platform/private-files";
import { parseConfig } from "./config";
import { MODEL_OPTIONS, effortLevelsForModel, type ModelOption } from "yoke-wire/presets";
export const LOGIN_BODY_LIMIT = 8192;

const versionKey = randomBytes(32);
const version = (raw: string) => createHmac("sha256", versionKey).update(raw).digest("hex");
const secret = z.string().trim().min(1);
const nonEmptyNoNul = secret.refine((s) => !s.includes("\0"));
const envVarName = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const url = z.url({ protocol: /^https?$/ });
const proxyUrl = z.string().transform((v, ctx) => {
  try {
    const normalized = nodeProxy(v);
    if (!normalized) {
      ctx.addIssue({ code: "custom", message: "Invalid proxy URL" });
      return z.NEVER;
    }
    return normalized;
  } catch {
    ctx.addIssue({ code: "custom", message: "Invalid proxy URL" });
    return z.NEVER;
  }
});
const harnessProxyValue = z.union([z.literal(false), proxyUrl]).nullable();
const schemas = {
  workspace: z.strictObject({ archive_after_days: z.int().nonnegative() }),
  projects: z.strictObject({ model: secret.nullable(), effort: secret.nullable() }),
  server: z.strictObject({
    remote_uploads_url: url.nullable(),
    port: z.int().min(1).max(65535).nullable(),
    host: nonEmptyNoNul.nullable(),
    web_dir: nonEmptyNoNul.nullable(),
    debug: z.boolean(),
  }),
  rtc: z.strictObject({
    stun: nonEmptyNoNul.nullable(),
    turn_urls: nonEmptyNoNul.nullable(),
    turn_secret: nonEmptyNoNul.nullable(),
    turn_key_id: nonEmptyNoNul.nullable(),
    turn_key_api_token: nonEmptyNoNul.nullable(),
  }),
  auth: z.strictObject({
    username: secret.max(256).regex(/^[A-Za-z0-9._@+-]+$/),
    password: z.string().min(1),
    max_age_days: z.int().positive().max(36500),
  }),
  node: z.strictObject({
    portable: z.boolean(),
    idle_reap_sec: z.int().min(0).max(2_147_483),
    proxy: proxyUrl.nullable(),
    codex_home: nonEmptyNoNul.nullable(),
    pdfimages: nonEmptyNoNul.nullable(),
    plugin_env_allowlist: z.string().nullable(),
    debug: z.boolean(),
  }),
  shares: z.strictObject({
    label: secret.max(128).nullable(),
    path: z
      .string()
      .min(1)
      .refine((p) => path.isAbsolute(p) && !p.includes("\0")),
  }),
  harness_proxy: z.strictObject({
    default: harnessProxyValue,
    claude: harnessProxyValue,
    codex: harnessProxyValue,
    cursor: harnessProxyValue,
    agy: harnessProxyValue,
    qoder: harnessProxyValue,
    no_proxy: z.string().nullable(),
  }),
  live_browser: z.strictObject({
    idle_seconds: z.int().min(15).max(86400),
    enabled: z.boolean(),
  }),
  cursor: z.strictObject({ api_key: secret.nullable() }),
  accounts: z.strictObject({ oauth_token: secret }),
  providers: z.strictObject({ base_url: url, api_key: secret }),
  browser: z.strictObject({
    ws_endpoint: z.url({ protocol: /^wss?$/ }).nullable(),
    token: secret.nullable(),
    socket: secret.nullable(),
    user_data_dir: secret.nullable(),
    idle_timeout: z
      .string()
      .regex(/^\d+(ms|s|m|h)$/)
      .nullable(),
    background_new_pages: z.boolean(),
    redact_network_headers: z.boolean(),
  }),
};
const CENTER_SECTIONS = new Set(["workspace", "server", "rtc", "auth"]);
const NAMED_SECTIONS = new Set(["accounts", "providers", "shares"]);
const REMOVABLE_SECTIONS = new Set([
  "accounts",
  "providers",
  "shares",
  "browser",
  "harness_proxy",
  "live_browser",
  "rtc",
]);
const ALWAYS_MASKED = new Set([
  "password",
  "oauth_token",
  "api_key",
  "token",
  "ws_endpoint",
  "turn_secret",
  "turn_key_api_token",
]);
const patchSchema = z.strictObject({
  version: z.string(),
  changes: z
    .array(
      z.strictObject({
        section: z.string(),
        name: z.string().optional(),
        values: z.record(z.string(), z.unknown()).nullable(),
      }),
    )
    .min(1)
    .max(128),
});
type Values = Record<string, string | number | boolean | null>;
type TomlValues = Record<string, string | number | boolean | string[] | null>;
export class SettingsError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

function isMasked(section: string, key: string, value: string): boolean {
  if (ALWAYS_MASKED.has(key)) return true;
  if (
    (key.endsWith("url") ||
      key === "turn_urls" ||
      key === "proxy" ||
      (section === "harness_proxy" && key !== "no_proxy")) &&
    /[?#@]/.test(value)
  )
    return true;
  return false;
}

function parseCsvArray(
  input: string | null,
  validateItem: (item: string) => boolean,
  errorMessage: string,
): string[] | null {
  if (input === null) return null;
  const items: string[] = [];
  for (const raw of input.split(",")) {
    const item = raw.trim();
    if (!item) continue;
    if (!validateItem(item)) throw new SettingsError(errorMessage);
    if (!items.includes(item)) items.push(item);
  }
  return items.length ? items : null;
}

function tableKeys(section: string, name?: string): string[] {
  if (section === "shares" && name !== undefined) return ["node", "shares", name];
  return name === undefined ? [section] : [section, name];
}

function snapshot(raw: string) {
  const config = parseConfig(raw);
  const rawParsed = TOML.parse(raw) as Record<string, unknown>;
  const groups: { section: string; name?: string; values: Values }[] = [];
  function add(section: keyof typeof schemas, source: object, name?: string) {
    const values: Values = {};
    for (const key of Object.keys(schemas[section].shape)) {
      const v: unknown = Object.getOwnPropertyDescriptor(source, key)?.value;
      if (Array.isArray(v)) {
        values[key] = v.map(String).join(", ");
        continue;
      }
      if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") continue;
      if (typeof v === "string" && isMasked(section, key, v)) {
        values[key] = true;
      } else if (section === "harness_proxy" && typeof v === "string") {
        values[key] = nodeProxy(v) ?? v;
      } else {
        values[key] = v;
      }
    }
    groups.push({ section, ...(name !== undefined ? { name } : {}), values });
  }
  add("workspace", config.workspace);
  add("projects", config.projects);
  add("server", config.server);
  if (config.rtc) add("rtc", config.rtc);
  add("node", config.node);
  for (const [id, share] of Object.entries(config.node.shares ?? {})) add("shares", share, id);
  if (config.harnessProxy && rawParsed.harness_proxy && typeof rawParsed.harness_proxy === "object")
    add("harness_proxy", rawParsed.harness_proxy);
  if (config.liveBrowser) add("live_browser", config.liveBrowser);
  add("cursor", config.cursor ?? {});
  if (config.auth) add("auth", config.auth);
  if (config.browser) add("browser", config.browser);
  for (const [name, account] of Object.entries(config.accounts)) add("accounts", account, name);
  for (const [name, provider] of Object.entries(config.providers)) add("providers", provider, name);
  return { version: version(raw), groups };
}

type Edit = [number, number, string];
function applyEdits(raw: string, edits: Edit[]) {
  for (const [start, end, text] of edits.sort((a, b) => b[0] - a[0]))
    raw = raw.slice(0, start) + text + raw.slice(end);
  return raw;
}

function edit(
  raw: string,
  section: string,
  name: string | undefined,
  values: TomlValues | null,
  body = parseTOML(raw).body[0].body,
) {
  const keys = tableKeys(section, name);
  const table = body.find(
    (t) =>
      t.type === "TOMLTable" &&
      t.kind === "standard" &&
      t.resolvedKey.length === keys.length &&
      t.resolvedKey.every((segment, index) => segment === keys[index]),
  );
  const newline = raw.includes("\r\n") ? "\r\n" : "\n";
  const header = keys
    .map((k, i) => (i === 0 || (section === "shares" && i === 1) ? k : JSON.stringify(k)))
    .join(".");
  if (!table || table.type !== "TOMLTable") {
    if (!values) throw new SettingsError("Cannot remove this table. Edit config.toml directly.");
    const entries = Object.entries(values).filter(([, v]) => v !== null);
    if (!entries.length && section !== "browser") return raw;
    return (
      raw +
      newline +
      "[" +
      header +
      "]" +
      newline +
      entries.map(([k, v]) => k + " = " + JSON.stringify(v) + newline).join("")
    );
  }
  const edits: Edit[] = [];
  if (!values) {
    if (
      table.body.some(
        (entry) =>
          entry.key.keys.length !== 1 ||
          !Object.hasOwn(schemas[section as keyof typeof schemas].shape, keyOf(entry.key.keys[0])),
      )
    )
      throw new SettingsError("Table contains custom fields. Edit config.toml directly.");
    const close = raw.indexOf("]", table.key.range[1]);
    edits.push([table.range[0], close + 1, ""]);
    for (const entry of table.body) edits.push([...entry.range, ""]);
  } else {
    let extra = "";
    for (const [k, v] of Object.entries(values)) {
      const item = table.body.find((e) => e.key.keys.length === 1 && keyOf(e.key.keys[0]) === k);
      if (item)
        edits.push(v === null ? [...item.range, ""] : [...item.value.range, JSON.stringify(v)]);
      else if (v !== null) extra += k + " = " + JSON.stringify(v) + newline;
    }
    if (extra) {
      const end = raw.indexOf("\n", table.range[1]);
      edits.push(end < 0 ? [raw.length, raw.length, newline + extra] : [end + 1, end + 1, extra]);
    }
  }
  return applyEdits(raw, edits);
}
function keyOf(key: { name: string } | { value: string }) {
  return "name" in key ? key.name : key.value;
}

function save(
  file: string,
  raw: string,
  body: unknown,
  models: readonly ModelOption[] = MODEL_OPTIONS,
) {
  const patch = patchSchema.parse(body);
  const conflict = new SettingsError("Settings changed on disk. Reload before saving.", 409);
  if (patch.version !== version(raw)) throw conflict;
  let next = raw;
  const before = snapshot(raw);
  const seen = new Set<string>();
  const normalizedChanges: { section: string; name?: string; values: TomlValues | null }[] = [];
  for (const { section, name, values } of patch.changes) {
    const named = NAMED_SECTIONS.has(section);
    const id = JSON.stringify([section, name]);
    if (!Object.hasOwn(schemas, section) || named !== (name !== undefined) || seen.has(id))
      throw new SettingsError("Invalid settings group.");
    seen.add(id);
    const existing = before.groups.find((g) => g.section === section && g.name === name);
    if (name !== undefined) {
      const validName =
        section === "shares" ? shareId.safeParse(name).success : existing || /^[\w-]+$/.test(name);
      if (!validName || Object.hasOwn(Object.prototype, name))
        throw new SettingsError(
          section === "shares" ? "Invalid share name." : "Invalid account or provider name.",
        );
    }
    if (!values) {
      if (!existing || !REMOVABLE_SECTIONS.has(section))
        throw new SettingsError("Cannot remove this group.");
      next = edit(next, section, name, null);
      normalizedChanges.push({ section, name, values: null });
      continue;
    }
    const schema = schemas[section as keyof typeof schemas];
    const result = schema.partial().safeParse(values);
    if (!result.success)
      throw new SettingsError(
        "Invalid " + section + " field: " + String(result.error.issues[0].path[0] ?? "unknown"),
      );
    const updates: TomlValues = { ...result.data };
    if (section === "node" && "plugin_env_allowlist" in updates) {
      updates.plugin_env_allowlist = parseCsvArray(
        updates.plugin_env_allowlist as string | null,
        (item) => envVarName.test(item),
        "Invalid node field: plugin_env_allowlist",
      );
    }
    if (section === "harness_proxy" && "no_proxy" in updates) {
      updates.no_proxy = parseCsvArray(
        updates.no_proxy as string | null,
        (item) => !/[\0\r\n]/.test(item),
        "Invalid harness_proxy field: no_proxy",
      );
    }
    if (!existing) {
      if (section === "auth") updates.session_secret = randomBytes(32).toString("hex");
      if (
        (section === "accounts" && !updates.oauth_token) ||
        (section === "providers" && (!updates.api_key || !updates.base_url))
      )
        throw new SettingsError("Complete the new credentials.");
      if (section === "shares" && !updates.path) throw new SettingsError("Share path is required.");
    }
    if (section === "providers" && updates.base_url && !updates.api_key)
      throw new SettingsError("Enter the API key again for the new provider URL.");
    if (
      section === "browser" &&
      "ws_endpoint" in updates &&
      existing?.values.token &&
      !("token" in updates)
    )
      throw new SettingsError("Replace or clear the token when changing the endpoint.");
    next = edit(next, section, name, updates);
    normalizedChanges.push({ section, name, values: updates });
  }
  let config;
  try {
    config = parseConfig(next);
  } catch {
    throw new SettingsError(
      "Invalid configuration. Check login fields, proxy URLs, shares, and browser connection options.",
    );
  }
  if (seen.has(JSON.stringify(["projects", undefined]))) {
    const { model, effort } = config.projects;
    if (
      (model && !models.some((m) => m.id === model)) ||
      (effort && (!model || !effortLevelsForModel(model, models).includes(effort)))
    )
      throw new SettingsError("Invalid project model or effort.");
  }
  const response = snapshot(next);
  for (const { section, name, values } of normalizedChanges) {
    if (!values) continue;
    if (section === "auth" && config.auth) {
      const { username, password } = config.auth;
      const form = new URLSearchParams({ username, password }).toString();
      if (Buffer.byteLength(form) > LOGIN_BODY_LIMIT)
        throw new SettingsError("Credentials exceed the login form size limit.");
    }
    const group = response.groups.find((g) => g.section === section && g.name === name);
    if (
      group &&
      Object.entries(values).some(([k, v]) => v === null && Object.hasOwn(group.values, k))
    )
      throw new SettingsError("Cannot clear this field. Edit config.toml directly.");
  }
  if (!fs.lstatSync(file).isFile())
    throw new SettingsError("Edit linked configuration files directly.");
  writePrivateFile(file, next, () => {
    if (fs.readFileSync(file, "utf8") !== raw) throw conflict;
  });
  return response;
}

// Storage changes are local-only. Keep unrelated fields, comments and credentials intact.
export function patchStorage(raw: string, changes: { data_dir?: string; install_dir?: string }) {
  const body = parseTOML(raw).body[0].body;
  const entries = body.filter(
    (e): e is AST.TOMLKeyValue => e.type === "TOMLKeyValue" && keyOf(e.key.keys[0]) === "storage",
  );
  if (!entries.length) return edit(raw, "storage", undefined, changes, body);

  // Inline tables and dotted keys already define storage. A second [storage] is invalid.
  const first = entries[0];
  const inline = first.value.type === "TOMLInlineTable" ? first.value : undefined;
  const fields = inline?.body ?? entries;
  const edits: Edit[] = [];
  const extra: string[] = [];
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) continue;
    const field = fields.find((e) => keyOf(e.key.keys.at(-1)!) === key);
    if (field) edits.push([...field.value.range, JSON.stringify(value)]);
    else extra.push(`${inline ? "" : "storage."}${key} = ${JSON.stringify(value)}`);
  }
  if (extra.length) {
    if (inline) {
      const at = fields.at(-1)?.range[1] ?? inline.range[0] + 1;
      edits.push([at, at, (fields.length ? ", " : "") + extra.join(", ")]);
    } else {
      const at = first.range[0];
      const newline = raw.includes("\r\n") ? "\r\n" : "\n";
      edits.push([at, at, extra.join(newline) + newline]);
    }
  }
  return applyEdits(raw, edits);
}

export type Scope = "center" | "device" | "all";
export interface HarnessSettingsAccess {
  editable: boolean;
  statuses(config?: Record<string, HarnessConfig>): Promise<HarnessStatus[]>;
  install(id: string): boolean;
}

function rewriteHarness(raw: string, id: string, config: HarnessConfig | undefined): string {
  const edits: Edit[] = [];
  const body = parseTOML(raw).body[0].body;
  for (const item of body) {
    if (item.type === "TOMLKeyValue") {
      const names = item.key.keys.map(keyOf);
      if (names[0] !== "harnesses") continue;
      if (names[1] === id) edits.push([...item.range, ""]);
      if (names.length === 1 && item.value.type === "TOMLInlineTable") {
        // Inline values cannot also be defined in standard tables.
        const parsed = TOML.parse(raw).harnesses as Record<string, HarnessConfig>;
        const next = Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== id));
        if (config) next[id] = config;
        const plain = Object.fromEntries(
          Object.entries(next).map(([name, entry]) => [
            name,
            Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined)),
          ]),
        );
        return applyEdits(raw, [[...item.value.range, TOML.stringify.value(plain)]]);
      }
      continue;
    }
    const [section, name] = item.resolvedKey;
    if (section !== "harnesses") continue;
    if (name === id) {
      const end = raw.indexOf("]", item.key.range[1]) + (item.kind === "array" ? 2 : 1);
      edits.push([item.range[0], end, ""]);
      for (const entry of item.body) edits.push([...entry.range, ""]);
    } else if (name === undefined) {
      for (const entry of item.body) {
        if (keyOf(entry.key.keys[0]) === id) edits.push([...entry.range, ""]);
      }
    }
  }
  const remaining = applyEdits(raw, edits);
  if (!config) return remaining;
  const newline = raw.includes("\r\n") ? "\r\n" : "\n";
  const block = TOML.stringify({ harnesses: { [id]: config } });
  return remaining + newline + block.split("\n").join(newline);
}

async function harnessSnapshot(
  raw: string,
  access: HarnessSettingsAccess,
): Promise<HarnessSettings> {
  const harnesses = parseConfig(raw).harnesses ?? {};
  return {
    editable: access.editable,
    entries: (await access.statuses(harnesses)).map((status) => {
      const { env, proxy, ...config } = harnesses[status.id] ?? {};
      return {
        status,
        config: {
          ...config,
          proxy: typeof proxy === "string" && isMasked("harnesses", "proxy", proxy) ? true : proxy,
        },
        envKeys: Object.keys(env ?? {}),
      };
    }),
  };
}

function saveHarness(
  file: string,
  raw: string,
  input: unknown,
  access: HarnessSettingsAccess,
): string {
  if (!access.editable)
    throw new SettingsError("Harness configuration is read-only on this node.", 403);
  const { harness: patch } = harnessRequest.parse(input);
  const conflict = new SettingsError("Settings changed on disk. Reload before saving.", 409);
  if (version(raw) !== patch.version) throw conflict;
  const previous = parseConfig(raw).harnesses?.[patch.id];
  if (patch.action === "install") {
    if (!access.install(patch.id)) throw new SettingsError("Managed installation is unavailable.");
    return raw;
  }
  let config: HarnessConfig | undefined;
  if (patch.action === "save") {
    const env = { ...previous?.env };
    for (const [key, value] of Object.entries(patch.env ?? {})) {
      if (value === null) delete env[key];
      else env[key] = value;
    }
    config = {
      ...patch.config,
      proxy: patch.clearProxy ? undefined : (patch.config.proxy ?? previous?.proxy),
      env: Object.keys(env).length ? env : undefined,
    };
  } else if (!previous) throw new SettingsError("Harness configuration does not exist.");
  const next = rewriteHarness(raw, patch.id, config);
  parseConfig(next);
  if (!fs.lstatSync(file).isFile())
    throw new SettingsError("Edit linked configuration files directly.");
  writePrivateFile(file, next, () => {
    if (fs.readFileSync(file, "utf8") !== raw) throw conflict;
  });
  return next;
}

export async function scopedSettings(
  base: string,
  scope: Scope,
  body?: unknown,
  models?: readonly ModelOption[],
  harnesses?: HarnessSettingsAccess,
) {
  const file = configurationFile(base, path.join);
  const raw = fs.readFileSync(file, "utf8");
  const allowed = (section: string) =>
    scope === "all" || CENTER_SECTIONS.has(section) === (scope === "center");
  const access = scope === "center" ? undefined : harnesses;
  if (isHarnessRequest(body)) {
    if (!access) throw new SettingsError("Harness configuration is unavailable.", 403);
    const next = saveHarness(file, raw, body, access);
    const data = snapshot(next);
    return {
      ...data,
      groups: data.groups.filter((g) => allowed(g.section)),
      harnesses: await harnessSnapshot(next, access),
    };
  }
  if (body !== undefined && patchSchema.parse(body).changes.some((c) => !allowed(c.section)))
    throw new SettingsError("Wrong configuration scope", 403);
  const data = body === undefined ? snapshot(raw) : save(file, raw, body, models);
  return {
    ...data,
    groups: data.groups.filter((g) => allowed(g.section)),
    ...(access && {
      harnesses: await harnessSnapshot(
        body === undefined ? raw : fs.readFileSync(file, "utf8"),
        access,
      ),
    }),
  };
}
