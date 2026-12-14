import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { Workspace, type Message } from "../service/src/workspace/workspace";
import { Store } from "./store";
import { History } from "./history";

function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const stats = { catalog: 0, projection: 0, parts: 0, bytes: 0, samples: 0, writes: 0 };
  let size = 0;
  const state = {
    storage: {
      sql: {
        get databaseSize() {
          stats.samples++;
          return size;
        },
        exec(query: string, ...args: SQLInputValue[]) {
          const stmt = db.prepare(query);
          if (!stmt.columns().length) {
            const result = stmt.run(...args);
            if (/\bhistory\b/i.test(query)) stats.writes += Number(result.changes);
            else stats.catalog += Number(result.changes);
            return result;
          }
          return {
            toArray() {
              return Array.from(this);
            },
            *[Symbol.iterator]() {
              for (const row of stmt.iterate(...args)) {
                if (typeof row.fields === "string")
                  stats.projection += Buffer.byteLength(row.fields);
                if (row.data instanceof Uint8Array) {
                  stats.parts++;
                  stats.bytes += row.data.length;
                }
                yield row;
              }
            },
          };
        },
      },
      transactionSync(fn: () => void) {
        db.exec("BEGIN");
        try {
          fn();
          db.exec("COMMIT");
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
      },
    },
    abort(reason: string) {
      throw Error(reason);
    },
  } as unknown as DurableObjectState;
  const w = new Workspace("w", "Demo", "Demo", "a", "/tmp", new Map(), {
    onNewMessage() {},
    onMessageDone() {},
    onStreamEvent() {},
  });
  return {
    db,
    state,
    w,
    stats,
    resize: (bytes: number) => {
      size = bytes;
    },
  };
}

function msg(i: number, bytes = 0): Message {
  return {
    id: "m" + i,
    kind: "agent",
    status: "done",
    timestamp: Math.floor(i / 3),
    content: "text " + i,
    agentId: "a",
    events: bytes ? [{ kind: "tool_use", content: "Read", toolResult: "x".repeat(bytes) }] : [],
  };
}

void test("capacity samples the whole database after changes and suppresses repeated alerts", (t) => {
  const { state, w, resize, stats } = fixture(t);
  const warnings: unknown[][] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => {
    warnings.push(args);
  });
  const store = new Store(state, { budgetBytes: 1000 });
  for (const [i, size] of [799, 800, 900, 950, 1200].entries()) {
    resize(size);
    w.messages.push(msg(i));
    store.save(w);
  }
  assert.equal(warnings.length, 2);
  assert.deepEqual(
    warnings.map((w) => w[1]),
    [
      { bytes: 800, budgetBytes: 1000, thresholdPercent: 80 },
      { bytes: 950, budgetBytes: 1000, thresholdPercent: 95 },
    ],
  );
  assert.equal(stats.samples, 6);
  store.save(w);
  store.page(w.id);
  store.message(w.id, "m0");
  store.capacity();
  assert.equal(stats.samples, 6);
  resize(500);
  store.checkCapacity();
  resize(998);
  store.checkCapacity();
  assert.equal(warnings.length, 3);
  assert.doesNotMatch(JSON.stringify(warnings), /text 0/);
});

void test("an indexed page reads only returned multipart records, including scattered ties", (t) => {
  const { state, w, stats } = fixture(t);
  const store = new Store(state);
  for (const [i, timestamp] of [3, 1, 2, 2, 3, 4].entries())
    w.messages.push({ ...msg(i, 530000), timestamp });
  store.save(w);
  const page = store.page(w.id, 3, 1);
  assert.equal(page.hasMore, true);
  assert.deepEqual(
    page.messages.map((m) => m.id),
    ["m3", "m0", "m4"],
  );
  assert.equal(stats.parts, 6, `read ${stats.parts} parts`);
  assert.throws(() => store.page(w.id, NaN), /cursor/);
  assert.equal(store.page(w.id, null, 1.5).messages.length, 1);
  assert.equal(store.page(w.id, 3, 1.5).messages.length, 3);
});

