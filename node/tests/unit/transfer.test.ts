import { createHash, randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localEndpoint } from "../../../scripts/device-runtime";
import { TRANSFER_CHUNK, TRANSFER_LIMIT, type TransferRequest } from "yoke-wire/protocol/transfer";
import { expectPrivate } from "../../../server/tests/private-files";
import { currentState, inboxDirectory, legacyState } from "yoke-wire/state-names";

let base: string, root: string;
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "transfer-"));
  root = path.join(base, "workspace");
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(base, "config.toml"), "secret");
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(base, { recursive: true, force: true });
});
const call = (request: TransferRequest) => localEndpoint(base, root)(request);
async function create(name = "report", size = 0, dir = ".") {
  const reply = await call({ op: "create", dir, name, size });
  if (reply.op !== "create") throw Error("Expected create");
  return reply.id;
}
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");

it("honors a legacy inbox receipt and opens it from the current state root", async () => {
  const delivery = randomUUID();
  const legacy = inboxDirectory(delivery, legacyState);
  const current = inboxDirectory(delivery, currentState);
  const id = await create("report", 0, legacy);
  const reply = await call({ op: "commit", id, sha256: digest(Buffer.alloc(0)) });
  expect(reply).toMatchObject({ op: "commit", path: legacy + "/report" });
  expect(fs.existsSync(path.join(root, current, "report"))).toBe(true);
  expect(fs.existsSync(path.join(root, legacyState))).toBe(false);
  const read = await call({ op: "open", path: legacy + "/report" });
  if (read.op !== "open") throw Error("Expected open");
  expect(read.size).toBe(0);
  await call({ op: "cancel", id: read.id });
});

it("writes deliveries into an existing legacy inbox and rejects dual workspace roots", async () => {
  const delivery = randomUUID();
  fs.mkdirSync(path.join(root, legacyState));
  const id = await create("report", 0, inboxDirectory(delivery));
  expect(await call({ op: "commit", id, sha256: digest(Buffer.alloc(0)) })).toMatchObject({
    path: inboxDirectory(delivery, legacyState) + "/report",
  });
  fs.mkdirSync(path.join(root, currentState));
  await expect(create("report", 0, inboxDirectory(randomUUID()))).rejects.toMatchObject({
    code: "invalid_directory",
  });
});

it.each([0, TRANSFER_CHUNK + 17])(
  "round trips %i bytes with a digest and private permissions",
  async (size) => {
    const name = "图 #5.sh";
    const dir = ".yoke/inbox/" + randomUUID();
    const id = await create(name, size, dir);
    const data = randomBytes(size);
    const folder = path.join(root, dir);
    const file = path.join(folder, name);
    for (let offset = 0; offset < size; offset += TRANSFER_CHUNK) {
      const chunk = data.subarray(offset, offset + TRANSFER_CHUNK);
      expect(await call({ op: "write", id, offset, data: chunk.toString("base64") })).toEqual({
        op: "write",
        offset: offset + chunk.length,
      });
    }
    expect(fs.existsSync(file)).toBe(false);
    expectPrivate(path.join(folder, fs.readdirSync(folder)[0], "data"));
    const sha256 = digest(data);
    const relative = dir + "/" + name;
    expect(await call({ op: "commit", id, sha256 })).toEqual({
      op: "commit",
      path: relative,
      size,
      sha256,
    });
    expect(fs.readdirSync(folder)).toEqual([name]);
    expectPrivate(file);
    const opened = await call({ op: "open", path: relative });
    if (opened.op !== "open") throw Error("Expected open");
    expect(opened.size).toBe(size);
    let offset = 0;
    do {
      const reply = await call({ op: "read", id: opened.id, offset });
      const chunk = data.subarray(offset, offset + TRANSFER_CHUNK);
      offset += chunk.length;
      expect(reply).toEqual({
        op: "read",
        data: chunk.toString("base64"),
        ...(offset === size && { sha256 }),
      });
    } while (offset < size);
    await expect(call({ op: "read", id: opened.id, offset })).rejects.toThrow(/expired/);
  },
  20000,
);

it("does not replace existing files, even when they appear during transfer", async () => {
  const id = await create();
  const file = path.join(root, "report");
  fs.writeFileSync(file, "existing", { mode: 0o644 });
  const before = fs.statSync(file, { bigint: true });
  await expect(call({ op: "commit", id })).rejects.toThrow(/EEXIST/);
  await expect(create()).rejects.toThrow(/already exists/);
  expect(fs.statSync(file, { bigint: true })).toMatchObject({
    ino: before.ino,
    mode: before.mode,
    ctimeNs: before.ctimeNs,
  });
  expect(fs.readFileSync(file, "utf8")).toBe("existing");
  expect(fs.readdirSync(root)).toEqual(["report"]);
});
it("cleans up rejected, incomplete, corrupted and cancelled uploads", async () => {
  await expect(call({ op: "commit", id: await create("report", 1) })).rejects.toThrow(/Incomplete/);
  await expect(call({ op: "commit", id: await create(), sha256: "0".repeat(64) })).rejects.toThrow(
    /checksum/,
  );
  for (const [offset, data] of [
    [1, "AQ=="],
    [0, "!bad"],
    [0, "AQI="],
    [0, ""],
  ] as const) {
    await expect(
      call({ op: "write", id: await create("report", 1), offset, data }),
    ).rejects.toThrow();
  }
  const id = await create();
  await call({ op: "cancel", id });
  await call({ op: "cancel", id });
  expect(fs.readdirSync(root)).toEqual([]);
});
it("cleans up only a failed delivery's own empty inbox directory", async () => {
  const inbox = () => ".yoke/inbox/" + randomUUID();
  const empty = inbox();
  const incomplete = await create("book", 10, empty);
  await expect(call({ op: "commit", id: incomplete })).rejects.toThrow(/Incomplete/);
  expect(fs.existsSync(path.join(root, empty))).toBe(false);

  const previous = inbox();
  fs.mkdirSync(path.join(root, previous), { recursive: true });
  const old = await create("book", 0, previous);
  await call({ op: "cancel", id: old });
  expect(fs.readdirSync(path.join(root, previous))).toEqual([]);

  const occupied = inbox();
  const pending = await create("book", 0, occupied);
  fs.writeFileSync(path.join(root, occupied, "other"), "keep");
  await call({ op: "cancel", id: pending });
  expect(fs.readdirSync(path.join(root, occupied))).toEqual(["other"]);
});

