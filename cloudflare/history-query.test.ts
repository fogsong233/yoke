import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionRow } from "../service/src/workspace/history-index";
import type { Message, Workspace } from "../service/src/workspace/workspace";
import type { Store } from "./store";
import { History } from "./history";

const visible: SessionRow = {
  id: "one",
  name: "Test 'A'",
  cwd: "/",
  project: "Demo",
  role: "worker",
  created_at: 1,
  last_active: 8,
  archived_at: null,
};
const second = { ...visible, id: "two", name: "Other", last_active: 20 };
function fixture() {
  const reads: string[] = [];
  const data: Message[] = Array.from({ length: 6 }, (_, i) => ({
    id: "m" + i,
    agentId: null,
    kind: "user",
    timestamp: i,
    status: "done",
    content: i === 0 ? "before\nHello 猫42\nafter" : "plain",
  }));
  data[1].events = [
    { kind: "tool_use", content: "file", toolName: "Read", toolResult: "result", durationMs: 13 },
  ];
  const store = {
    *messages(id: string) {
      reads.push(id);
      assert.equal(id, "one");
      yield* data;
    },
    catalog: {
      remember() {
        throw Error("unexpected write");
      },
    },
  } as unknown as Store;
  const h = new History(store, new Map(["one", "two"].map((id) => [id, { id } as Workspace])));
  return {
    reads,
    data,
    h,
    sql: (query: string, scope = [visible], limit = 200) => h.sql(query, scope, limit),
  };
}
void test("hosted SELECT is scoped by supplied sessions, never by SQL", async () => {
  const { sql, reads } = fixture();
  assert.deepEqual((await sql("SELECT count(*) AS n FROM entries", [])).rows, [{ n: 0 }]);
  assert.deepEqual((await sql("SELECT id FROM sessions WHERE id='two'")).rows, []);
  assert.deepEqual(
    (
      await sql(
        "SELECT id, name FROM sessions WHERE archived_at IS NULL ORDER BY last_active DESC LIMIT 1;",
        [visible, second],
      )
    ).rows,
    [{ id: "two", name: "Other" }],
  );
  assert.deepEqual((await sql("SELECT * FROM sessions WHERE name = 'Test ''A'''")).rows, [visible]);
  assert.deepEqual((await sql("SELECT id FROM sessions", [{ ...visible, id: "gone" }])).rows, []);
  assert.deepEqual(reads, []);
  assert.deepEqual((await sql("SELECT count(*) AS n FROM messages WHERE session='two'")).rows, [
    { n: 0 },
  ]);
  assert.deepEqual(
    (
      await sql("SELECT kind, count(*) AS n FROM entries GROUP BY kind ORDER BY n DESC, kind ASC", [
        visible,
        visible,
      ])
    ).rows,
    [
      { kind: "said", n: 6 },
      { kind: "tool_call", n: 1 },
      { kind: "tool_output", n: 1 },
    ],
  );
  assert.deepEqual(
    (
      await sql(
        "select min(ts) as first, max(ts) as last, count(distinct session) as sessions, sum(duration_ms) as total, avg(duration_ms) as mean from entries where ts >= 1 AND ts < 4",
      )
    ).rows,
    [{ first: 1, last: 3, sessions: 1, total: 13, mean: 13 }],
  );
  assert.ok(reads.every((id) => id === "one"));
});
void test("hosted listing, nulls and output limits", async () => {
  const { sql } = fixture();
  const result = await sql(
    "SELECT id FROM messages ORDER BY ts DESC LIMIT 4 OFFSET 1",
    [visible],
    2,
  );
  assert.deepEqual(result, {
    columns: ["id"],
    rows: [{ id: "m4" }, { id: "m3" }],
    truncated: true,
  });
  assert.deepEqual(
    (await sql("SELECT count(tool) as n, min(tool) AS label FROM entries WHERE kind='said'")).rows,
    [{ n: 0, label: null }],
  );
  assert.deepEqual(
    (await sql("SELECT tool, text FROM entries WHERE tool IS NOT NULL AND kind='tool_output'"))
      .rows,
    [{ tool: "Read", text: "result" }],
  );
  assert.deepEqual((await sql("SELECT id FROM messages LIMIT 0")).rows, []);
});
void test("unsupported expressions, hidden fields and writes fail before reading data", async () => {
  const { sql, reads } = fixture();
  for (const query of [
    "PRAGMA table_info(history)",
    "DELETE FROM entries",
    "SELECT id FROM history",
    "SELECT * FROM sqlite_master",
    "SELECT body FROM messages",
    "select id from main.sessions",
    "SELECT id FROM entries; DELETE FROM history",
    "SELECT (select 1) FROM entries",
    "select text from entries union select data from history",
    "select id from messages join sessions",
    "select id from entries -- hi",
    "select id from entries where id=1 or 1=1",
    "select id from entries where text='bad",
    "select constructor from messages",
    "select id AS __proto__ from entries",
    "select random() from sessions",
    "select kind,count(*) from entries",
    "select count(*) from entries limit -1",
    "select " + "a".repeat(5000) + " from entries",
  ])
    await assert.rejects(sql(query), /SELECT|query/i, query);
  assert.deepEqual(reads, []);
});
void test("hosted RE2 line matching respects scope, literals and budgets", async () => {
  const { h, data } = fixture();
  const search = (regex: string, caseSensitive = false) =>
    h.search(
      { regex, caseSensitive, terms: ["before"], limit: 2, context: 1, sessions: ["one"] },
      false,
    );
  const { hits } = await search("^hello (猫|dog)\\d+$");
  assert.deepEqual(
    hits.map((hit) => hit.message),
    ["m0"],
  );
  assert.deepEqual(
    hits[0].lines.map((l) => [l.n, l.match]),
    [
      [1, true],
      [2, true],
      [3, false],
    ],
  );
  assert.equal((await search("^hello", true)).hits.length, 0);
  for (const pattern of ["(", "(.)\\1", "(?=x)", "a".repeat(500), "(x{999}){999}"])
    await assert.rejects(search(pattern), /pattern|regex|RE2/i);
  data[0].content = "before\n" + "a".repeat(120000) + "!";
  assert.equal((await search("^(a+)+$")).hits.length, 0);
  data[0].content = "before" + "z".repeat(5000000);
  await assert.rejects(search("z"), /budget/i);
});

void test("hosted query rejects oversized groups, output and scans without partial counts", async () => {
  const { sql, data } = fixture();
  data[0].content = "x".repeat(550000);
  await assert.rejects(sql("select text as a, text as b from entries"), /budget/);
  await assert.rejects(sql("select count(*) from entries group by text"), /budget/);
  data.push(...Array<Message>(35).fill(data[0]));
  await assert.rejects(sql("select count(*) from messages"), /budget/);
  assert.deepEqual((await sql("select id from messages limit 1")).rows, [{ id: "m0" }]);
});

void test("session filters intersect the scope before opening streams and ORDER BY can use aggregate expressions", async () => {
  const { sql, reads } = fixture();
  const statement =
    "SELECT kind, COUNT(*) AS n FROM entries WHERE session='one' GROUP BY kind ORDER BY COUNT(*) DESC, 1 LIMIT 1";
  assert.deepEqual((await sql(statement, [second, visible])).rows, [{ kind: "said", n: 6 }]);
  assert.deepEqual((await sql(statement, [second])).rows, []);
  assert.deepEqual(reads, ["one"]);
});