void test("main text projection retains Unicode, live edits and fragmented content", async (t) => {
  const { state, w } = fixture(t);
  const store = new Store(state);
  w.messages.push({ ...msg(0), content: "猫\u0000ABC\nİ" }, msg(1, 600000), msg(2), msg(3));
  store.save(w);
  w.messages.at(-1)!.content = "changed";
  const history = new History(store, new Map([[w.id, w]]));
  const find = async (term: string) =>
    (await history.search({ terms: [term], depth: "main", kinds: ["said"], limit: 3 })).hits.map(
      (h) => h.message,
    );
  assert.deepEqual(await find("abc"), ["m0"]);
  assert.deepEqual(await find("i\u0307"), ["m0"]);
  assert.deepEqual(await find("text 1"), ["m1"]);
  assert.deepEqual(await find("changed"), ["m3"]);
  assert.deepEqual(await find("text 3"), []);
});

void test("history load baseline bounds body transfers across a sparse search and a deep page", async (t) => {
  const { state, w, stats } = fixture(t);
  const store = new Store(state);
  const start = performance.now();
  for (let i = 0; i < 3000; i++) w.messages.push(msg(i, 4096));
  store.save(w);
  const saved = performance.now();
  const history = new History(store, new Map([[w.id, w]]));
  const { hits } = await history.search({
    terms: ["text 0"],
    depth: "main",
    kinds: ["said"],
    limit: 5,
  });
  const searched = performance.now();
  assert.deepEqual(
    hits.map((h) => h.message),
    ["m0"],
  );
  const sparseBytes = stats.bytes;
  const page = store.page(w.id, 50, 25);
  const paged = performance.now();
  assert.equal(page.messages.length, 28);
  assert.equal(page.hasMore, true);
  const before = stats.writes;
  const derived = stats.catalog;
  for (let i = 0; i < 100; i++) {
    w.messages.push(msg(3000 + i, 4096));
    store.save(w);
  }
  const ended = performance.now();
  t.diagnostic(
    JSON.stringify({
      insertMs: saved - start,
      searchMs: searched - saved,
      pageMs: paged - searched,
      appendMs: ended - paged,
      sparseBytes,
      projectionBytes: stats.projection,
      bodyParts: stats.parts,
      changes: stats.writes - before,
      derivedChanges: stats.catalog - derived,
      ...store.capacity(),
    }),
  );
  assert.equal(stats.writes - before, 100);
  assert.equal(stats.catalog - derived, 100);
  assert.ok(sparseBytes + stats.projection < 200000);
});

void test("failed multipart updates roll back and cold recovery rejects a missing fragment", (t) => {
  const { state, w, db } = fixture(t);
  const store = new Store(state);
  w.messages.push(msg(0, 1100000));
  store.save(w);
  const before = store.capacity();
  db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON history WHEN NEW.part=1 BEGIN SELECT RAISE(ABORT,'blocked'); END",
  );
  w.messages[0].content = "not committed";
  w.touch(["m0"]);
  assert.throws(() => store.save(w), /Failed to persist/);
  const fresh = new Store(state);
  assert.deepEqual(fresh.capacity(), before);
  assert.equal(fresh.message("w", "m0")?.content, "text 0");
  db.exec("DELETE FROM history WHERE position=0 AND part=1");
  assert.throws(() => fresh.page("w"), /Missing history fragment/);
});

void test("large output context stays accurate and entry references survive a new instance", async (t) => {
  const { state, w } = fixture(t);
  const store = new Store(state);
  const m = msg(0, 1);
  m.events![0].toolResult = "skip\n" + "hit\n".repeat(150000);
  w.messages.push(m);
  store.save(w);
  const open = () => new History(new Store(state), new Map([[w.id, w]]));
  const search = (h: History) => h.search({ terms: ["hit"], lines: 1, context: 1, limit: 1 });
  const live = open();
  const {
    hits: [hit],
  } = await search(live);
  assert.equal(hit.lineCount, 150002);
  assert.equal(hit.moreLines, 149999);
  assert.deepEqual(
    hit.lines.map((x) => [x.n, x.match]),
    [
      [1, false],
      [2, true],
      [3, true],
    ],
  );
  const cold = open();
  assert.deepEqual((await cold.read(hit.entry, 1, 1))?.lines, ["skip"]);
  assert.equal((await search(cold)).hits[0].entry, hit.entry);
  assert.deepEqual((await cold.read(hit.entry, 150001, 2))?.lines, ["hit", ""]);
});

const callbacks = { onNewMessage() {}, onMessageDone() {}, onStreamEvent() {} };

