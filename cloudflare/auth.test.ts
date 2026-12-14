import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type {
  DurableObjectState,
  Fetcher,
  Request as WorkerRequest,
  WebSocket as WorkerSocket,
} from "@cloudflare/workers-types";
import { browserAccess, BrowserSessions, SESSION_HEADER, SESSION_PATH } from "./auth";

const origin = "https://panel.example";
const secret = () => randomBytes(32).toString("base64url");
const req = (path: string, init?: RequestInit) =>
  new Request(origin + path, init) as unknown as WorkerRequest;

function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let alarm: number | undefined;
  const tags = new Map<WorkerSocket, string[]>();
  const closed = new Set<WorkerSocket>();
  const state = {
    storage: {
      sql: {
        exec(sql: string, ...args: SQLInputValue[]) {
          const stmt = db.prepare(sql);
          return stmt.columns().length ? stmt.all(...args) : stmt.run(...args);
        },
      },
      setAlarm(at: number) {
        alarm = at;
        return Promise.resolve();
      },
      deleteAlarm() {
        alarm = undefined;
        return Promise.resolve();
      },
    },
    getTags: (s: WorkerSocket) => tags.get(s),
    getWebSockets: (id: string) => [...tags.keys()].filter((s) => tags.get(s)?.includes(id)),
  } as unknown as DurableObjectState;
  let key = secret();
  const restore = () => new BrowserSessions(state, key, (s) => closed.add(s));
  let sessions = restore();
  const center = {
    fetch(url: string, init: RequestInit) {
      const r = new Request(url, init);
      assert.equal(new URL(r.url).pathname, SESSION_PATH);
      assert.equal(new URL(r.url).search, "");
      assert.deepEqual([...r.headers.keys()], [SESSION_HEADER]);
      assert.equal(r.body, null);
      return sessions.handle(r as unknown as WorkerRequest);
    },
  } as unknown as Pick<Fetcher, "fetch">;
  const access = (path: string, init?: RequestInit) => browserAccess(req(path, init), key, center);
  const response = async (path: string, init?: RequestInit) => {
    const out = await access(path, init);
    assert.ok(typeof out !== "string");
    return out;
  };
  async function login(previous?: string) {
    const res = await response("/login", {
      method: "POST",
      headers: { origin, ...(previous && { cookie: previous }) },
      body: new URLSearchParams({ password: key }),
    });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), "/");
    const issued = res.headers.get("set-cookie")!;
    assert.match(
      issued,
      /^__Host-agent_team_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800; Secure$/,
    );
    const cookie = issued.split(";")[0];
    const id = await access("/", { headers: { cookie } });
    assert.ok(typeof id === "string" && id.length > 0);
    return { id, cookie };
  }
  function socket(id?: string) {
    const labels = sessions.tags(req("/", { headers: id ? { [SESSION_HEADER]: id } : {} }));
    assert.ok(labels);
    const mock = {
      readyState: 1,
      close(code: number) {
        assert.equal(code, 1008);
        assert.ok(closed.has(s));
        this.readyState = 3;
      },
    };
    const s = mock as unknown as WorkerSocket;
    tags.set(s, labels);
    return s;
  }
  return {
    access,
    response,
    login,
    socket,
    db,
    key,
    tags,
    closed,
    alarm: () => alarm,
    auth: () => sessions,
    wake(rotate = false) {
      if (rotate) key = secret();
      sessions = restore();
    },
  };
}

void test("only HTML navigation redirects to login; Basic keeps the original WebSocket tag", async (t) => {
  const f = fixture(t);
  const html = { accept: "text/html,application/xhtml+xml" };
  const nav = await f.response("/", { headers: html });
  assert.equal(nav.status, 303);
  assert.equal(nav.headers.get("location"), "/login");
  assert.equal(nav.headers.has("www-authenticate"), false);
  const form = await f.response("/login");
  assert.match(form.headers.get("cache-control")!, /no-store/);
  assert.match(form.headers.get("content-security-policy")!, /form-action 'self'/);
  assert.match(await form.text(), /method="post" action="\/login"/);
  assert.equal((await f.response("/api/file", { headers: html })).status, 401);
  assert.equal((await f.response("/", { headers: { ...html, upgrade: "websocket" } })).status, 401);
  assert.equal((await f.response("/", { method: "HEAD", headers: html })).status, 401);
  assert.match((await f.response("/")).headers.get("www-authenticate")!, /^Basic /);
  const authorization = "Basic " + Buffer.from("panel:" + f.key).toString("base64");
  assert.equal(await f.access("/", { headers: { authorization } }), "");
  const socket = f.socket();
  assert.deepEqual(f.tags.get(socket), [
    createHmac("sha256", f.key).update("agent-team/browser/v1").digest("hex"),
  ]);
  f.wake();
  assert.ok(f.auth().allow(socket));
  f.wake(true);
  assert.equal(f.auth().allow(socket), false);
});

