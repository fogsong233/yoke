import { storageLayout } from "../platform/state-storage";
import { isStateName } from "yoke-wire/state-names";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import TOML from "@iarna/toml";
import {
  pluginManifest,
  pluginUi,
  webAppAssetLimit,
  webAppPackageLimit,
  walkUi,
  type PluginApproval,
  type PluginManifest,
  type PluginScope,
  type PluginUi,
} from "yoke-wire/protocol/plugin";
import { validateWebApp, webAssetType } from "./web-app";

export const packageDirs = ["scripts", "mcp", "widgets"] as const;
const maxFile = webAppAssetLimit;
const maxPackage = webAppPackageLimit;
const maxFiles = 384;
export type Draft = Record<string, string | null>;
export type Package = {
  manifest: PluginManifest;
  files: Record<string, string>;
};
export type Snapshot = { plugin?: Package; hash: string };
export function hash(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (entry === null || Array.isArray(entry) || typeof entry !== "object") return entry;
    const object = entry as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(object)
        .sort()
        .map((k) => [k, object[k]]),
    );
  });
}

export function digest(plugin?: Package) {
  return hash(canonical(plugin ?? null));
}
export function assetPath(value: string) {
  const parts = value.split("/");
  if (
    value.length > 260 ||
    parts.some(
      (part) =>
        !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part) ||
        part.endsWith(".") ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
    )
  ) {
    throw Error("Invalid plugin path: " + value);
  }
  return value;
}

export function ordinaryPath(root: string, relative: string) {
  let target = root;
  for (const part of relative.split("/")) {
    target = path.join(target, part);
    if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw Error("Plugin paths cannot use symbolic links: " + relative);
    }
  }
  return target;
}

export function stagePath(root: string, input: string) {
  const [name, ...parts] = input.split("/");
  if (!isStateName(name)) throw Error("Stage paths must be inside the project plugin directory");
  const relative = assetPath(parts.join("/"));
  ordinaryPath(storageLayout(root).root, relative);
  if (relative !== "plugin.toml" && !packageDirs.some((dir) => relative.startsWith(dir + "/"))) {
    throw Error("Stage paths must belong to the plugin manifest or its assets");
  }
  return relative;
}

function boundedFile(root: string, file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
  if (!stat) return;
  if (!stat.isFile() || stat.size > maxFile)
    throw Error("Invalid or oversized plugin file: " + path.basename(file));
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    const relative = path.relative(root, fs.realpathSync(file));
    if (
      relative === ".." ||
      relative.startsWith(".." + path.sep) ||
      path.isAbsolute(relative) ||
      !opened.isFile() ||
      opened.size > maxFile ||
      opened.dev !== stat.dev ||
      opened.ino !== stat.ino
    )
      throw Error("Plugin file changed during validation: " + path.basename(file));
    const size = Number(opened.size);
    const buffer = Buffer.allocUnsafe(size + 1);
    let count = 0;
    while (count < buffer.length) {
      const read = fs.readSync(fd, buffer, count, buffer.length - count, null);
      if (!read) break;
      count += read;
    }
    if (count !== size)
      throw Error("Plugin file changed during validation: " + path.basename(file));
    return buffer.subarray(0, count);
  } finally {
    fs.closeSync(fd);
  }
}

function readToml(input: Buffer | string, filename: string): unknown {
  try {
    return TOML.parse(input.toString());
  } catch {
    throw Error("Invalid TOML in " + filename);
  }
}

function collect(root: string, draft?: Draft): Record<string, string> {
  const files = new Map<string, string>();
  const put = (relative: string, bytes: Buffer) => {
    if (bytes.length > maxFile) throw Error("Oversized plugin file: " + relative);
    files.set(relative, bytes.toString("base64"));
  };
  const visit = (relative: string) => {
    const target = ordinaryPath(root, relative);
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(target)) visit(assetPath(relative + "/" + name));
    } else {
      if (files.size >= maxFiles) throw Error("Too many plugin files");
      put(relative, boundedFile(root, target)!);
    }
  };
  const manifest = boundedFile(root, ordinaryPath(root, "plugin.toml"));
  if (manifest) put("plugin.toml", manifest);
  for (const dir of packageDirs) visit(dir);
  if (draft)
    for (const [relative, content] of Object.entries(draft)) {
      if (content === null) files.delete(relative);
      else put(relative, Buffer.from(content));
    }
  const unique = new Set([...files.keys()].map((name) => name.toLowerCase()));
  if (unique.size !== files.size) throw Error("Plugin files differ only by letter case");
  if (
    files.size > maxFiles ||
    [...files.values()].reduce((size, value) => size + value.length, 0) > (maxPackage * 4) / 3
  ) {
    throw Error("Plugin package exceeds its file limit");
  }
  return Object.fromEntries(files);
}