it("checks an expired grant before creating any inbox path", async () => {
  const grant = new AbortController();
  const dest = localEndpoint(base, root, grant.signal);
  grant.abort();
  await expect(
    dest({ op: "create", dir: ".yoke/inbox/" + randomUUID(), name: "book", size: 1 }),
  ).rejects.toThrow(/cancelled/);
  expect(fs.readdirSync(root)).toEqual([]);
});

it("expires abandoned transfers after disconnect", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const id = await create();
  await vi.advanceTimersByTimeAsync(120001);
  await expect(call({ op: "commit", id })).rejects.toThrow(/expired/);
  vi.useRealTimers();
  await vi.waitFor(() => expect(fs.readdirSync(root)).toEqual([]));
});
it("binds handles to the workspace and device", async () => {
  const id = await create();
  for (const endpoint of [localEndpoint(root, root), localEndpoint(base, base)]) {
    await expect(endpoint({ op: "commit", id })).rejects.toThrow(/Unknown/);
  }
  await call({ op: "cancel", id });
});
it("rejects absolute, private, missing and traversing paths and reserved names", async () => {
  for (const name of [
    "../x",
    "a/b",
    "a\\b",
    "C:alt",
    "..",
    ".git",
    ".yoke",
    ".env.local",
    "NUL.txt",
    "lpt1",
    "COM¹",
    "x ",
    "x.",
    "x\0",
    "x\n",
    "x\u202etxt",
  ]) {
    await expect(create(name)).rejects.toThrow();
  }
  for (const dir of [
    base,
    "/",
    "..",
    "../workspace",
    ".yoke",
    ".yoke/inbox/bad",
    ".git",
    ".ssh",
    "missing",
    "C:/tmp",
  ]) {
    await expect(create("x", 0, dir)).rejects.toThrow();
  }
  await expect(create("x", TRANSFER_LIMIT + 1)).rejects.toThrow();
  for (const file of ["../config.toml", path.join(base, "config.toml"), "C:\\file"]) {
    await expect(call({ op: "open", path: file })).rejects.toThrow();
  }
  await expect(localEndpoint(base, base)({ op: "open", path: "config.toml" })).rejects.toThrow(
    /Private/,
  );
  expect(fs.readdirSync(root)).toEqual([]);
});
it("refuses directories, hard links and linked ancestors, including a swap before commit", async () => {
  fs.linkSync(path.join(base, "config.toml"), path.join(root, "alias"));
  const dir = path.join(root, "folder");
  fs.mkdirSync(dir);
  await expect(call({ op: "open", path: "folder" })).rejects.toThrow();
  await expect(call({ op: "open", path: "alias" })).rejects.toThrow();
  const id = await create("report", 0, "folder");
  const moved = path.join(base, "moved");
  const stage = fs.readdirSync(dir)[0];
  // Windows locks the parent directory while the staging file is open.
  const held = path.join(base, "held");
  fs.renameSync(path.join(dir, stage, "data"), held);
  fs.renameSync(dir, moved);
  fs.renameSync(held, path.join(moved, stage, "data"));
  fs.symlinkSync(moved, dir, process.platform === "win32" ? "junction" : "dir");
  await expect(call({ op: "commit", id })).rejects.toThrow(/Linked/);
  await expect(create("report", 0, "folder")).rejects.toThrow(/Linked/);
  await expect(call({ op: "open", path: "folder/config.toml" })).rejects.toThrow(/Linked/);
  expect(fs.readdirSync(moved)).toEqual([]);
});
it("detects source changes", async () => {
  const file = path.join(root, "x");
  fs.writeFileSync(file, "abc");
  const reply = await call({ op: "open", path: "x" });
  if (reply.op !== "open") throw Error("Expected open");
  fs.writeFileSync(file, "changed");
  await expect(call({ op: "read", id: reply.id, offset: 0 })).rejects.toThrow(/changed/);
});
it("does not publish a modified staging file of the same size", async () => {
  const id = await create("report", 3);
  await call({ op: "write", id, offset: 0, data: "YWJj" });
  const tmp = path.join(root, fs.readdirSync(root)[0], "data");
  fs.writeFileSync(tmp, "xyz");
  fs.utimesSync(tmp, 1, 1);
  await expect(call({ op: "commit", id, sha256: digest(Buffer.from("abc")) })).rejects.toThrow(
    /changed/,
  );
  expect(fs.readdirSync(root)).toEqual([]);
});
