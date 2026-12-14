import { createHmac, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import * as path from "node:path";

import { parseTOML } from "toml-eslint-parser";
import { z } from "zod";
import { writePrivateFile } from "../private-files";
import { parseConfig } from "../config/config";
import { MODEL_OPTIONS, effortLevelsForModel } from "../config/presets";
import { LOGIN_BODY_LIMIT, type Auth } from "./auth";

const versionKey = randomBytes(32);
const version = (raw: string) => createHmac("sha256", versionKey).update(raw).digest("hex");
const secret = z.string().trim().min(1);
const url = z.url({ protocol: /^https?$/ });
const schemas = {
  workspace: z.strictObject({ archive_after_days: z.int().nonnegative() }),
  projects: z.strictObject({ model: secret.nullable(), effort: secret.nullable() }),
  server: z.strictObject({ remote_uploads_url: url.nullable() }),
  auth: z.strictObject({
    username: secret.max(256).regex(/^[A-Za-z0-9._@+-]+$/),
    password: z.string().min(1),
    max_age_days: z.int().positive().max(36500),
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
class SettingsError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}
function snapshot(raw: string) {
  const config = parseConfig(raw);
  const groups: { section: string; name?: string; values: Values }[] = [];
  function add(section: keyof typeof schemas, source: object, name?: string) {
    const values: Values = {};
    for (const key of Object.keys(schemas[section].shape)) {
      const v: unknown = Object.getOwnPropertyDescriptor(source, key)?.value;
      if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") continue;
      const hidden =
        ["password", "oauth_token", "api_key", "token", "ws_endpoint"].includes(key) ||
        (key.endsWith("url") && typeof v === "string" && /[?#@]/.test(v));
      values[key] = hidden ? true : v;
    }
    groups.push({ section, name, values });
  }
  add("workspace", config.workspace);
  add("projects", config.projects);
  add("server", config.server);
  add("cursor", config.cursor ?? {});
  if (config.auth) add("auth", config.auth);
  if (config.browser) add("browser", config.browser);
  for (const [name, account] of Object.entries(config.accounts)) add("accounts", account, name);
  for (const [name, provider] of Object.entries(config.providers)) add("providers", provider, name);
  return { version: version(raw), groups };
}

function edit(raw: string, section: string, name: string | undefined, values: Values | null) {
  const keys = name === undefined ? [section] : [section, name];
  const table = parseTOML(raw).body[0].body.find(
    (t) =>
      t.type === "TOMLTable" &&
      t.kind === "standard" &&
      JSON.stringify(t.resolvedKey) === JSON.stringify(keys),
  );
  const newline = raw.includes("\r\n") ? "\r\n" : "\n";
  const header = name === undefined ? section : section + "." + JSON.stringify(name);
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
  const edits: [number, number, string][] = [];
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
  for (const [start, end, text] of edits.sort((a, b) => b[0] - a[0]))
    raw = raw.slice(0, start) + text + raw.slice(end);
  return raw;
}
function keyOf(key: { name: string } | { value: string }) {
  return "name" in key ? key.name : key.value;
}

function save(file: string, raw: string, body: unknown) {
  const patch = patchSchema.parse(body);
  const conflict = new SettingsError("Settings changed on disk. Reload before saving.", 409);
  if (patch.version !== version(raw)) throw conflict;
  let next = raw;
  const before = snapshot(raw);
  const seen = new Set<string>();
  for (const { section, name, values } of patch.changes) {
    const named = section === "accounts" || section === "providers";
    const id = JSON.stringify([section, name]);
    if (!Object.hasOwn(schemas, section) || named !== (name !== undefined) || seen.has(id))
      throw new SettingsError("Invalid settings group.");
    seen.add(id);
    const existing = before.groups.find((g) => g.section === section && g.name === name);
    if (
      name !== undefined &&
      ((!existing && !/^[\w-]+$/.test(name)) || Object.hasOwn(Object.prototype, name))
    )
      throw new SettingsError("Invalid account or provider name.");
    if (!values) {
      if (!existing || (!named && section !== "browser"))
        throw new SettingsError("Cannot remove this group.");
      next = edit(next, section, name, null);
      continue;
    }
    const schema = schemas[section as keyof typeof schemas];
    const result = schema.partial().safeParse(values);
    if (!result.success)
      throw new SettingsError(
        "Invalid " + section + " field: " + String(result.error.issues[0].path[0] ?? "unknown"),
      );
    const updates: Values = result.data;
    if (!existing) {
      if (section === "auth") updates.session_secret = randomBytes(32).toString("hex");
      if (
        (section === "accounts" && !updates.oauth_token) ||
        (section === "providers" && (!updates.api_key || !updates.base_url))
      )
        throw new SettingsError("Complete the new credentials.");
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
  }
  let config;
  try {
    config = parseConfig(next);
  } catch {
    throw new SettingsError(
      "Invalid configuration. Check login fields and browser connection options.",
    );
  }
  if (seen.has(JSON.stringify(["projects", undefined]))) {
    const { model, effort } = config.projects;
    if (
      (model && !MODEL_OPTIONS.some((m) => m.id === model)) ||
      (effort && (!model || !effortLevelsForModel(model).includes(effort)))
    )
      throw new SettingsError("Invalid project model or effort.");
  }
  const response = snapshot(next);
  for (const { section, name, values } of patch.changes) {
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

export type Scope = "center" | "device" | "all";
export function scopedSettings(base: string, scope: Scope, body?: unknown) {
  const file = path.join(base, "config.toml");
  const raw = fs.readFileSync(file, "utf8");
  const allowed = (section: string) =>
    scope === "all" || ["workspace", "server", "auth"].includes(section) === (scope === "center");
  if (body !== undefined && patchSchema.parse(body).changes.some((c) => !allowed(c.section)))
    throw new SettingsError("Wrong configuration scope", 403);
  const data = body === undefined ? snapshot(raw) : save(file, raw, body);
  return { ...data, groups: data.groups.filter((g) => allowed(g.section)) };
}
export async function handleSettings(
  req: IncomingMessage,
  res: ServerResponse,
  base: string,
  auth: Auth,
  route?: (body?: unknown) => Promise<unknown>,
) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json");
  try {
    const origin = req.headers.origin;
    if (
      req.headers["x-agent-team"] !== "settings" ||
      (origin && !["https://", "http://"].some((s) => origin === s + req.headers.host)) ||
      (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")
    )
      throw new SettingsError("Same-origin requests only.", 403);
    const run = route ?? ((body?: unknown) => Promise.resolve(scopedSettings(base, "all", body)));
    if (req.method === "GET") {
      res.end(JSON.stringify(await run()));
      return;
    }
    if (req.method !== "PATCH") throw new SettingsError("Method not allowed.", 405);
    if (!origin || req.headers["content-type"] !== "application/json")
      throw new SettingsError("Expected same-origin JSON.", 403);
    let data = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      data += String(chunk);
      if (data.length > 65536) throw new SettingsError("Settings update too large.", 413);
    }
    if (!auth.isAuthenticated(req)) throw new SettingsError("Sign in again.", 401);
    const body: unknown = JSON.parse(data);
    res.end(JSON.stringify(await run(body)));
  } catch (e) {
    res.statusCode =
      e instanceof SettingsError
        ? e.status
        : e instanceof SyntaxError || e instanceof z.ZodError
          ? 400
          : 500;
    res.end(
      JSON.stringify({
        error:
          e instanceof SettingsError ? e.message : "Could not process settings. Check config.toml.",
      }),
    );
  }
}
