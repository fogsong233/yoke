import { createHash } from "node:crypto";

type Page = { tag: string; data: string };
export interface PageCache {
  get(scope: string, key: string): Page | undefined;
  put(scope: string, key: string, tag: string, data: string): void;
  remove(scope: string, key: string): void;
  clear(scope: string): void;
  close?(): void;
}

type Binding = string | number | Uint8Array;
type Row = Record<string, unknown>;
interface Storage {
  exec(sql: string, ...values: Binding[]): Iterable<Row>;
  transaction(write: () => void): void;
  close?(): void;
}

const chunk = 512 * 1024;
const maxPage = 20 * 1024 * 1024;
const maxTotal = 128 * 1024 * 1024;

function digest(scope: string, key: string, tag: string, data: Uint8Array) {
  return createHash("sha256")
    .update(JSON.stringify([scope, key, tag]))
    .update(data)
    .digest("hex");
}

export function sqlCache(storage: Storage, limit = maxTotal): PageCache {
  const exec = storage.exec.bind(storage);
  exec(`CREATE TABLE IF NOT EXISTS portable_pages (
    id INTEGER PRIMARY KEY, scope TEXT NOT NULL, name TEXT NOT NULL, tag TEXT NOT NULL,
    bytes INTEGER NOT NULL, cost INTEGER NOT NULL, digest TEXT NOT NULL, UNIQUE(scope,name)
  )`);
  exec(`CREATE TABLE IF NOT EXISTS portable_parts (
    page INTEGER NOT NULL REFERENCES portable_pages(id) ON DELETE CASCADE,
    part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(page,part)
  )`);
  exec(
    "CREATE TABLE IF NOT EXISTS portable_budget (id INTEGER PRIMARY KEY, used INTEGER NOT NULL)",
  );
  exec("INSERT OR IGNORE INTO portable_budget VALUES (1,0)");

  function one(sql: string, ...values: Binding[]): Row | undefined {
    return Array.from(exec(sql, ...values))[0];
  }

  function read(scope: string, key: string, meta: Row): Page | undefined {
    const { id, tag, bytes } = meta;
    if (
      typeof id !== "number" ||
      typeof tag !== "string" ||
      typeof bytes !== "number" ||
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      bytes > maxPage
    )
      return;
    const data = Buffer.alloc(bytes);
    let offset = 0;
    for (const row of exec("SELECT part,data FROM portable_parts WHERE page=? ORDER BY part", id)) {
      const part = row.data;
      if (
        !(part instanceof Uint8Array || part instanceof ArrayBuffer) ||
        offset >= bytes ||
        row.part !== offset / chunk ||
        part.byteLength !== Math.min(chunk, bytes - offset)
      )
        return;
      data.set(part instanceof Uint8Array ? part : new Uint8Array(part), offset);
      offset += part.byteLength;
    }
    if (offset !== bytes || digest(scope, key, tag, data) !== meta.digest) return;
    return { tag, data: data.toString() };
  }

  function drop(scope: string, key?: string) {
    const deletion =
      key === undefined
        ? exec("DELETE FROM portable_pages WHERE scope=? RETURNING cost", scope)
        : exec("DELETE FROM portable_pages WHERE scope=? AND name=? RETURNING cost", scope, key);
    let removed = 0;
    for (const row of deletion) removed += Number(row.cost);
    if (removed) exec("UPDATE portable_budget SET used=used-? WHERE id=1", removed);
  }

  const lookup = "SELECT id,tag,bytes,digest FROM portable_pages WHERE scope=? AND name=?";
  return {
    get(scope, key) {
      const meta = one(lookup, JSON.stringify(scope), JSON.stringify(key));
      return meta && read(scope, key, meta);
    },
    put(scope, key, tag, data) {
      const owner = JSON.stringify(scope);
      const name = JSON.stringify(key);
      const bytes = Buffer.byteLength(data);
      const cost =
        bytes + Buffer.byteLength(owner) + Buffer.byteLength(name) + Buffer.byteLength(tag) + 256;
      storage.transaction(() => {
        const meta = one(lookup, owner, name);
        if (meta?.tag === tag && read(scope, key, meta)) return;
        if (meta) drop(owner, name);
        if (bytes > maxPage || cost > limit) return;
        let used = Number(one("SELECT used FROM portable_budget WHERE id=1")?.used) + cost;
        if (used > limit) {
          let through = 0;
          const protectedScope = JSON.stringify("directory");
          for (const row of exec(
            "SELECT id,cost FROM portable_pages WHERE scope<>? ORDER BY id",
            protectedScope,
          )) {
            through = Number(row.id);
            used -= Number(row.cost);
            if (used <= limit) break;
          }
          if (used > limit) return;
          exec("DELETE FROM portable_pages WHERE id<=? AND scope<>?", through, protectedScope);
        }
        const buffer = Buffer.from(data);
        const page = one(
          "INSERT INTO portable_pages(scope,name,tag,bytes,cost,digest) VALUES (?,?,?,?,?,?) RETURNING id",
          owner,
          name,
          tag,
          bytes,
          cost,
          digest(scope, key, tag, buffer),
        )!;
        for (let offset = 0; offset < bytes; offset += chunk)
          exec(
            "INSERT INTO portable_parts VALUES(?,?,?)",
            Number(page.id),
            offset / chunk,
            buffer.subarray(offset, offset + chunk),
          );
        exec("UPDATE portable_budget SET used=? WHERE id=1", used);
      });
    },
    remove(scope, key) {
      storage.transaction(() => drop(JSON.stringify(scope), JSON.stringify(key)));
    },
    clear(scope) {
      storage.transaction(() => drop(JSON.stringify(scope)));
    },
    close: storage.close?.bind(storage),
  };
}