void test("main text search handles missing event content in legacy multipart messages", async (t) => {
  const { state, db, w } = fixture(t);
  const m = msg(0, 600000);
  m.content = "needle".padEnd(5000, "x");
  Reflect.deleteProperty(m.events![0], "content");
  w.messages.push(m);
  for (let i = 1; i <= 40; i++) w.messages.push(msg(i));
  new Store(state).save(w);
  db.exec("DELETE FROM history_catalog; DELETE FROM history_progress");
  const cold = new Store(state);
  const history = new History(cold, cold.restore(new Map(), callbacks));
  assert.equal((await history.sidebar("needle")).length, 1);
  assert.equal(cold.catalog.ready(w.id), false);
  assert.equal((await history.sidebar("needle")).length, 1);
  assert.equal(cold.catalog.ready(w.id), true);
});

void test("backfill never certifies a record missing its first fragment", (t) => {
  const { state, db, w } = fixture(t);
  w.messages.push(msg(0), msg(1, 600000), msg(2));
  new Store(state).save(w);
  db.exec(
    "DELETE FROM history_catalog; DELETE FROM history_progress; DELETE FROM history WHERE position=1 AND part=0",
  );
  const cold = new Store(state);
  assert.throws(() => cold.backfill(w.id), /Missing history fragment/);
  assert.equal(cold.catalog.ready(w.id), false);
  assert.equal(db.prepare("SELECT count(*) AS n FROM history_catalog").get()!.n, 0);
  assert.throws(() => cold.restore(new Map(), callbacks), /Missing history fragment/);
});

void test("cold recovery rejects missing first fragments of indexed tails and workspace metadata", (t) => {
  const { state, db, w } = fixture(t);
  w.name = "x".repeat(600000);
  w.messages.push(msg(0), msg(1, 600000));
  new Store(state).save(w);
  db.exec("DELETE FROM history WHERE position=1 AND part=0");
  const cold = new Store(state);
  assert.throws(() => cold.page(w.id), /Missing history fragment/);
  assert.throws(() => cold.restore(new Map(), callbacks), /Missing history fragment/);
  db.exec("DELETE FROM history WHERE position=1 OR (position=-1 AND part=0)");
  assert.throws(() => new Store(state).restore(new Map(), callbacks), /Missing history fragment/);
});

void test("catalog cold start and id lookup skip unrelated fragmented records", (t) => {
  const { state, w, stats } = fixture(t);
  const store = new Store(state);
  for (let i = 0; i < 10; i++) w.messages.push(msg(i, 600000));
  store.save(w);
  const cold = new Store(state);
  cold.restore(new Map(), callbacks);
  assert.equal(stats.parts, 1);
  assert.equal(cold.message("w", "m0")?.content, "text 0");
  assert.equal(cold.message("w", "missing"), undefined);
  assert.equal(stats.parts, 3);
  assert.deepEqual(
    [...cold.mainMessages("w")].map((m) => m.id),
    Array.from({ length: 10 }, (_, i) => "m" + (9 - i)),
  );
  assert.equal(stats.parts, 3);
});

void test("legacy backfill is bounded, restartable and preserves holes and later writes", (t) => {
  const { state, db, w } = fixture(t);
  db.exec(
    "CREATE TABLE history(workspace TEXT NOT NULL,position INTEGER NOT NULL,part INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(workspace,position,part))",
  );
  const ins = db.prepare("INSERT INTO history VALUES('w',?,?,?)");
  const meta = w.getState();
  delete meta.messages;
  ins.run(-1, 0, Buffer.from(JSON.stringify(meta)));
  for (let i = 0; i < 150; i++) if (i !== 40) ins.run(i, 0, Buffer.from(JSON.stringify(msg(i))));
  const count = () => Number(db.prepare("SELECT COUNT(*) AS n FROM history_catalog").get()!.n);
  const store = new Store(state);
  const restored = store.restore(new Map(), callbacks).get("w")!;
  assert.ok(count() > 0 && count() <= 32);
  assert.equal(store.message("w", "m140")?.content, "text 140");
  restored.messages.push(msg(150));
  store.save(restored);
  const cold = new Store(state);
  const previous = count();
  const page = cold.page("w", 17, 2);
  assert.deepEqual(
    page.messages.map((m) => m.id),
    ["m49", "m50", "m51", "m52", "m53"],
  );
  assert.ok(count() > previous && count() <= previous + 32);
  for (let n = 0; n < 10 && !cold.backfill("w"); n++) {}
  assert.equal(count(), 150);
  assert.deepEqual(cold.page("w", 17, 2), page);
  assert.equal(cold.message("w", "m40"), undefined);
  assert.equal(cold.message("w", "m150")?.content, "text 150");
});

