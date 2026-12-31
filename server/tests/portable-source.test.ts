import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { openSource } from "../../scripts/device-runtime";
import { expectPrivate } from "./private-files";

const core = vi.hoisted(() => ({
  call: vi.fn<(request: Record<string, unknown>) => Promise<Record<string, unknown> | null>>(),
  emit: (_body: Record<string, unknown>) => {},
  apply: vi.fn(),
  close: vi.fn(),
}));
vi.mock("../local/library/library", async (original) => ({
  ...(await original<typeof import("../local/library/library")>()),
  Library: class {
    constructor(_base: string, publish: typeof core.emit) {
      core.emit = publish;
    }
    snapshot() {
      return { workspaces: [], projects: [{ id: "project-1", name: "visible" }], issues: {} };
    }
    request = core.call;
    close = core.close;
    apply = core.apply;
    disconnectDevices() {}
    setGitPolling() {}
  },
}));

const oldURL = "uploads/1797400000000-ab2f91.png";
const url = "uploads/1797400000000-0123456789abcdef0123456789abcdef.png";
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const password = "fake-login-credential";
const apiKey = "fake-provider-credential";
const config = (secret = apiKey) =>
  '[auth]\nusername="user"\npassword="' +
  password +
  '"\nsession_secret="fixture-123456789"\n[providers.test]\napi_key="' +
  secret +
  '"\nbase_url="https://example.invalid"';
const page = { type: "load_messages", workspaceId: "workspace-1" };
const send = {
  type: "send_message",
  workspaceId: page.workspaceId,
  content: "file",
  images: [{ name: "测试.png", url }],
  clientId: randomUUID(),
};
function temporary() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "portable-source-"));
  fs.writeFileSync(path.join(base, "config.toml"), config());
  const events: Record<string, unknown>[] = [];
  const open = () => openSource(base, (frame) => events.push(frame));
  core.call.mockReset().mockResolvedValue(null);
  core.close.mockClear();
  core.apply.mockClear();
  const source = open();
  onTestFinished(() => {
    source.close();
    fs.rmSync(base, { recursive: true, force: true });
  });
  return { source, open, events, base };
}

it("keeps a private library identity across center changes and refuses corrupt identities", () => {
  const { source, base, open } = temporary();
  const id = source.id;
  expect(id).toMatch(/^[a-f0-9-]{36}$/);
  const file = path.join(base, ".yoke", "cache", "library-id");
  expectPrivate(file);
  source.close();
  const next = open();
  expect(next.id).toBe(id);
  next.close();
  fs.writeFileSync(file, "bad");
  expect(open).toThrow();
  expect(fs.readFileSync(file, "utf8")).toBe("bad");
  expect(temporary().source.id).not.toBe(id);
});

it("forwards the requested current agents with portable chat history", async () => {
  const { source } = temporary();
  const agents = [{ id: "a", model: "current" }];
  core.call.mockResolvedValue({ messages: [], agents });
  const body = { ...page, includeAgents: true };
  const reply = await source.request({ body });
  expect(core.call).toHaveBeenCalledWith(body, undefined);
  expect(JSON.parse(reply.data!)).toMatchObject({ agents });
});
it("tags the actual response, revalidates an old page after later changes and never elides a write", async () => {
  const { source } = temporary();
  const row = { id: "msg-a", content: "unchanged", events: [{ status: "running" }] };
  core.call.mockResolvedValue({ messages: [row] });
  const first = await source.request({ body: page });
  expect(first.data).toBe(JSON.stringify({ messages: [row] }));
  expect(first.tag).toBe(createHash("sha256").update(first.data!).digest("hex"));
  expect(await source.request({ body: page, tag: first.tag })).toEqual({ tag: first.tag });
  row.events[0].status = "done";
  const last = await source.request({ body: page, tag: first.tag });
  expect(last.data).toContain("done");
  expect(last.tag).not.toBe(first.tag);
  expect(
    await source.request({
      body: { type: "mark_seen", workspaceId: page.workspaceId },
      tag: last.tag,
    }),
  ).toEqual(last);
  expect(core.call).toHaveBeenCalledTimes(4);
});

