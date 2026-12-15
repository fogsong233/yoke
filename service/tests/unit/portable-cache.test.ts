import { it, expect, onTestFinished } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { diskCache } from "../../src/server/local/cache";
import { expectPrivate, expose } from "./private-files";

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "portable-cache-"));
  const file = join(base, ".agent-team", "cache", "portable.db");
  let cache = diskCache(base);
  const db = new DatabaseSync(file);
  onTestFinished(() => {
    db.close();
    cache.close?.();
    rmSync(base, { recursive: true, force: true });
  });
  return {
    file,
    cache,
    db,
    restart: () => {
      cache.close?.();
      cache = diskCache(base);
      return cache;
    },
  };
}

it("keeps devices, libraries, and cache keys separate after restarting the center", () => {
  const { cache, restart } = fixture();
  const scopes = ["node-a/library-a", "node-b/library-a", "node-a/library-b"];
  for (const scope of scopes) cache.put(scope, "same/key", "v1", scope);
  cache.put(scopes[0], "same/key\0other", "v1", "separate");
  cache.put(scopes[0], "empty", "1", "");
  const copy = restart();
  for (const scope of scopes)
    expect(copy.get(scope, "same/key")).toEqual({ tag: "v1", data: scope });
  expect(copy.get(scopes[0], "empty")).toEqual({ tag: "1", data: "" });
  copy.remove(scopes[0], "same/key");
  expect(copy.get(scopes[0], "same/key")).toBeUndefined();
  expect(copy.get(scopes[0], "same/key\0other")?.data).toBe("separate");
  copy.clear(scopes[0]);
  expect(copy.get(scopes[0], "same/key\0other")).toBeUndefined();
  expect(copy.get(scopes[0], "empty")).toBeUndefined();
  for (const scope of scopes.slice(1)) expect(copy.get(scope, "same/key")?.data).toBe(scope);
});

it("restricts both new and previously exposed portable cache files", () => {
  const { file, cache, restart } = fixture();
  cache.put("scope", "k", "v", "history");
  const files = [file, file + "-wal", file + "-shm"];
  expectPrivate(...files);
  files.forEach(expose);
  expect(restart().get("scope", "k")?.data).toBe("history");
  expectPrivate(...files);
});

const chunk = 512 * 1024;
const data = "a".repeat(chunk - 1) + "🌙" + "汉".repeat(192 * 1024);

it("reassembles UTF-8 across 512 KiB fragments and rewrites neither a valid tag nor another page", () => {
  const { cache, db } = fixture();
  cache.put("s", "p", "first", data);
  const sizes = () =>
    db
      .prepare("SELECT length(data) AS n FROM portable_parts ORDER BY part")
      .all()
      .map((r) => r.n);
  expect(sizes()).toEqual([chunk, chunk, Buffer.byteLength(data) - 2 * chunk]);
  expect(cache.get("s", "p")).toEqual({ tag: "first", data });
  const before = db.prepare("PRAGMA data_version").get();
  cache.put("s", "p", "first", data);
  expect(db.prepare("PRAGMA data_version").get()).toEqual(before);
  cache.put("s", "p", "next", "new");
  expect(cache.get("s", "p")).toEqual({ tag: "next", data: "new" });
  expect(sizes()).toEqual([3]);
  cache.remove("s", "p");
  expect(sizes()).toEqual([]);
});

it.each([
  "DELETE FROM portable_parts WHERE part=1",
  "UPDATE portable_parts SET data=zeroblob(length(data)) WHERE part=2",
  "UPDATE portable_parts SET data=zeroblob(4) WHERE part=0",
  "UPDATE portable_pages SET tag='foreign'",
  "UPDATE portable_pages SET bytes=2147483647",
])("misses and repopulates a damaged entry after %s", (sql) => {
  const { db, cache } = fixture();
  cache.put("s", "p", "v", data);
  db.exec(sql);
  expect(cache.get("s", "p")).toBeUndefined();
  cache.put("s", "p", "v", data);
  expect(cache.get("s", "p")?.data === data).toBe(true);
});

it("rolls back both replacement and accounting if the second fragment fails", () => {
  const { cache, db, restart } = fixture();
  cache.put("s", "p", "v1", "good");
  const before = db.prepare("SELECT used FROM portable_budget").get();
  db.exec(`CREATE TRIGGER fail_fragment BEFORE INSERT ON portable_parts WHEN NEW.part=1
   BEGIN SELECT RAISE(ABORT,'simulated failure'); END`);
  expect(() => cache.put("s", "p", "v2", data)).toThrow("simulated failure");
  expect(db.prepare("SELECT used FROM portable_budget").get()).toEqual(before);
  expect(restart().get("s", "p")).toEqual({ tag: "v1", data: "good" });
});

it("drops an old version when the replacement exceeds 20 MiB in UTF-8", () => {
  const { cache, db } = fixture();
  cache.put("s", "p", "v1", "old");
  cache.put("s", "p", "v2", "汉".repeat(7 * 1024 * 1024));
  expect(cache.get("s", "p")).toBeUndefined();
  expect(db.prepare("SELECT used FROM portable_budget").get()?.used).toBe(0);
});
