import { localUploads } from "../service/src/server/local/uploads";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { crc32 } from "node:zlib";
import type { DurableObjectState, Request as WorkerRequest } from "@cloudflare/workers-types";
import { RemoteHost } from "../service/src/server/core/remote";
import { Workspace, type MessageImage } from "../service/src/workspace/workspace";
import { Store } from "./store";
import { Uploads } from "./uploads";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1sAAAAASUVORK5CYII=",
  "base64",
);
const mib = 1024 * 1024;
function padded(size: number) {
  const entry = Buffer.alloc(size - png.length, 65);
  entry.writeUInt32BE(entry.length - 12);
  entry.write("tEXtTitle\0", 4);
  entry.writeUInt32BE(crc32(entry.subarray(4, -4)), entry.length - 4);
  return Buffer.concat([png.subarray(0, -12), entry, png.subarray(-12)]);
}

function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  function transaction<T>(action: () => T) {
    db.exec("BEGIN");
    try {
      const result = action();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  const state = {
    storage: {
      sql: {
        exec(sql: string, ...args: SQLInputValue[]) {
          const rows = db.prepare(sql).all(...args);
          return Object.assign(rows, { toArray: () => rows });
        },
      },
      transactionSync: transaction,
    },
  } as unknown as DurableObjectState;
  const uploads = new Uploads(state);
  const post = (bytes: Buffer, mime = "image/png", name = encodeURIComponent("截图 100%.png")) =>
    uploads.handle(
      new Request("https://panel/upload", {
        method: "POST",
        headers: { "Content-Type": mime, "X-Filename": name },
        body: new Uint8Array(bytes),
      }) as unknown as WorkerRequest,
    );
  const save = async (bytes: Buffer = png) => {
    const response = await post(bytes);
    assert.equal(response.status, 200);
    return response.json<MessageImage>();
  };
  const preview = (url: string, method = "GET") =>
    uploads.handle(new Request("https://panel/" + url, { method }) as unknown as WorkerRequest);
  const count = (table: "uploads" | "upload_parts" | "upload_refs") =>
    db.prepare("SELECT COUNT(*) AS n FROM " + table).get()!.n;
  return { db, state, uploads, post, save, preview, transaction, count };
}

void test("multipart preview, immutable upload names and stable receipt digests", async (t) => {
  const { uploads, save, preview, count } = fixture(t);
  const bytes = padded(512 * 1024 + 1);
  const first = await save(bytes);
  assert.equal(first.name, "截图 100%.png");
  assert.match(first.url, /^uploads\/\d+-[a-z0-9]+\.png$/);
  assert.equal(count("upload_parts"), 2);
  const second = await save(bytes);
  assert.notEqual(first.url, second.url);
  for (const item of [first, second]) {
    const resolved = uploads.resolve([{ ...item, path: "C:\\private", sha256: "fake" }])![0];
    assert.equal(resolved.path, "/" + item.url);
    assert.equal(resolved.sha256, createHash("sha256").update(bytes).digest("hex"));
    assert.equal(resolved.name, first.name);
  }
  const file = await preview(first.url);
  assert.equal(file.headers.get("Content-Type"), "image/png");
  assert.equal(file.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(file.headers.get("Cross-Origin-Resource-Policy"), "same-origin");
  assert.match(file.headers.get("Cache-Control")!, /no-store/);
  assert.match(file.headers.get("Content-Security-Policy")!, /sandbox/);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  const head = await preview(first.url, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
});

void test("the stored format follows the submitted bytes after browser conversion", async (t) => {
  const { post, preview } = fixture(t);
  const formats = [
    ["gif", "image/gif", "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="],
    ["webp", "image/webp", "UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=="],
    [
      "jpg",
      "image/jpeg",
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwC/jgD/2Q==",
    ],
  ];
  for (const [ext, mime, data] of formats) {
    const converted = await post(Buffer.from(data, "base64"), mime, "original.png");
    assert.equal(converted.status, 200);
    const result = await converted.json<MessageImage>();
    assert.ok(result.url.endsWith("." + ext));
    assert.equal(result.name, "original.png");
    assert.equal((await preview(result.url)).headers.get("content-type"), mime);
  }
});

void test("rejects forged paths, active content and excessive requests before binding", async (t) => {
  const { uploads, post, save, preview, count } = fixture(t);
  for (const name of ["..%2Fimg.png", "..%5Cx", "%00x", "a%0Ab", "%", "n".repeat(256)])
    assert.equal((await post(png, "image/png", name)).status, 400);
  for (const mime of [
    "image/svg+xml",
    "text/html",
    "image/png",
    "image/gif",
    "image/webp",
    "image/jpeg",
  ])
    assert.equal((await post(Buffer.from("<svg></svg>"), mime)).status, 415);
  assert.equal((await post(png, "image/jpeg")).status, 415);
  assert.equal((await post(padded(5 * mib + 1))).status, 413);
  assert.equal(count("uploads"), 0);
  const first = await save(padded(5 * mib));
  for (const headers of [{ Origin: "https://other" }, { "Sec-Fetch-Site": "cross-site" }]) {
    const foreign = new Request("https://panel/" + first.url, { headers });
    assert.equal((await uploads.handle(foreign as unknown as WorkerRequest)).status, 403);
  }
  assert.equal(count("upload_parts"), 10);
  assert.throws(() => uploads.resolve([first, first]), /8 MiB/);
  assert.throws(() => uploads.resolve(Array.from({ length: 9 }, () => first)), /8 images/);
  assert.throws(() => uploads.resolve([{ ...first, name: "spoofed" }]), /Unknown/);
  for (const url of [
    "../" + first.url,
    "/" + first.url,
    first.url + "?a",
    "file:///image.png",
    "https://panel/" + first.url,
  ])
    assert.throws(() => uploads.resolve([{ ...first, url }]));
  assert.equal((await preview("uploads/not-an-image")).status, 404);
  assert.equal((await preview(first.url, "DELETE")).status, 405);
  const remote = new RemoteHost("a", "A", undefined, () => {});
  uploads.enable(remote);
  assert.throws(() => remote.readUploads!(["/" + first.url]), /Unknown/);
  uploads.bind("w", "m", [first]);
  assert.throws(() => remote.readUploads!(["C:\\uploads\\secret.png"]), /Unknown/);
  assert.throws(() => remote.readUploads!(["/" + first.url, "/" + first.url]), /8 MiB/);
});

void test("binding, queue cancellation and workspace deletion share the history transaction", async (t) => {
  const { uploads, transaction, preview, save, db, state, count } = fixture(t);
  const file = await save();
  const stale = await save();
  transaction(() => {
    uploads.bind("w1", "m", [file, file]);
    uploads.bind("w1", "m", [file]);
    uploads.bind("w1", "m2", [file]);
    uploads.bind("w2", "m", [file]);
  });
  assert.equal(count("upload_refs"), 3);
  db.exec("UPDATE uploads SET expires=1 WHERE expires IS NOT NULL");
  assert.equal((await preview(stale.url)).status, 404);
  assert.throws(() => uploads.resolve([stale]));
  const restored = new Uploads(state);
  assert.equal(count("uploads"), 1);
  assert.equal(count("upload_parts"), 1);
  transaction(() => restored.cancel("w1", "m"));
  assert.equal(count("upload_refs"), 2);
  transaction(() => restored.delete("w1"));
  assert.equal(count("upload_refs"), 1);
  assert.throws(() =>
    transaction(() => {
      restored.delete("w2");
      throw Error("failed to save history");
    }),
  );
  assert.equal((await preview(file.url)).status, 200);
  transaction(() => restored.cancel("w2", "m"));
  assert.equal((await preview(file.url)).status, 404);
  for (const table of ["uploads", "upload_parts", "upload_refs"] as const)
    assert.equal(count(table), 0);
});

function recordDevice(remote: RemoteHost) {
  const calls: unknown[][] = [];
  Object.assign(remote.channel, {
    call(_method: string, payload: { args: unknown[] }) {
      calls.push(payload.args);
      return Promise.resolve(true);
    },
  });
  Object.defineProperty(remote, "connected", { value: true });
  return calls;
}

void test("pasting an attachment prompt never transfers a file to another device", async (t) => {
  const { uploads, save } = fixture(t);
  const image = await save();
  uploads.bind("first-workspace", "original", [image]);
  const remote = new RemoteHost("b", "B", undefined, () => {});
  uploads.enable(remote);
  const calls = recordDevice(remote);
  const w = new Workspace(
    "second-workspace",
    "demo",
    "project",
    "b",
    "/repo",
    new Map([["b", remote]]),
  );
  const agent = w.addAgent("B", "gpt-6-astra", "", "", { backend: "codex" });
  const text = "[User attached image(s). Use the Read tool to view:\n/" + image.url + "]\n\nlook";
  await w.sendMessage(text, agent.id);
  assert.deepEqual(calls[0].slice(0, 2), [text, {}]);
  const session = w.agents.get(agent.id)!.session;
  Object.defineProperties(session, { isRunning: { value: true }, canSteer: { value: true } });
  await w.sendMessage(text, agent.id);
  assert.deepEqual(calls[1], [text, w.messages.at(-1)!.id, {}]);
  await w.sendMessage("real attachment", agent.id, uploads.resolve([image]));
  assert.deepEqual(calls[2][2], { ["/" + image.url]: png.toString("base64") });
});

void test("self-hosted retries restore images from the legacy prompt on disk", async (t) => {
  const dir = join("data", "uploads");
  const remote = new RemoteHost("a", "A", localUploads(dir), () => {});
  const calls = recordDevice(remote);
  const hosts = new Map([["a", remote]]);
  const w = new Workspace("w", "demo", "project", "a", "/repo", hosts);
  const agent = w.addAgent("A", "gpt-6-astra", "", "", { backend: "codex" });
  const file = join(dir, "123-ab.png");
  const read = t.mock.method(fs, "readFileSync", () => png);
  await w.sendMessage("look", agent.id, [{ url: "uploads/123-ab.png", name: "a.png", path: file }]);
  assert.deepEqual(calls[0][1], { [file]: png.toString("base64") });
  w.pauseAgent(agent.id, Date.now() + 60_000, true);
  const state = structuredClone(w.getState());
  assert.ok(!("lastImageUrls" in state.agents[0]));
  const restored = Workspace.fromState(state, hosts);
  assert.ok(restored.retryLast(agent.id));
  assert.deepEqual(calls[1].slice(0, 2), calls[0].slice(0, 2));
  await Promise.resolve();
  await restored.sendMessage(state.agents[0].lastPrompt!, agent.id);
  assert.deepEqual(calls[2][1], {});
  assert.equal(read.mock.callCount(), 2);
});

void test("offline messages deliver the same bytes on send and steer after restore", async (t) => {
  const { uploads, save, state, transaction, db } = fixture(t);
  const remote = new RemoteHost("a", "A", undefined, () => {});
  const w = new Workspace("w", "demo", "project", "a", "/repo", new Map([["a", remote]]));
  Object.defineProperty(remote, "connected", { value: true, configurable: true });
  const agent = w.addAgent("A", "gpt-6-astra", "", "", { backend: "codex" });
  Reflect.deleteProperty(remote, "connected");
  const image = await save();
  await w.sendMessage("read it", agent.id, uploads.resolve([image]));
  const queued = w.messages.at(-1)!;
  assert.equal(queued.status, "queued");
  assert.deepEqual(queued.images, [image]);
  transaction(() => uploads.bind(w.id, queued.id, queued.images));

  const next = new RemoteHost("a", "A", undefined, () => {});
  new Uploads(state).enable(next);
  const reloaded = Workspace.fromState(structuredClone(w.getState()), new Map([["a", next]]));
  const calls = recordDevice(next);
  reloaded.dequeueNext(agent.id);
  const session = reloaded.agents.get(agent.id)!.session;
  await session.steer!(queued.queuedPrompt!, "follow", [image.url]);
  const path = "/" + image.url;
  const files = { [path]: png.toString("base64") };
  assert.deepEqual(calls[0][1], files);
  assert.deepEqual(calls[1][2], files);
  assert.equal(
    calls[0][0],
    "[User attached image(s). Use the Read tool to view:\n" + path + "]\n\nread it",
  );
  reloaded.pauseAgent(agent.id, Date.now() + 60_000, true);
  assert.equal(reloaded.getState().agents[0].lastImageUrls, undefined);
  new Store(state).save(reloaded);
  const restored = new Store(state)
    .restore(new Map([["a", next]]), {
      onStreamEvent() {},
      onNewMessage() {},
      onMessageDone() {},
    })
    .get(w.id)!;
  assert.equal(restored.retryLast(agent.id), true);
  assert.deepEqual(calls[2].slice(0, 2), calls[0].slice(0, 2));
  db.exec("DELETE FROM upload_parts");
  await assert.rejects(session.steer!(queued.queuedPrompt!, "failed", [image.url]), /Damaged/);
  assert.equal(calls.length, 3);
});

void test("failed writes roll back all fragments, quota and damaged data never succeed", async (t) => {
  const { db, post, save, preview, count } = fixture(t);
  db.exec(`CREATE TRIGGER fail_part BEFORE INSERT ON upload_parts
    WHEN NEW.part=1 BEGIN SELECT RAISE(ABORT, 'no space'); END`);
  await assert.rejects(post(padded(mib)), /no space/);
  assert.equal(count("uploads"), 0);
  assert.equal(count("upload_parts"), 0);
  db.exec("DROP TRIGGER fail_part");
  const image = await save();
  db.prepare("UPDATE uploads SET bytes=?").run(256 * mib);
  assert.equal((await post(png)).status, 507);
  assert.equal(count("uploads"), 1);
  db.prepare("UPDATE uploads SET bytes=?").run(png.length);
  db.exec("UPDATE upload_parts SET data=zeroblob(length(data))");
  await assert.rejects(preview(image.url), /Damaged/);
});