function decode(files: Record<string, string>, file: string) {
  const value = files[file];
  if (typeof value !== "string" || !Object.hasOwn(files, file))
    throw Error("Missing plugin file: " + file);
  return Buffer.from(value, "base64");
}

export function readApprovedScript(pkg: Package, script: string) {
  const file = assetPath(script);
  if (!file.startsWith("scripts/") || !file.endsWith(".mjs"))
    throw Error("Plugin scripts must be .mjs files under scripts/");
  return decode(pkg.files, file).toString("utf8");
}

export function readWidget(pkg: Package, filename: string): PluginUi {
  try {
    return pluginUi.parse(JSON.parse(decode(pkg.files, filename).toString()));
  } catch {
    throw Error("Invalid native widget: " + filename);
  }
}

export function referenceNames(allowlist?: readonly string[]) {
  const raw =
    allowlist !== undefined
      ? allowlist
      : (
          process.env.YOKE_PLUGIN_ENV_ALLOWLIST ??
          process.env.ARTEAM_PLUGIN_ENV_ALLOWLIST ??
          ""
        ).split(/[,\s]+/);
  return [...new Set(raw.filter((name) => /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)))].sort();
}

const prohibitedEnv =
  /^(NODE_|LD_|DYLD_|BUN_|DENO_|PATH$|SYSTEMROOT$|SYSTEMDRIVE$|COMSPEC$|ELECTRON_|UV_|YOKE_|ARTEAM_|AGENT_TEAM_)/i;
export function pluginEnv(
  refs: NonNullable<PluginManifest["env_refs"]>,
  allowlist?: readonly string[],
): Record<string, string> {
  const names = referenceNames(allowlist);
  return Object.fromEntries(
    Object.entries(refs).flatMap(([alias, name]) => {
      if (prohibitedEnv.test(alias) || !names.includes(name))
        throw Error("Environment reference unavailable: " + alias);
      const value = process.env[name];
      return value === undefined ? [] : [[alias, value]];
    }),
  );
}

export function containsSecrets(
  text: string,
  extraSecrets?: readonly (string | undefined)[],
  allowlist?: readonly string[],
) {
  const secrets = [
    ...referenceNames(allowlist).map((name) => process.env[name]),
    ...(extraSecrets ?? []),
  ];
  return secrets.some(
    (secret) =>
      secret && (text.includes(secret) || text.includes(JSON.stringify(secret).slice(1, -1))),
  );
}

function assertSafeOutput(value: unknown, allowlist?: readonly string[]) {
  if (containsSecrets(JSON.stringify(value), undefined, allowlist))
    throw Error("Plugin content contains an environment secret");
}

function uniqueIds(entries: readonly string[]) {
  if (new Set(entries).size !== entries.length) throw Error("Duplicate plugin entry ID");
}

export function checkWidget(
  pkg: Package,
  ui: PluginUi,
  allowChat: boolean,
  allowlist?: readonly string[],
) {
  walkUi(ui.tree, (node) => {
    if (node.type === "chat_embed" && !allowChat)
      throw Error("chat_embed is available in a workspace view");
    if ("action" in node && !pkg.manifest.actions?.some((entry) => entry.id === node.action)) {
      throw Error("Unknown widget action: " + node.action);
    }
  });
  assertSafeOutput(ui, allowlist);
}

// On Windows starting Node for every unchanged script dominates repeated validations.
// Only syntax depends solely on the bytes. Always re-run the package and secret checks.
const validWindowsModules = process.platform === "win32" ? new Set<string>() : undefined;

