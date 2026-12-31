import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { backup, DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { DurableObjectState, WebSocket } from "@cloudflare/workers-types";
import { RemoteHost } from "../core/remote";
import { Workspace, type Message } from "../core/workspace/workspace";
import { ProjectData } from "./project-store";
import { History } from "./history";
import { Panel } from "./panel";
import { Store } from "./store";

const cb = { onNewMessage() {}, onMessageDone() {}, onStreamEvent() {} };
function fixture(t: TestContext, path = ":memory:") {
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  const reads = { parts: 0, bytes: 0 };
  const state = {
    storage: {
      sql: {
        exec(sql: string, ...args: SQLInputValue[]) {
          const stmt = db.prepare(sql);
          if (!stmt.columns().length) return stmt.run(...args);
          return {
            toArray() {
              return Array.from(this);
            },
            *[Symbol.iterator]() {
              for (const row of stmt.iterate(...args)) {
                if (row.data instanceof Uint8Array) {
                  reads.parts++;
                  reads.bytes += row.data.byteLength;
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
  const host = new RemoteHost("a", "A", undefined, () => {});
  const hosts = new Map([["a", host]]);
  const w = new Workspace("w", "Demo", "Demo", "a", "/tmp", hosts, cb);
  return { db, state, hosts, w, reads };
}
function msg(i: number, extra: Partial<Message> = {}): Message {
  return {
    id: "q" + i,
    timestamp: i,
    kind: "user",
    agentId: null,
    status: "done",
    content: "msg " + i,
    ...extra,
  };
}
function connect(panel: Panel) {
  let frame: Record<string, unknown> = {};
  const socket = {
    readyState: 1,
    send(s: string) {
      frame = JSON.parse(s) as Record<string, unknown>;
    },
  } as unknown as WebSocket;
  panel.connect(socket);
  return (type: string, args: object = {}) => {
    void panel.receive(socket, JSON.stringify({ type, workspaceId: "w", ...args }));
    return frame;
  };
}

void test("a closing tab cannot suppress a broadcast to another tab or fail its request", async (t) => {
  const { state, hosts, w } = fixture(t);
  const store = new Store(state);
  w.unseen = 2;
  store.save(w);
  const panel = new Panel(hosts, store);
  let attempts = 0;
  const bad = {
    readyState: 1,
    send() {
      if (++attempts > 1) throw Error("socket closing");
    },
    close() {
      throw Error("already closed");
    },
  } as unknown as WebSocket;
  const seen: string[] = [];
  const good = {
    readyState: 1,
    send(s: string) {
      seen.push((JSON.parse(s) as { type: string }).type);
    },
  } as unknown as WebSocket;
  panel.connect(bad);
  panel.connect(good);
  const mark = JSON.stringify({ type: "mark_seen", workspaceId: w.id });
  await panel.receive(good, mark);
  await panel.receive(bad, mark);
  await panel.receive(good, mark);
  assert.deepEqual(seen, ["init", "workspace_seen", "workspace_seen"]);
  assert.equal(attempts, 2);
  assert.equal(new Store(state).restore(hosts, cb).get(w.id)?.unseen, 0);
});

void test("search advances past a thousand results without repeating a page", async (t) => {
  const { state, w } = fixture(t);
  const store = new Store(state);
  for (let i = 0; i < 1003; i++) w.messages.push(msg(i));
  store.save(w);
  const history = new History(store, new Map([[w.id, w]]));
  for (const offset of [1000, 1001, 1002]) {
    const { hits, more } = await history.search({ terms: ["msg"], limit: 1, offset });
    assert.deepEqual(
      hits.map((h) => h.message),
      ["q" + (1002 - offset)],
    );
    assert.equal(more, offset < 1002);
  }
});

void test("a streaming entry handle cannot change from the output to its tool call", async (t) => {
  const { state, w } = fixture(t);
  const store = new Store(state);
  const m = msg(1, {
    kind: "agent",
    status: "streaming",
    content: "",
    events: [{ kind: "tool_use", toolName: "Read", content: "file", toolResult: "contents" }],
  });
  w.messages.push(m);
  store.save(w);
  const history = new History(store, new Map([[w.id, w]]));
  const { hits } = await history.search({ terms: ["contents"], limit: 1 });
  assert.equal(hits[0].kind, "tool_output");
  m.content = "reply";
  store.save(w);
  const result = await history.read(hits[0].entry, 1, 1);
  assert.deepEqual(result?.lines, ["contents"]);
  assert.equal(result?.kind, "tool_output");
});

void test("acknowledged board and note writes are durable and failed writes abort", async (t) => {
  const { state, db } = fixture(t);
  const store = new Store(state);
  const data = new ProjectData(store);
  const project = data.create("Team", "/project");
  data.save(project);
  const { id } = project;
  data.board(id).write({
    id: "test/cloud",
    area: "test",
    title: "Example",
    goal: "Keep",
    status: "active",
    priority: "normal",
    dependsOn: [],
    tasks: [],
    decisions: [],
    sessions: [],
    updatedAt: Date.now(),
  });
  await data.notes(id, true).handler({ file: "private.md", content: "keep" });
  const restored = new ProjectData(store);
  assert.equal(restored.board(id).get("test/cloud")?.title, "Example");
  assert.equal(restored.note(id, "notes/private.md")?.kind, "text");
  db.exec(
    "CREATE TRIGGER refuse_project BEFORE INSERT ON projects_data BEGIN SELECT RAISE(ABORT, 'disk full'); END",
  );
  await assert.rejects(
    restored.notes(id, true).handler({ file: "private.md", content: "lost" }),
    /persist/,
  );
  assert.deepEqual(restored.note(id, "notes/private.md"), {
    kind: "text",
    path: "notes/private.md",
    content: "keep",
    truncated: false,
  });
});

void test("cold start skips completed bodies and SQLite pages include all boundary ties", (t) => {
  const { state, hosts, w, reads } = fixture(t);
  const original = new Store(state);
  for (let i = 0; i < 10000; i++)
    w.messages.push(msg(i, { timestamp: Math.floor(i / 3), content: String(i).padEnd(4096, "a") }));
  original.save(w);
  const store = new Store(state);
  const ask = connect(new Panel(hosts, store));
  assert.equal(reads.parts, 1);
  const first = ask("load_messages", { limit: 2, includeAgents: true });
  assert.ok(Array.isArray(first.agents));
  assert.equal(first.hasMore, true);
  assert.deepEqual(
    (first.messages as Message[]).map((m) => m.id),
    ["q9998", "q9999"],
  );
  assert.equal(reads.parts, 3);
  const second = ask("load_messages", { before: 3332, limit: 2, includeAgents: true });
  assert.equal(second.agents, undefined);
  assert.deepEqual(
    (second.messages as Message[]).map((m) => m.id),
    ["q9994", "q9995", "q9996", "q9997", "q9998"],
  );
  assert.equal(second.before, 3332);
  assert.equal(reads.parts, 8);
  assert.deepEqual(
    store.page("w", 0, 1).messages.map((m) => m.id),
    ["q0", "q1", "q2"],
  );
  assert.equal(store.page("w", 0, 1).hasMore, false);
  const stats = store.capacity();
  assert.equal(stats.messages, 10000);
  assert.equal(stats.parts, 10000);
  assert.ok(stats.bytes > 40960000);
});

void test("interrupted streams, uncertain steers and queued cancellations leave cold neighbours intact", async (t) => {
  const { state, hosts, w } = fixture(t);
  const host = hosts.get("a")!;
  Object.defineProperty(host, "connected", { value: true, configurable: true });
  const agent = w.addAgent("A", "gpt-6-astra", "", "", { backend: "codex" });
  Reflect.deleteProperty(host, "connected");
  w.messages = [];
  const queue = { queuedFor: agent.id, queuedPrompt: "original", status: "queued" as const };
  w.messages.push(
    msg(0, { ...queue, steering: true }),
    msg(1, queue),
    msg(2, { status: "streaming", kind: "agent", agentId: agent.id }),
    msg(3, queue),
    msg(4, { ...queue, queuedFor: "deleted" }),
  );
  for (let i = 5; i < 200; i++) w.messages.push(msg(i));
  new Store(state).save(w);
  const store = new Store(state);
  const loaded = store.restore(hosts, cb).get("w")!;
  assert.equal(store.recoveredInterrupted, true);
  assert.equal(loaded.messages.filter((m) => m.status === "queued").length, 2);
  assert.ok(loaded.messages.length < 10);
  assert.equal(store.message("w", "q0")!.status, "error");
  assert.match(store.message("w", "q2")!.content, /Verify the result/);
  assert.equal(store.message("w", "q4"), undefined);
  assert.ok(loaded.cancelQueued("q1"));
  await loaded.sendMessage("offline");
  store.save(loaded);
  const restored = new Store(state);
  const again = restored.restore(hosts, cb).get("w")!;
  assert.equal(restored.recoveredInterrupted, false);
  assert.deepEqual(
    again.messages.filter((m) => m.status === "queued").map((m) => m.queuedPrompt),
    ["original", "offline"],
  );
  assert.equal(restored.message("w", "q1"), undefined);
  assert.equal(restored.message("w", "q5")!.content, "msg 5");
  assert.equal(restored.message("w", "q2")!.content.match(/Verify the result/g)?.length, 1);
  assert.deepEqual(
    [...restored.messages("w", { newestFirst: true, offset: 1, limit: 2 })].map((m) => m.id),
    ["q199", "q198"],
  );
  assert.equal([...restored.messages("w")].length, 199);
  restored.delete("w");
  assert.equal(restored.capacity().messages, 0);
  assert.equal(restored.message("w", "q5"), undefined);
});

void test("multipart completed history loads summaries, nested details and individual messages on demand", (t) => {
  const { state, hosts, w } = fixture(t);
  const body = "中".repeat(430000);
  const tool = {
    kind: "tool_use" as const,
    content: "**test**",
    toolName: "test",
    toolResult: body,
  };
  const nested = {
    kind: "subagent_start" as const,
    content: "",
    subagent: { taskId: "task", description: "test", events: [tool] },
  };
  w.messages.push(msg(1, { kind: "agent", events: [tool, nested] }), msg(2));
  new Store(state).save(w);
  const store = new Store(state);
  const ask = connect(new Panel(hosts, store));
  const page = ask("load_messages");
  assert.equal((page.messages as Message[])[0].detail, "summary");
  assert.ok(JSON.stringify(page).length < 2000);
  const details = ask("load_message_details", { messageId: "q1" });
  assert.equal(details.type, "message_details");
  assert.equal((details.events as (typeof tool)[])[0].toolResult, body);
  assert.equal((details.events as (typeof nested)[])[1].subagent.events, undefined);
  const sub = ask("load_subagent_events", { messageId: "q1", taskId: "task" });
  assert.equal((sub.events as (typeof tool)[])[0].toolResult, body);
  assert.ok(store.capacity().parts > 4);
  assert.equal(store.message("w", "q1")!.events![0].toolResult, body);
});

void test("a legacy SQLite backup restores multipart messages and independent workspaces without rewriting cold rows", async (t) => {
  const { state, hosts, w, db } = fixture(t);
  db.exec(
    "CREATE TABLE history(workspace TEXT NOT NULL,position INTEGER NOT NULL,part INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(workspace,position,part))",
  );
  const insert = db.prepare("INSERT INTO history VALUES(?,?,?,?)");
  const meta = w.getState();
  delete meta.messages;
  const chunk = 512 * 1024;
  const long = "验".repeat(400000);
  for (const id of ["alpha", "beta"]) {
    const rows = [{ ...meta, id }, msg(0, { content: id + long }), msg(1, { content: id })];
    for (const [index, row] of rows.entries()) {
      const data = Buffer.from(JSON.stringify(row));
      for (let offset = 0; offset < data.length; offset += chunk)
        insert.run(id, index - 1, offset / chunk, data.subarray(offset, offset + chunk));
    }
  }
  const dir = await mkdtemp(join(tmpdir(), "history-snapshot-"));
  const path = join(dir, "snapshot.sqlite");
  await backup(db, path);
  const original = new Store(state);
  original.restore(hosts, cb);
  original.delete("beta");
  assert.equal(original.message("beta", "q0"), undefined);
  const saved = fixture(t, path);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const restored = new Store(saved.state);
  const readAll = () =>
    saved.db.prepare("SELECT * FROM history ORDER BY workspace,position,part").all();
  const before = readAll();
  const all = restored.restore(saved.hosts, cb);
  assert.deepEqual(readAll(), before);
  assert.equal(all.size, 2);
  assert.equal(restored.message("beta", "q0")!.content, "beta" + long);
  assert.equal(restored.message("alpha", "q0")!.content, "alpha" + long);
  const a = all.get("alpha")!;
  a.messages.push(msg(2));
  restored.save(a);
  assert.deepEqual(
    [...restored.messages("alpha")].map((m) => m.id),
    ["q0", "q1", "q2"],
  );
  assert.deepEqual(
    [...restored.messages("beta")].map((m) => m.id),
    ["q0", "q1"],
  );
  assert.equal(restored.capacity().messages, 5);
  assert.equal(restored.capacity().parts, 9);
  assert.equal(
    restored.capacity().bytes,
    readAll().reduce(
      (n, row) => n + (Number(row.position) < 0 ? 0 : (row.data as Uint8Array).byteLength),
      0,
    ),
  );
});

void test("a busy workspace resolves cold quotes, forwards and current tool output without full reload", async (t) => {
  const { hosts, w, state } = fixture(t);
  const host = hosts.get("a")!;
  Object.defineProperty(host, "connected", { value: true, configurable: true });
  const agent = w.addAgent("A", "gpt-6-astra", "", "", { backend: "codex" });
  Reflect.deleteProperty(host, "connected");
  const from = { role: "lead" as const, name: "lead", workspaceId: "l" };
  w.messages = [
    msg(0, { from }),
    msg(1, { kind: "agent", agentId: agent.id, context: { tokens: 15, window: 90 } }),
  ];
  for (let i = 2; i < 100; i++) w.messages.push(msg(i));
  new Store(state).save(w);
  const store = new Store(state);
  const loaded = store
    .restore(hosts, { ...cb, lookupMessage: (id, key) => store.message(id, key) })
    .get("w")!;
  assert.equal(loaded.messages.length, 0);
  assert.deepEqual(loaded.getInfo(false).agents[0].context, { tokens: 15, window: 90 });
  await loaded.sendMessage("question", agent.id, undefined, {
    messageId: "q0",
    agentId: null,
    content: "quoted",
  });
  await loaded.forwardMessage("q1", agent.id);
  assert.equal(loaded.messages[0].forwardRef?.fromAgent, "Lead");
  assert.equal(loaded.messages[1].forwardRef?.fromAgent, "A");
  const current = msg(100, {
    kind: "agent",
    status: "streaming",
    agentId: agent.id,
    content: "a".repeat(600000),
  });
  loaded.messages.push(current);
  store.save(loaded);
  current.content = "since checkpoint";
  assert.equal(store.page("w", null, 1).messages[0].content, current.content);
  assert.equal(store.message("w", "q100")!.content, current.content);
  assert.equal(store.capacity().parts, 104);
  current.status = "done";
  loaded.touch([current.id]);
  store.save(loaded);
  assert.equal(store.capacity().parts, 103);
  const restored = new Store(state);
  restored.restore(hosts, cb);
  assert.equal(restored.message("w", "q100")!.content, current.content);
  assert.equal(restored.message("w", "q0")!.content, "msg 0");
});

void test("a project worker restores its original task, recent lead messages and delivered replies", (t) => {
  const { hosts, w, state } = fixture(t);
  const host = hosts.get("a")!;
  Object.defineProperty(host, "connected", { value: true, configurable: true });
  const agent = w.addAgent("A", "gpt-6-astra", "", "", { backend: "codex" });
  Reflect.deleteProperty(host, "connected");
  w.projectLink = { role: "worker", projectId: "p" };
  const from = { role: "lead" as const, name: "lead", workspaceId: "l" };
  for (let i = 0; i < 100; i++)
    w.messages.push(msg(i, i % 10 === 0 ? { from } : { kind: "agent", agentId: agent.id }));
  const entry = w.agents.get(agent.id)!;
  entry.input = entry.delivered = { id: "q90", replies: ["q91"] };
  new Store(state).save(w);
  const store = new Store(state);
  const restored = store.restore(hosts, cb).get("w")!;
  assert.deepEqual(
    restored.messages.filter((m) => m.from).map((m) => m.id),
    ["q0", "q50", "q60", "q70", "q80", "q90"],
  );
  assert.equal(restored.lastDelivered()[0].replies[0].id, "q91");
  assert.equal(store.message("w", "q44")!.content, "msg 44");
});

void test("Panel forwards delivery='steer' (default) and delivery='queue', rejects invalid values, and distinguishes queue receipts", async (t) => {
  const { hosts, w, state } = fixture(t);
  const host = hosts.get("a")!;
  Object.defineProperty(host, "connected", { value: true, configurable: true });
  const agent = w.addAgent("Claude", "claude-fable-5", "", "", { backend: "claude" });
  Reflect.deleteProperty(host, "connected");
  const store = new Store(state);
  store.save(w);

  const panel = new Panel(hosts, store);
  const loaded = panel["workspaces"].get("w")!;
  const entry = loaded.agents.get(agent.id)!;
  const session = entry.session;
  assert.ok(session instanceof EventEmitter);
  let running = false;
  const sent: string[] = [];
  let interrupts = 0;
  Object.defineProperty(host, "connected", { value: true, configurable: true });
  Object.defineProperty(entry.session, "isRunning", {
    get: () => running,
    configurable: true,
  });
  Object.defineProperty(entry.session, "nativeSteer", {
    get: () => false,
    configurable: true,
  });
  entry.session.send = (prompt: string) => {
    sent.push(prompt);
    if (prompt === "steer now") session.emit("test:steered");
    running = true;
    return Promise.resolve();
  };
  entry.session.interrupt = () => {
    interrupts++;
    setTimeout(() => {
      running = false;
      session.emit("event", { kind: "result", content: "", interrupted: true });
      session.emit("runState", "idle");
    }, 0);
    return Promise.resolve(true);
  };

  const frames: Array<Record<string, unknown>> = [];
  const socket = {
    readyState: 1,
    send(data: string) {
      frames.push(JSON.parse(data) as Record<string, unknown>);
    },
    close() {},
  } as unknown as WebSocket;

  panel.connect(socket, true);
  await panel.receive(
    socket,
    JSON.stringify({
      type: "send_message",
      workspaceId: "w",
      content: "first",
      clientId: "11111111-1111-4111-8111-111111111111",
    }),
  );
  assert.deepEqual(sent, ["first"]);

  // Explicit delivery="queue" keeps running turn alive.
  await panel.receive(
    socket,
    JSON.stringify({
      type: "send_message",
      workspaceId: "w",
      content: "later",
      delivery: "queue",
      clientId: "22222222-2222-4222-8222-222222222222",
    }),
  );
  assert.equal(interrupts, 0);
  assert.deepEqual(sent, ["first"]);

  // Reusing the queue clientId with default steer fails receipt digest check.
  await panel.receive(
    socket,
    JSON.stringify({
      type: "send_message",
      workspaceId: "w",
      content: "later",
      clientId: "22222222-2222-4222-8222-222222222222",
    }),
  );
  assert.equal(
    frames.some(
      (f) =>
        f.type === "send_ack" &&
        f.clientId === "22222222-2222-4222-8222-222222222222" &&
        f.ok === false,
    ),
    true,
  );

  // Invalid delivery fails validation with send_ack ok:false.
  await panel.receive(
    socket,
    JSON.stringify({
      type: "send_message",
      workspaceId: "w",
      content: "bad",
      delivery: "bogus",
      clientId: "33333333-3333-4333-8333-333333333333",
    }),
  );
  assert.equal(
    frames.some(
      (f) =>
        f.type === "send_ack" &&
        f.clientId === "33333333-3333-4333-8333-333333333333" &&
        f.ok === false,
    ),
    true,
  );
  assert.equal(interrupts, 0);

  // Synchronize on the actual send, independent of event loop congestion.
  const steered = once(session, "test:steered", { signal: AbortSignal.timeout(5000) });
  await panel.receive(
    socket,
    JSON.stringify({
      type: "send_message",
      workspaceId: "w",
      content: "steer now",
      clientId: "44444444-4444-4444-8444-444444444444",
    }),
  );
  await steered;
  assert.equal(interrupts, 1);
  assert.deepEqual(sent, ["first", "steer now"]);
});
