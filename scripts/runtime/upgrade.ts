import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { currentState, legacyState } from "yoke-wire/state-names";
import { storageLayout, upgradeStagingName } from "../../server/local/config/storage";
import { acquireInstance } from "../../server/local/platform/instance";
import { fromMsysPath } from "../../server/local/platform/paths";
import { restrictDirectory, writePrivateFile } from "../../server/local/platform/private-files";
import { contains, type Location } from "./bootstrap";
import { duplicate } from "./migrate";

const host = z.string().optional();
const transaction = z.strictObject({
  kind: z.literal("yoke-state-upgrade"),
  version: z.literal(1),
});
const workspace = z.looseObject({
  hostId: host,
  cwd: z.string(),
  agents: z.array(
    z.looseObject({
      session: z.looseObject({ config: z.looseObject({ cwd: z.string() }) }),
    }),
  ),
});
const project = z.looseObject({
  hostId: host,
  root: z.string(),
  folders: z.array(z.looseObject({ hostId: host, path: z.string() })).optional(),
});

function pathRewriter(base: string) {
  const from = join(base, legacyState);
  const to = join(base, currentState);
  return (value: string) => {
    if (!value) return value;
    const path = fromMsysPath(value);
    const absolute = resolve(base, path);
    if (!contains(from, absolute)) return value;
    const next = join(to, relative(from, absolute));
    if (isAbsolute(path)) return next;
    const parts = relative(base, next).split(sep);
    return value.includes("\\") ? parts.join("\\") : parts.join("/");
  };
}

function internalReferences(stage: string, base: string) {
  const rewrite = pathRewriter(base);
  const local = (id?: string) => !id || id === "local";
  let files = 0;
  function update<T>(path: string, schema: z.ZodType<T>, edit: (parsed: T) => boolean) {
    if (!lstatSync(path, { throwIfNoEntry: false })) return;
    const data = schema.parse(JSON.parse(readFileSync(path, "utf8")));
    if (edit(data)) {
      writePrivateFile(path, JSON.stringify(data, null, 2) + "\n");
      files++;
    }
  }
  function replacePath<T extends object, K extends keyof T>(
    record: T,
    key: K & (T[K] extends string ? K : never),
  ) {
    const before = record[key];
    const next = rewrite(String(before));
    if (next === before) return false;
    Object.assign(record, { [key]: next });
    return true;
  }
  const workspaces = join(stage, "cache", "workspaces");
  if (lstatSync(workspaces, { throwIfNoEntry: false })) {
    for (const entry of readdirSync(workspaces, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      update(join(workspaces, entry.name), workspace, (ws) => {
        if (!local(ws.hostId)) return false;
        let changed = replacePath(ws, "cwd");
        for (const { session } of ws.agents) if (replacePath(session.config, "cwd")) changed = true;
        return changed;
      });
    }
  }
  const projects = join(stage, "projects");
  if (lstatSync(projects, { throwIfNoEntry: false })) {
    for (const entry of readdirSync(projects, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      update(join(projects, entry.name, "project.json"), project, (item) => {
        let changed = local(item.hostId) && replacePath(item, "root");
        for (const folder of item.folders ?? []) {
          if (local(folder.hostId) && replacePath(folder, "path")) changed = true;
        }
        return changed;
      });
    }
  }
  return files;
}

function verifyDatabases(stage: string) {
  const checked: string[] = [];
  for (const name of ["history.db", "history-index.db", "portable.db"]) {
    const file = join(stage, "cache", name);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile() || stat.size === 0) throw Error(`Invalid SQLite database: ${name}`);
    try {
      using db = new DatabaseSync(file, { timeout: 0 });
      const rows = db.prepare("PRAGMA integrity_check").all();
      if (rows.length !== 1 || rows[0].integrity_check !== "ok")
        throw Error("Integrity check failed");
      checked.push(name);
    } catch (cause) {
      throw Error(`SQLite integrity check failed for ${name}`, { cause });
    }
  }
  return checked;
}

export function upgrade({ dataDir, configPath, raw }: Location, dryRun = false) {
  const base = realpathSync.native(dataDir);
  const from = join(base, legacyState);
  const to = join(base, currentState);
  const configuration = raw === undefined ? configPath : realpathSync.native(configPath);
  if ([configPath, configuration].some((path) => contains(from, path) || contains(to, path)))
    throw Error("Move config.toml outside the state tree before upgrading");
  const release = acquireInstance(base, true);
  const staging = join(base, upgradeStagingName);
  const copy = join(staging, "staged");
  const original = join(staging, "original");
  const marker = join(staging, "transaction.json");
  const cleanup = () => {
    rmSync(copy, { recursive: true, force: true });
    rmSync(original, { recursive: true, force: true });
    if (lstatSync(marker, { throwIfNoEntry: false })) unlinkSync(marker);
    rmdirSync(staging);
  };
  try {
    let layout = storageLayout(base);
    const pending = lstatSync(staging, { throwIfNoEntry: false });
    if (pending) {
      if (
        !pending.isDirectory() ||
        relative(staging, realpathSync.native(staging)) ||
        !readdirSync(staging).every((name) =>
          ["staged", "original", "transaction.json"].includes(name),
        )
      )
        throw Error("Invalid state upgrade directory");
      const owner = lstatSync(marker, { throwIfNoEntry: false });
      const empty = !owner && readdirSync(staging).length === 0;
      if (
        !empty &&
        (!owner?.isFile() ||
          owner.nlink !== 1 ||
          !transaction.safeParse(JSON.parse(readFileSync(marker, "utf8"))).success)
      )
        throw Error("Unrecognized state upgrade directory. The files were kept.");
      if (dryRun) throw Error("A previous upgrade needs recovery. Run yoke upgrade.");
      const backup = lstatSync(original, { throwIfNoEntry: false });
      if (backup && !backup.isDirectory()) throw Error("Invalid state upgrade backup");
      if (layout.kind === "new") {
        if (!backup) throw Error("The source state directory is missing");
        renameSync(original, from);
      } else if (
        backup &&
        (layout.kind === "legacy" || lstatSync(copy, { throwIfNoEntry: false }))
      ) {
        throw Error("The state upgrade backup conflicts with the current directories");
      }
      cleanup();
      layout = storageLayout(base);
    }
    if (layout.kind === "current")
      return { status: "already-upgraded", data_dir: base, state_dir: to };
    if (layout.kind === "new") throw Error(`No ${legacyState} state directory in ${base}`);

    mkdirSync(staging, { mode: 0o700 });
    let published = false;
    try {
      restrictDirectory(staging);
      writeFileSync(
        marker,
        JSON.stringify(transaction.parse({ kind: "yoke-state-upgrade", version: 1 })),
        { flag: "wx", mode: 0o600, flush: true },
      );
      duplicate(from, copy);
      const databases = verifyDatabases(copy);
      const updated = internalReferences(copy, base);
      if (!dryRun) {
        renameSync(from, original);
        try {
          if (lstatSync(to, { throwIfNoEntry: false }))
            throw Error("Target state directory already exists");
          renameSync(copy, to);
          published = true;
        } catch (error) {
          renameSync(original, from);
          throw error;
        }
      }
      return {
        status: dryRun ? "ready" : "upgraded",
        data_dir: base,
        previous_state_dir: from,
        state_dir: to,
        databases_checked: databases,
        metadata_files_updated: updated,
      };
    } finally {
      // If restoration itself failed, preserve the original for the next invocation.
      if (published || !lstatSync(original, { throwIfNoEntry: false })) cleanup();
    }
  } finally {
    release();
  }
}