it("strips secrets on reads, live frames and errors, preserving local content, offsets and ids", async () => {
  const { source, events, base } = temporary();
  const oldKey = "sk-" + randomUUID().replaceAll("-", "");
  const content = [password, apiKey, oldKey, "fixture-123456789"].join(" ");
  const local = {
    type: "new_message",
    workspaceId: "ws-" + apiKey,
    message: {
      id: "msg-" + apiKey,
      content,
      providerEnv: { OTHER: "forbidden" },
      secret: { api_key: "forbidden" },
      events: [{ contentOffset: content.length }],
    },
  };
  core.emit(local);
  core.call.mockResolvedValue(local);
  const { data } = await source.request({ body: page });
  expect(data).toBe(JSON.stringify(events[0]));
  expect(data).toContain("ws-" + apiKey);
  expect(data).toContain("msg-" + apiKey);
  expect(data).not.toMatch(/forbidden|providerEnv/);
  const masked = (events[0].message as { content: string }).content;
  expect(masked.length).toBe(content.length);
  for (const value of content.split(" ")) expect(masked).not.toContain(value);
  expect(local.message.content).toBe(content);
  fs.writeFileSync(path.join(base, "config.toml"), config("replacement-test-key"));
  source.apply();
  expect(core.apply).toHaveBeenCalledOnce();
  core.call.mockRejectedValue(new Error(apiKey + " replacement-test-key"));
  await expect(source.request({ body: page })).rejects.toThrow(/^\*+ \*+$/);
});

it("rejects administrative, nonlocal and malformed requests before forwarding, and never publishes after close", async () => {
  const { source, events } = temporary();
  for (const body of [
    { ...page, hostId: "other" },
    { ...page, limit: -1 },
    ...["restart_server", "settings", "debug_rate_limit", "set_default_account", "constructor"].map(
      (type) => ({ type }),
    ),
  ]) {
    await expect(source.request({ body })).rejects.toThrow();
  }
  expect(core.call).not.toHaveBeenCalled();
  const pending = source.request({ body: page });
  source.close();
  core.emit({ type: "agent_busy" });
  expect(events).toEqual([]);
  await expect(pending).rejects.toThrow("closed");
  await expect(source.request({ body: send })).rejects.toThrow("closed");
  source.close();
  expect(core.close).toHaveBeenCalledOnce();
});

it("reads old uploads and safely reuses identical images on retries with the original URL", async () => {
  const { source, base } = temporary();
  const input = { body: send, uploads: { [url]: png } };
  await source.request(input);
  await source.request(input);
  expect(core.call).toHaveBeenNthCalledWith(1, send, undefined);
  expect(core.call).toHaveBeenNthCalledWith(2, send, undefined);
  const destination = path.join(base, url);
  expectPrivate(destination);
  fs.copyFileSync(destination, path.join(base, oldURL));
  for (const item of [url, oldURL]) {
    const body = { type: "library_image", url: item };
    const reply = await source.request({ body });
    expect(reply.data).toBe(JSON.stringify({ mime: "image/png", base64: png }));
    expect(await source.request({ body, tag: reply.tag })).toEqual({ tag: reply.tag });
  }
  fs.writeFileSync(destination, "not an image");
  await expect(source.request(input)).rejects.toThrow("collision");
  expect(fs.readFileSync(destination, "utf8")).toBe("not an image");
  await expect(source.request({ body: { type: "library_image", url } })).rejects.toThrow();
  expect(core.call).toHaveBeenCalledTimes(2);
});