function checkPackage(pkg: Package, allowlist?: readonly string[]) {
  const { manifest: m } = pkg;
  for (const entries of [m.commands, m.actions, m.views, m.probes])
    uniqueIds(entries?.map(({ id }) => id) ?? []);
  uniqueIds(m.mcp?.map(({ name }) => name) ?? []);
  pluginEnv(m.env_refs ?? {}, allowlist);
  assertSafeOutput(m, allowlist);
  for (const [name, bytes] of Object.entries(pkg.files)) {
    if (name.startsWith("widgets/") && !webAssetType(name))
      throw Error("Unsupported widget asset: " + name);
    const body = Buffer.from(bytes, "base64");
    if (containsSecrets(body.toString(), undefined, allowlist)) {
      throw Error("Plugin file contains an environment secret: " + name);
    }
    if (name.endsWith(".mjs")) {
      const fingerprint = validWindowsModules && hash(body);
      if (fingerprint && validWindowsModules?.has(fingerprint)) continue;
      const checked = spawnSync(process.execPath, ["--input-type=module", "--check"], {
        input: body,
        timeout: 3000,
        windowsHide: true,
        stdio: ["pipe", "ignore", "ignore"],
        env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {},
      });
      if (checked.status !== 0) throw Error("Invalid JavaScript: " + name);
      if (fingerprint && validWindowsModules) {
        if (validWindowsModules.size >= maxFiles) validWindowsModules.clear();
        validWindowsModules.add(fingerprint);
      }
    }
  }
  for (const view of m.views ?? []) {
    if (view.kind === "web_app") validateWebApp(pkg, view);
  }
  uniqueIds((m.triggers ?? []).map(({ id }) => id));
  for (const trigger of m.triggers ?? []) {
    if (trigger.type !== "cron" && !m.probes?.some(({ id }) => id === trigger.probe))
      throw Error("Unknown trigger probe: " + trigger.probe);
    readApprovedScript(pkg, trigger.gate.script);
    readApprovedScript(pkg, trigger.worker.script);
  }
  const roles = m.roles ?? {};
  uniqueIds(Object.values(roles).map((role) => role.workspace_id));
  for (const role of Object.values(roles)) {
    for (const query of Object.values(role.queries ?? {})) {
      if (query.from.some((id) => !Object.hasOwn(roles, id))) throw Error("Unknown inquiry role");
      readApprovedScript(pkg, query.run.script);
    }
  }
  for (const item of [
    ...(m.commands ?? []),
    ...(m.views ?? []),
    ...(m.actions ?? []),
    ...(m.probes ?? []),
    ...(m.mcp ?? []),
  ]) {
    if ("run" in item && item.run) {
      const file = assetPath(item.run.script);
      if (
        (!file.startsWith("scripts/") && !("name" in item && file.startsWith("mcp/"))) ||
        !file.endsWith(".mjs")
      ) {
        throw Error("Plugin entry points must be .mjs files under scripts/ or mcp/");
      }
      decode(pkg.files, file);
    }
    if ("widget" in item && item.widget) {
      const file = assetPath(item.widget);
      if (!file.startsWith("widgets/")) throw Error("Views must reference a file under widgets/");
      checkWidget(pkg, readWidget(pkg, file), true, allowlist);
    }
    if ("ui" in item && item.ui) checkWidget(pkg, item.ui, true, allowlist);
    if ("content" in item && item.content?.ui) checkWidget(pkg, item.content.ui, false, allowlist);
    if ("type" in item && item.type === "http") {
      const url = new URL(item.url);
      if (url.username || url.password) throw Error("Probe URLs cannot carry credentials");
    }
  }
}

export function loadSnapshot(
  scope: PluginScope,
  draft: Draft,
  allowlist?: readonly string[],
): Snapshot {
  const root = fs.realpathSync(scope.root);
  const layout = storageLayout(root);
  for (const file of Object.keys(draft)) stagePath(root, [layout.name, file].join("/"));
  const files = collect(layout.root, draft);
  const plugin =
    typeof files["plugin.toml"] === "string"
      ? {
          manifest: pluginManifest.parse(readToml(decode(files, "plugin.toml"), "plugin.toml")),
          files,
        }
      : undefined;
  if (plugin) checkPackage(plugin, allowlist);
  return { plugin, hash: digest(plugin) };
}
function confirmations(pkg: Package) {
  const result = new Set(
    (pkg.manifest.actions ?? []).filter((a) => a.confirm).map((a) => "action:" + a.id),
  );
  const add = (key: string, ui: PluginUi | undefined) => {
    if (ui)
      walkUi(ui.tree, (n) => {
        if ("confirm" in n && n.confirm) result.add(key + ":" + n.id + ":" + n.action);
      });
  };
  for (const v of pkg.manifest.views ?? []) {
    if (v.kind !== "web_app") add("view:" + v.id, v.ui);
  }
  for (const c of pkg.manifest.commands ?? []) add("command:" + c.id, c.content?.ui);
  return result;
}

