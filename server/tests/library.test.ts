import { libraryFiles } from "../../scripts/device-runtime";
import { onTestFinished, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Library } from "../local/library/library";
import { LibraryDevices } from "../local/library/devices";
import { GitScanner } from "../local/repo/scanner";
import { historyFile, saveIndex, saveWorkspace, closeHistory } from "../local/workspace/state";
import type { Message } from "../core/workspace/workspace";
import { ProjectStore } from "../local/project/store";
import { FakeHost } from "./fakes";

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "node-library-"));
  const frames: Record<string, unknown>[] = [];
  const host = new FakeHost();
  const cfg = path.join(base, "config.toml");
  fs.writeFileSync(
    cfg,
    '[server]\nenabled=false\n[node]\nid="main"\nurl="ws://localhost/api/node"\ntoken="' +
      "k".repeat(43) +
      '"\n',
  );
  let library: Library | undefined;
  const libraryId = randomUUID();
  const start = () => {
    library?.close();
    return (library = new Library(
      base,
      (f) => frames.push(structuredClone(f)),
      host,
      libraryFiles(base),
      new LibraryDevices(base, path.join(base, "library-id"), libraryId),
      libraryId,
    ));
  };
  const dbs: DatabaseSync[] = [];
  const db = () => {
    const sql = new DatabaseSync(historyFile(base));
    dbs.push(sql);
    return sql;
  };
  onTestFinished(() => {
    for (const sql of dbs) if (sql.isOpen) sql.close();
    library?.close();
    closeHistory(base);
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 4 });
  });
  return { base, frames, host, start, db };
}
async function create(base: string, l: Library) {
  await l.request({ type: "create_workspace", name: "Worker", path: base });
  const snapshot = l.snapshot();
  const worker = snapshot.workspaces.find((w) => w.projectLink?.role === "worker")!;
  await l.request({
    type: "add_agent",
    name: "Bot",
    avatar: "x",
    color: "red",
    model: "gpt-6.3-astra",
    workspaceId: worker.id,
  });
  return worker.id;
}
it("counts portable Qoder members for device quota until archived", async () => {
  const { base, start } = setup();
  const l = start();
  const workspaceId = await create(base, l);
  expect(l.hasLocalAgents("qoder")).toBe(false);
  await l.request({
    type: "add_agent",
    workspaceId,
    model: "qoder/auto",
    name: "Q",
    color: "red",
    avatar: "x",
  });
  expect(l.hasLocalAgents("qoder")).toBe(true);
  await l.request({ type: "archive_workspace", workspaceId });
  expect(l.hasLocalAgents("qoder")).toBe(false);
});
it("uses local metadata and shared boards without listening, and denies server control", async () => {
  const listen = vi.spyOn(http.Server.prototype, "listen");
  const scan = vi.spyOn(GitScanner.prototype, "scan");
  onTestFinished(() => scan.mockRestore());
  onTestFinished(() => listen.mockRestore());
  const { base, start, frames } = setup(),
    l = start();
  const workspaceId = await create(base, l);
  expect(listen).not.toHaveBeenCalled();
  expect(scan).toHaveBeenCalled();
  const p = l.snapshot().projects[0];
  await l.request({ type: "rename_project", projectId: p.id, name: "New name" });
  expect(l.snapshot().projects[0].name).toBe("New name");
  expect(frames.some((f) => f.type === "workspace_created")).toBe(true);
  expect(frames.some((f) => f.type === "project_updated")).toBe(true);
  expect(
    l.snapshot().workspaces.every((w) => w.hostId === "local" && w.messages.length === 0),
  ).toBe(true);
  expect(JSON.stringify(l.snapshot())).not.toContain("k".repeat(43));
  for (const type of [
    "restart_server",
    "debug_rate_limit",
    "set_default_account",
    "list_dirs",
    "ping",
  ])
    await expect(l.request({ type, workspaceId })).rejects.toThrow(/Unsupported/);
  await expect(
    l.request({ type: "create_workspace", name: "other", path: base, hostId: "foreign" }),
  ).rejects.toThrow();
  await expect(l.request({ type: "purge_archived" })).rejects.toThrow();
  expect(start().snapshot().projects[0].name).toBe("New name");
});
it("confirms a pending turn once, persists the queue, and deduplicates retries after restart", async () => {
  const { base, host, start, db, frames } = setup(),
    l = start();
  const workspaceId = await create(base, l);
  const session = host.lastSession!;
  let finish!: () => void;
  const hold = new Promise<void>((resolve) => {
    finish = resolve;
  });
  session.send = vi.fn((prompt: string) => {
    session.sent.push(prompt);
    session.isRunning = true;
    return hold;
  });
  const send = {
    type: "send_message",
    workspaceId,
    content: "test pending",
    clientId: randomUUID(),
  };
  await Promise.all([l.request(send), l.request(send)]);
  const sql = db();
  expect(sql.prepare("select count(*) n from messages where kind='user'").get()).toMatchObject({
    n: 1,
  });
  expect(sql.prepare("select count(*) n from send_receipts").get()).toMatchObject({ n: 1 });
  expect(session.sent).toEqual([send.content]);
  expect(
    frames.filter(
      (f) =>
        f.type === "new_message" &&
        f.workspaceId === workspaceId &&
        (f.message as Message).kind === "user",
    ),
  ).toHaveLength(1);
  await expect(l.request({ ...send, content: "different" })).rejects.toThrow(/identifier/);
  const waiting = { ...send, clientId: randomUUID(), content: "queued" };
  await l.request(waiting);
  expect(sql.prepare("select count(*) n from messages where status='queued'").get()).toMatchObject({
    n: 1,
  });
  const msgs = await l.request({ type: "load_messages", workspaceId });
  const queued = (msgs!.messages as Message[]).find((m) => m.status === "queued")!;
  await l.request({ type: "cancel_queued", workspaceId, messageId: queued.id });
  finish();
  session.isRunning = false;
  const restarted = start();
  await restarted.request(send);
  await restarted.request(waiting);
  expect(host.lastSession!.sent).toEqual([]);
  expect(
    (
      (await restarted.request({ type: "load_messages", workspaceId }))?.messages as Message[]
    ).filter((m) => m.kind === "user"),
  ).toMatchObject([{ content: send.content }]);
});
it("rolls the message back with a failed receipt, then permits the original send", async () => {
  const { base, start, db, host } = setup(),
    l = start();
  const workspaceId = await create(base, l);
  const sql = db();
  const initial = (await l.request({ type: "load_messages", workspaceId }))?.messages;
  const initialRows = sql.prepare("select * from messages order by session,seq").all();
  const send = {
    type: "send_message",
    workspaceId,
    content: "transaction",
    clientId: randomUUID(),
  };
  await expect(l.request({ ...send, target: "nobody" })).rejects.toThrow(/Agent not found/);
  sql.exec(
    "create trigger reject_receipt before insert on send_receipts begin select raise(abort,'receipt fault'); end",
  );
  await expect(l.request(send)).rejects.toThrow(/receipt fault/);
  expect((await l.request({ type: "load_messages", workspaceId }))?.messages).toEqual(initial);
  expect(sql.prepare("select * from messages order by session,seq").all()).toEqual(initialRows);
  expect(host.lastSession!.sent).toEqual([]);
  sql.exec("drop trigger reject_receipt");
  await l.request(send);
  expect(host.lastSession!.sent).toEqual(["transaction"]);
});
it("matches retries by ordered attachment bytes and name rather than the upload URL", async () => {
  const { base, start, host } = setup(),
    l = start();
  const workspaceId = await create(base, l);
  for (const part of ["1", "2", "3"])
    fs.writeFileSync(
      path.join(base, "uploads", part + "-x.jpg"),
      part === "3" ? "new" : "original",
    );
  const send = { type: "send_message", workspaceId, content: "image", clientId: randomUUID() };
  const submit = (part: string) =>
    l.request({ ...send, images: [{ name: "x.jpg", url: "uploads/" + part + "-x.jpg" }] });
  await submit("1");
  await submit("2");
  await expect(submit("3")).rejects.toThrow(/identifier/);
  expect(host.lastSession!.sent).toHaveLength(1);
  expect(host.lastSession!.sent[0]).toContain(path.join(base, "uploads", "1-x.jpg"));
});
it.each([
  ["outside", "outside", "local"],
  [undefined, "outside", "local"],
  ["local", "local", "outside"],
])(
  "preserves a mixed project with project host %s, lead on %s and worker on %s",
  async (projectHost, leadHost, workerHost) => {
    const { base, start } = setup();
    const projectStore = new ProjectStore(base);
    const remote = projectStore.create("External", base);
    remote.hostId = projectHost;
    remote.leadWorkspaceId = "foreign";
    projectStore.save(remote);
    saveWorkspace(base, {
      id: "foreign",
      name: "Foreign",
      project: "Private",
      hostId: leadHost,
      cwd: base,
      createdAt: 1,
      agents: [],
      messages: [
        {
          id: "secret",
          kind: "user",
          status: "done",
          content: "private-keyword",
          agentId: null,
          timestamp: 42,
        },
      ],
      projectLink: { projectId: remote.id, role: "lead" },
    });
    saveWorkspace(base, {
      id: "related",
      name: "Teammate",
      hostId: workerHost,
      project: "Private",
      projectLink: { projectId: remote.id, role: "worker" },
      agents: [],
      cwd: base,
      createdAt: 1,
      messages: [],
    });
    saveIndex(base, ["foreign", "related"]);
    closeHistory(base);
    const headers = ["foreign", "related"].map((id) =>
      path.join(base, ".yoke/cache/workspaces", id + ".json"),
    );
    const before = headers.map((f) => fs.readFileSync(f));
    const l = start();
    expect(l.snapshot()).toEqual({ workspaces: [], projects: [], issues: {} });
    await expect(l.request({ type: "delete_workspace", workspaceId: "foreign" })).rejects.toThrow(
      /Unknown/,
    );
    await expect(
      l.request({ type: "rename_project", projectId: remote.id, name: "changed" }),
    ).rejects.toThrow(/Unknown/);
    await expect(l.request({ type: "delete_project", projectId: remote.id })).rejects.toThrow(
      /Unknown/,
    );
    await create(base, l);
    expect((await l.request({ type: "search", query: "private-keyword" }))?.hits).toEqual([]);
    const libraryProjects = l.snapshot().projects.map((p) => p.id);
    const reopened = start();
    expect(reopened.snapshot().projects.map((p) => p.id)).toEqual(libraryProjects);
    reopened.close();
    expect(headers.map((f) => fs.readFileSync(f))).toEqual(before);
    expect(new ProjectStore(base).get(remote.id)?.name).toBe("External");
    const index = fs.readFileSync(path.join(base, ".yoke/cache/index.json"), "utf8");
    expect(index).toContain('"foreign"');
    expect(index).toContain('"related"');
  },
);