void test("requires small same-origin form posts and rejects credentials in URLs or forged headers", async (t) => {
  const f = fixture(t);
  const post = { method: "POST", body: new URLSearchParams({ password: f.key }) };
  for (const path of ["/login", "/logout"]) {
    assert.equal((await f.response(path, post)).status, 403);
    assert.equal(
      (await f.response(path, { ...post, headers: { origin: origin + ".invalid" } })).status,
      403,
    );
    assert.equal(
      (await f.response(path, { ...post, headers: { origin, "sec-fetch-site": "cross-site" } }))
        .status,
      403,
    );
  }
  for (const path of ["/?token=x", "/login?password=x", "/api/file?access_token=x", SESSION_PATH])
    assert.equal((await f.response(path)).status, 400);
  assert.equal(
    (await f.response("/login", { ...post, headers: { origin }, body: "password=text" })).status,
    415,
  );
  assert.equal(
    (
      await f.response("/login", {
        ...post,
        headers: { origin },
        body: new URLSearchParams({ password: "x".repeat(9000) }),
      })
    ).status,
    413,
  );
  const bad = await f.response("/login", {
    ...post,
    headers: { origin },
    body: new URLSearchParams({ password: "fake-value" }),
  });
  assert.equal(bad.status, 401);
  assert.equal(bad.headers.has("set-cookie"), false);
  assert.doesNotMatch(await bad.text(), /fake-value/);
  const { id } = await f.login();
  assert.equal((await f.response("/", { headers: { [SESSION_HEADER]: id } })).status, 401);
});

void test("only verifiers persist; logout revokes all tabs of one session across hibernation", async (t) => {
  const f = fixture(t);
  const { cookie, id } = await f.login();
  const other = await f.login();
  assert.notEqual(id, other.id);
  const a = f.socket(id),
    b = f.socket(id),
    c = f.socket(other.id);
  const rows = f.db.prepare("SELECT * FROM browser_sessions").all();
  assert.equal(rows.length, 2);
  assert.deepEqual(Object.keys(rows[0]), ["digest", "expires"]);
  for (const value of [f.key, cookie.split("=")[1]]) {
    assert.equal(JSON.stringify(rows).includes(value), false);
    assert.equal(JSON.stringify(f.tags.get(a)).includes(value), false);
  }
  f.wake();
  assert.equal(await f.access("/api/settings", { headers: { cookie } }), id);
  assert.equal((await f.response("/logout", { headers: { cookie } })).status, 200);
  assert.ok(f.auth().allow(a));
  const out = await f.response("/logout", { method: "POST", headers: { cookie, origin } });
  assert.equal(out.status, 303);
  assert.equal(out.headers.get("location"), "/login");
  assert.match(out.headers.get("set-cookie")!, /Max-Age=0/);
  assert.deepEqual(f.closed, new Set([a, b]));
  assert.equal(f.auth().tags(req("/", { headers: { [SESSION_HEADER]: id } })), null);
  f.wake();
  assert.equal((await f.response("/", { headers: { cookie } })).status, 401);
  assert.ok(f.auth().allow(c));
  f.wake(true);
  assert.equal((await f.response("/", { headers: { cookie: other.cookie } })).status, 401);
  assert.equal(f.auth().allow(c), false);
});

void test("a new login replaces the existing browser session and retires its socket", async (t) => {
  const f = fixture(t);
  const previous = await f.login();
  const socket = f.socket(previous.id);
  const fresh = await f.login(previous.cookie);
  assert.notEqual(previous.id, fresh.id);
  assert.equal(socket.readyState, 3);
  f.wake();
  assert.equal((await f.response("/", { headers: { cookie: previous.cookie } })).status, 401);
  assert.equal(await f.access("/", { headers: { cookie: fresh.cookie } }), fresh.id);
});

void test("server deadlines gate traffic before the alarm and expire sleeping sockets in order", async (t) => {
  const start = 1700000000000;
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const f = fixture(t);
  const first = await f.login();
  const deadline = start + 28800000;
  assert.equal(f.alarm(), deadline);
  const waiting = f.socket(first.id),
    sending = f.socket(first.id);
  t.mock.timers.tick(1234);
  const second = f.socket((await f.login()).id);
  assert.equal(f.alarm(), deadline);
  t.mock.timers.setTime(deadline);
  f.wake();
  assert.equal(f.auth().allow(sending), false);
  assert.equal((await f.response("/", { headers: { cookie: first.cookie } })).status, 401);
  await f.auth().alarm();
  assert.equal(f.alarm(), deadline + 1234);
  assert.equal(waiting.readyState, 3);
  assert.ok(f.auth().allow(second));
  t.mock.timers.tick(1234);
  await f.auth().alarm();
  assert.equal(second.readyState, 3);
  assert.equal(f.alarm(), undefined);
  assert.equal(f.db.prepare("SELECT * FROM browser_sessions").all().length, 0);
});