function displayFiles(snapshot?: Snapshot) {
  return new Map(
    Object.entries(snapshot?.plugin?.files ?? {}).map(([name, bytes]) => [
      name,
      Buffer.from(bytes, "base64"),
    ]),
  );
}

export function compareSnapshots(
  before: Snapshot | undefined,
  after: Snapshot,
  allowlist?: readonly string[],
) {
  const reasons = new Set<string>();
  const a = before?.plugin;
  const b = after.plugin;
  if (a || b) {
    for (const key of ["mcp", "triggers", "roles"] as const) {
      if (canonical(a?.manifest[key] ?? null) !== canonical(b?.manifest[key] ?? null))
        reasons.add(key + " declarations changed");
    }
    if (canonical(a?.manifest.env_refs ?? {}) !== canonical(b?.manifest.env_refs ?? {}))
      reasons.add("Environment references changed");
    if (canonical(a?.manifest.config ?? {}) !== canonical(b?.manifest.config ?? {}))
      reasons.add("Plugin configuration changed");
    const webAppOrigins = (p?: Package) =>
      (p?.manifest.views ?? [])
        .filter((v) => v.kind === "web_app")
        .map(({ id, allow_origins }) => ({ id, allow_origins: allow_origins ?? [] }));
    if (canonical(webAppOrigins(a)) !== canonical(webAppOrigins(b)))
      reasons.add("Web app external network origins (allow_origins) changed");
    const execution = (p?: Package) => ({
      commands: (p?.manifest.commands ?? [])
        .filter((c) => c.run)
        .map(({ id, run }) => ({ id, run })),
      views: (p?.manifest.views ?? []).flatMap((v) =>
        v.kind !== "web_app" && v.run ? [{ id: v.id, run: v.run }] : [],
      ),
      webApps: (p?.manifest.views ?? [])
        .filter((v) => v.kind === "web_app")
        .map(({ id, entry, actions }) => ({ id, entry, actions })),
      forwarding: (p?.manifest.commands ?? [])
        .filter((c) => c.silent_to_agent === false)
        .map((c) => c.id),
      actions: (p?.manifest.actions ?? []).map(({ id, run }) => ({ id, run })),
      probes: p?.manifest.probes ?? [],
    });
    if (canonical(execution(a)) !== canonical(execution(b)))
      reasons.add("Execution or service probe configuration changed");
    if (a && (!b || [...confirmations(a)].some((value) => !confirmations(b).has(value)))) {
      reasons.add("A confirmation was removed");
    }
  }
  const x = displayFiles(before);
  const y = displayFiles(after);
  const files: PluginApproval["files"] = [];
  let remaining = 160_000;
  for (const key of [...new Set([...x.keys(), ...y.keys()])].sort()) {
    const a = x.get(key);
    const b = y.get(key);
    if (a && b?.equals(a)) continue;
    if (/^(scripts|mcp|widgets)\//.test(key)) reasons.add("Executable or widget assets changed");
    const preview = (bytes?: Buffer) =>
      bytes?.length && bytes.length <= 7000 && !bytes.includes(0) ? bytes.toString() : "";
    const removed = preview(a);
    const added = preview(b);
    const diff =
      (removed
        ? removed
            .split(/\r?\n/)
            .map((line) => "- " + line)
            .join("\n") + "\n"
        : "") +
      (added
        ? added
            .split(/\r?\n/)
            .map((line) => "+ " + line)
            .join("\n")
        : "");
    const visible =
      diff &&
      diff.length <= Math.min(remaining, 32_000) &&
      !containsSecrets(diff, undefined, allowlist);
    if (visible) remaining -= diff.length;
    files.push({ path: key, before: a && hash(a), after: b && hash(b), ...(visible && { diff }) });
  }
  if (files.length > 512) throw Error("Too many files in one plugin change");
  return {
    reasons: [...reasons],
    files,
    risk: reasons.size ? ("approval_required" as const) : ("auto" as const),
  };
}

export function writeAtomic(file: string, data: string | Buffer) {
  const tmp = file + "." + randomUUID() + ".tmp";
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
