import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { sqlCache } from "../service/src/server/core/cache";
import { hostedCache } from "./cache";

function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  function exec(sql: string, ...args: SQLInputValue[]): Record<string, unknown>[] {
    return db
      .prepare(sql)
      .all(...args)
      .map((row) => ({
        ...row,
        ...(row.data instanceof Uint8Array && { data: Uint8Array.from(row.data).buffer }),
      }));
  }
  function transaction(write: () => void) {
    db.exec("BEGIN");
    try {
      write();
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  const state = {
    storage: { sql: { exec }, transactionSync: transaction },
  } as unknown as DurableObjectState;
  return { db, exec, transaction, state };
}

void test("page eviction keeps the directory needed to route offline reads", (t) => {
  const adapter = fixture(t);
  const cache = sqlCache(adapter, 1300);
  cache.put("directory", "desktop", "one", "d".repeat(200));
  cache.put("desktop/book", "a", "one", "a".repeat(400));
  cache.put("desktop/book", "b", "two", "b".repeat(400));
  assert.ok(cache.get("directory", "desktop"));
  assert.equal(cache.get("desktop/book", "a"), undefined);
  assert.ok(cache.get("desktop/book", "b"));
  cache.put("desktop/book", "c", "three", "c".repeat(750));
  assert.ok(cache.get("directory", "desktop"));
  assert.ok(cache.get("desktop/book", "b"));
  assert.equal(cache.get("desktop/book", "c"), undefined);
});

void test("a re-created Durable Object can read cached chunks and refill a checksum miss", (t) => {
  const { db, state } = fixture(t);
  const cache = hostedCache(state);
  const data = "中".repeat(512 * 1024);
  cache.put("windows/lib-A", "page", "v", data);
  const next = hostedCache(state);
  assert.equal(next.get("windows/lib-A", "page")?.data === data, true);
  assert.equal(next.get("windows/lib-B", "page"), undefined);
  db.exec("UPDATE portable_parts SET data=zeroblob(length(data)) WHERE part=1");
  assert.equal(next.get("windows/lib-A", "page"), undefined);
  next.put("windows/lib-A", "page", "v", data);
  assert.equal(next.get("windows/lib-A", "page")?.data === data, true);
});

void test("the shared byte cap evicts oldest writes across scopes and rolls back evictions on failure", (t) => {
  const store = fixture(t);
  const cache = sqlCache(store, 1024 * 1024);
  const chunk = "a".repeat(300 * 1024);
  cache.put("a", "1", "v", chunk);
  cache.put("b", "1", "v", chunk);
  cache.put("c", "1", "v", chunk);
  cache.put("a", "1", "v", chunk);
  store.db.exec(
    `CREATE TRIGGER fail BEFORE INSERT ON portable_parts BEGIN SELECT RAISE(ABORT,'injected'); END`,
  );
  assert.throws(() => cache.put("d", "1", "v", chunk), /injected/);
  assert.equal(cache.get("a", "1")?.tag, "v");
  store.db.exec("DROP TRIGGER fail");
  const next = sqlCache(store, 1024 * 1024);
  next.put("d", "1", "v", chunk);
  assert.equal(next.get("a", "1"), undefined);
  assert.equal(next.get("b", "1")?.tag, "v");
  next.put("b", "1", "new", chunk);
  next.put("e", "1", "v", chunk);
  assert.equal(next.get("b", "1")?.tag, "new");
  assert.equal(next.get("c", "1"), undefined);
  next.put("f", "1", "v", chunk.repeat(3));
  assert.equal(next.get("f", "1")?.tag, "v");
  assert.equal(store.exec("SELECT count(*) AS n FROM portable_pages")[0].n, 1);
  next.clear("f");
  assert.equal(store.exec("SELECT count(*) AS n FROM portable_parts")[0].n, 0);
  assert.equal(store.exec("SELECT used FROM portable_budget")[0].used, 0);
});