it("serves historical compressed pictures using the actual media type", async () => {
  const { source, base } = temporary();
  const jpeg = Buffer.from("ffd8ffe000000000ffda0000ffd9", "hex");
  fs.mkdirSync(path.join(base, "uploads"), { recursive: true });
  fs.writeFileSync(path.join(base, oldURL), jpeg);
  const answer = await source.request({ body: { type: "library_image", url: oldURL } });
  expect(JSON.parse(answer.data!)).toMatchObject({ mime: "image/jpeg" });
});
it("blocks path traversal, invalid images, hard links and oversized files without touching the library", async () => {
  const { source, base } = temporary();
  for (const bad of [
    "uploads/../config.toml",
    "uploads/a/1-a.png",
    "uploads\\1-a.png",
    "/uploads/1-a.png",
    "uploads/1-a.svg",
    "uploads/1-a.png:stream",
  ]) {
    await expect(source.request({ body: { type: "library_image", url: bad } })).rejects.toThrow();
  }
  for (const value of ["", png + "?", "YWJj"]) {
    await expect(source.request({ body: send, uploads: { [url]: value } })).rejects.toThrow();
  }
  expect(fs.existsSync(path.join(base, url))).toBe(false);
  const original = path.join(base, "other");
  fs.writeFileSync(original, Buffer.from(png, "base64"));
  fs.linkSync(original, path.join(base, url));
  await expect(source.request({ body: { type: "library_image", url } })).rejects.toThrow();
  await expect(source.request({ body: send, uploads: { [url]: png } })).rejects.toThrow();
  const file = path.join(base, oldURL);
  fs.writeFileSync(file, "");
  fs.truncateSync(file, 5 * 1024 * 1024 + 1);
  await expect(source.request({ body: { type: "library_image", url: oldURL } })).rejects.toThrow();
  expect(core.call).not.toHaveBeenCalled();
});

it("limits shared Markdown reads to the project's notes, including on a changed or linked path", async () => {
  const { source, base } = temporary();
  const note = { type: "library_note", projectId: "project-1", path: "notes/a/b.md" };
  const dir = path.join(base, ".yoke", "projects", note.projectId, "notes");
  fs.mkdirSync(path.join(dir, "a"), { recursive: true });
  const file = path.join(dir, "a", "b.md");
  fs.writeFileSync(file, "note " + apiKey);
  const first = await source.request({ body: note });
  expect(first.data).toContain("note ");
  expect(first.data).not.toContain(apiKey);
  fs.writeFileSync(file, "updated");
  expect((await source.request({ body: note, tag: first.tag })).data).toBe(
    JSON.stringify({ kind: "text", path: note.path, content: "updated", truncated: false }),
  );
  fs.symlinkSync(path.join(dir, "a"), path.join(dir, "link"), "junction");
  fs.writeFileSync(path.join(dir, "top.md"), "top");
  fs.writeFileSync(path.join(dir, "hidden.txt"), "private");
  const listing = await source.request({ body: { ...note, path: "notes" } });
  expect(JSON.parse(listing.data!)).toEqual({
    kind: "dir",
    path: "notes",
    entries: [
      { name: "a", dir: true, size: 0 },
      { name: "top.md", dir: false, size: 3 },
    ],
    truncated: false,
  });
  const nested = await source.request({ body: { ...note, path: "notes/a/" } });
  expect(JSON.parse(nested.data!)).toEqual({
    kind: "dir",
    path: "notes/a/",
    entries: [{ name: "b.md", dir: false, size: 7 }],
    truncated: false,
  });
  expect((await source.request({ body: { ...note, path: "notes/missing.md" } })).data).toBe("null");
  for (const input of [
    "a/b.md",
    "notes/../a/b.md",
    "notes/a\\b.md",
    "notes/link/b.md",
    "notes/a/b.md:stream",
  ])
    await expect(source.request({ body: { ...note, path: input } })).rejects.toThrow();
  await expect(source.request({ body: { ...note, projectId: "other" } })).rejects.toThrow();
});