void test("a streaming tail changes only the last fragment and stale handles fail closed", async (t) => {
  const { state, w, stats, db } = fixture(t);
  const store = new Store(state);
  const m = msg(0, 1100000);
  m.status = "streaming";
  w.messages.push(m);
  store.save(w);
  const history = new History(store, new Map([[w.id, w]]));
  await history.sidebar("text");
  const count = () => Number(db.prepare("SELECT COUNT(*) AS n FROM history_refs").get()!.n);
  assert.equal(count(), 0);
  const {
    hits: [old],
  } = await history.search({ terms: ["xxxxx"], limit: 1 });
  assert.equal(count(), 2);
  const writes = stats.writes;
  const derived = stats.catalog;
  m.events![0].toolResult += "tail";
  w.touch(["m0"]);
  store.save(w);
  assert.equal(stats.writes - writes, 1);
  assert.equal(stats.catalog, derived);
  assert.equal(await history.read(old.entry, 1, 1), null);
  assert.deepEqual((await history.read(old.call!.entry, 1, 1))?.lines, ["Read"]);
  store.delete(w.id);
  assert.equal(count(), 0);
  assert.equal(await history.read(old.call!.entry, 1, 1), null);
});

void test("save and delete callbacks observe the final indexed state and roll back together", (t) => {
  const { state, db, w } = fixture(t);
  const store = new Store(state);
  db.exec("CREATE TABLE checkpoint (step INTEGER)");
  const seen = () =>
    db
      .prepare("SELECT step FROM checkpoint ORDER BY step")
      .all()
      .map((row) => Number(row.step));
  const ids = () =>
    db
      .prepare("SELECT message FROM history_catalog ORDER BY position")
      .all()
      .map((row) => row.message);
  const note = (step: number) => db.prepare("INSERT INTO checkpoint VALUES (?)").run(step);
  w.messages.push(msg(0), msg(1));
  store.save(w, () => {
    assert.deepEqual(ids(), ["m0", "m1"]);
    note(1);
  });
  store.save(w, () => note(2));
  w.messages.shift();
  w.messages.push(msg(2));
  let observed: unknown;
  assert.throws(
    () =>
      store.save(w, () => {
        observed = ids();
        note(3);
        throw Error("rollback");
      }),
    /persist/,
  );
  assert.deepEqual(observed, ["m1", "m2"]);
  assert.deepEqual(ids(), ["m0", "m1"]);
  assert.deepEqual(seen(), [1, 2]);
  const cold = new Store(state);
  assert.throws(
    () =>
      cold.delete(w.id, () => {
        assert.deepEqual(ids(), []);
        note(4);
        throw Error("rollback");
      }),
    /rollback/,
  );
  assert.deepEqual(ids(), ["m0", "m1"]);
  assert.deepEqual(seen(), [1, 2]);
  assert.equal(cold.message(w.id, "m0")?.content, "text 0");
  cold.delete(w.id, () => note(5));
  assert.deepEqual(seen(), [1, 2, 5]);
  assert.deepEqual(ids(), []);
});

void test("a failed backfill batch can be retried without skipping any legacy row", (t) => {
  const { state, db, w } = fixture(t);
  const store = new Store(state);
  for (let i = 0; i < 35; i++) w.messages.push(msg(i));
  store.save(w);
  db.exec(
    "DELETE FROM history_catalog; DELETE FROM history_progress; CREATE TRIGGER fail_index BEFORE INSERT ON history_catalog WHEN NEW.position=5 BEGIN SELECT RAISE(ABORT,'unavailable'); END",
  );
  assert.throws(() => store.backfill(w.id), /unavailable/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM history_catalog").get()!.n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM history_progress").get()!.n, 0);
  db.exec("DROP TRIGGER fail_index");
  assert.equal(store.backfill(w.id), false);
  assert.equal(new Store(state).backfill(w.id), true);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM history_catalog").get()!.n, 35);
});
