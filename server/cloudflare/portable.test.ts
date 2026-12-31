import { checkFileTransfer } from "../../node/tests/unit/transfer-probe";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile, rename, rm } from "node:fs/promises";
import { startLocalWorker } from "./test-worker";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { ExecutionNode } from "../../scripts/device-runtime";
import { FakeHost } from "../tests/fakes";
import type { SurfaceInfo, SurfaceAgentMessage } from "yoke-wire/protocol/surface";
import type { PermissionsState } from "yoke-wire/protocol/permissions";

const key = () => randomBytes(32).toString("base64url");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1sAAAAASUVORK5CYII=",
  "base64",
);
type Workspace = {
  id: string;
  hostId: string;
  libraryHostId?: string;
  cwd: string;
  name: string;
  agents: { id: string; name: string }[];
  projectLink: { projectId: string; role: string };
};
type Project = { id: string; name: string; leadWorkspaceId: string; hostId: string };
type Image = { url: string; name: string };
type PageMessage = { id: string; content: string; status: string; images?: Image[] };
type Frame = {
  type: string;
  workspace?: Workspace;
  workspaces?: Workspace[];
  project?: Project;
  projects?: Project[];
  config?: { models: { id: string; backend: string }[] };
  hosts?: {
    id: string;
    connected: boolean;
    metrics?: { cpuUsage: number; memUsed: number; memTotal: number };
  }[];
  messages?: PageMessage[];
  message?: string | PageMessage;
  workspaceId?: string;
  clientId?: string;
  ok?: boolean;
  error?: string;
  content?: string;
  surface?: SurfaceInfo;
  revision?: PermissionsState["revision"];
};
async function center(t: TestContext, storage: string) {
  const token = key(),
    phoneToken = key(),
    password = key();
  const worker = await startLocalWorker("server/cloudflare/worker.ts", {
    config: "server/cloudflare/wrangler.jsonc",
    ip: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    local: true,
    persist: true,
    persistTo: storage,
    logLevel: "error",
    envFiles: [],
    vars: {
      PANEL_TOKEN: password,
      AGENT_TEAM_STUN: "",
      NODE_HASHES: JSON.stringify({
        desktop: createHash("sha256").update(token).digest("hex"),
        phone: createHash("sha256").update(phoneToken).digest("hex"),
      }),
    },
    experimental: {
      disableDevRegistry: true,
      disableExperimentalWarning: true,
      watch: false,
      showInteractiveDevSession: false,
    },
  });
  const origin = "http://127.0.0.1:" + worker.port;
  const headers = {
    Authorization: "Basic " + Buffer.from("panel:" + password).toString("base64"),
    Origin: origin,
  };
  const ws = "ws://127.0.0.1:" + worker.port;
  const ui = new WebSocket(ws, { headers });
  const frames: Frame[] = [];
  t.after(async () => {
    ui.terminate();
    await worker.stop();
  });
  ui.on("message", (raw) => frames.push(JSON.parse((raw as Buffer).toString()) as Frame));
  const send = (type: string, body: object) => ui.send(JSON.stringify({ type, ...body }));
  const wait = async <T>(find: () => T | undefined): Promise<T> => {
    for (let i = 0; i < 500; i++) {
      const error = frames.find((f) => f.type === "error");
      if (error) assert.fail(JSON.stringify(error));
      const value = find();
      if (value !== undefined) return value;
      await sleep(20);
    }
    assert.fail(
      "Timeout: " +
        find.toString() +
        "; received " +
        frames
          .slice(-12)
          .map((f) => f.type)
          .join(","),
    );
  };
  const init = await wait(() => frames.find((f) => f.type === "init"));
  const online = (expected: boolean, id = "desktop") =>
    wait(() => {
      const latest = frames
        .slice()
        .reverse()
        .find((f) => f.hosts)
        ?.hosts?.find((h) => h.id === id);
      return latest?.connected === expected ? latest : undefined;
    });
  const configure = async (base: string, id: "desktop" | "phone" = "desktop") => {
    const file = join(base, "config.toml");
    await writeFile(
      file + ".tmp",
      `[server]\nenabled=false\n[node]\nportable=${id === "desktop"}\nid="${id}"\nurl="${ws}/api/node"\ntoken="${id === "desktop" ? token : phoneToken}"\n`,
    );
    await rename(file + ".tmp", file);
  };
  const image = async (url: string) => {
    assert.match(url, /^api\/library\/desktop\//);
    assert.equal((await fetch(origin + "/" + url)).status, 401);
    const response = await fetch(origin + "/" + url, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  };
  const upload = async () => {
    const response = await fetch(origin + "/upload", {
      method: "POST",
      headers: { ...headers, "Content-Type": "image/png", "X-Filename": "node.png" },
      body: png,
    });
    assert.equal(response.status, 200);
    return (await response.json()) as Image;
  };
  const page = async (workspaceId: string) => {
    const start = frames.length;
    send("load_messages", { workspaceId });
    return wait(
      () =>
        frames
          .slice(start)
          .find((f) => f.type === "workspace_messages" && f.workspaceId === workspaceId)?.messages,
    );
  };
  const submit = async (body: {
    workspaceId: string;
    content: string;
    clientId: string;
    images?: Image[];
  }) => {
    const start = frames.length;
    send("send_message", body);
    const ack = await wait(() =>
      frames.slice(start).find((f) => f.type === "send_ack" && f.clientId === body.clientId),
    );
    assert.equal(ack.ok, true, ack.error ?? "Missing success acknowledgement");
  };
  return {
    origin,
    headers,
    frames,
    wait,
    send,
    online,
    configure,
    init,
    upload,
    image,
    page,
    submit,
  };
}

void test("a portable node keeps its thread and attachments across A to B to A with lazy page caches", async (t) => {
  process.env.VITEST = "1";
  process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";
  const root = await mkdtemp(join(tmpdir(), "portable-node-"));
  const stores = await mkdtemp(join(tmpdir(), "portable-centers-"));
  const a = await center(t, join(stores, "a"));
  const b = await center(t, join(stores, "b"));
  assert.deepEqual(b.init.workspaces, []);
  await a.configure(root);
  const host = new FakeHost();
  const node = new ExecutionNode(root, host);
  t.after(async () => {
    node.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
    await rm(stores, { recursive: true, force: true, maxRetries: 5 });
  });
  const source = node["source"]!;
  const request = source.request.bind(source);
  const pages: { tag?: string; sent: boolean }[] = [];
  source.request = async (payload) => {
    const { body, tag } = payload as { body: { type: string }; tag?: string };
    const result = await request(payload);
    if (body.type === "load_messages") pages.push({ tag, sent: result.data !== undefined });
    return result;
  };
  const usage = (await a.online(true)).metrics;
  assert(usage && usage.cpuUsage >= 0 && usage.cpuUsage <= 100);
  assert(usage.memTotal > 0 && usage.memUsed >= 0 && usage.memUsed <= usage.memTotal);
  assert.deepEqual(Object.keys(usage).sort(), ["cpuUsage", "memTotal", "memUsed"]);
  a.send("create_workspace", {
    hostId: "desktop",
    name: "Mobile",
    path: root,
    projectName: "Demo",
  });
  const workspace = await a.wait(
    () => a.frames.find((f) => f.workspace?.name === "Mobile")?.workspace,
  );
  const workspaceId = workspace.id;
  await checkFileTransfer(a.origin, a.headers, workspaceId, root);
  assert.equal(workspace.hostId, "desktop");
  const projectId = workspace.projectLink.projectId;
  const model = a.init.config!.models.find((m) => m.backend === "codex")!.id;
  a.send("add_agent", { workspaceId, name: "Tester", model, avatar: "t", color: "#112233" });
  const member = await a.wait(
    () =>
      a.frames.find((f) => f.workspace?.id === workspaceId && f.workspace.agents.length === 1)
        ?.workspace?.agents[0],
  );
  const thread = host.lastSession!;
  const first = {
    workspaceId,
    clientId: randomUUID(),
    content: "from A",
    images: [await a.upload()],
  };
  await a.submit(first);
  await a.wait(() => thread.sent[0]);
  assert.ok(thread.sent[0].includes("from A"));
  const complete = async (c: typeof a, content: string) => {
    thread.emit("event", { kind: "text_delta", content });
    thread.isRunning = false;
    thread.emit("event", { kind: "result", content: "" });
    await c.wait(() =>
      c.frames.find(
        (f) => f.type === "message_done" && f.workspaceId === workspaceId && f.content === content,
      ),
    );
  };
  await complete(a, "reply A");
  assert.equal(pages.length, 0);
  const original = await a.page(workspaceId);
  const url = original.find((m) => m.content === first.content)?.images?.[0]?.url;
  assert.ok(url);
  assert.ok(original.some((m) => m.content === "reply A" && m.status === "done"));
  await a.image(url);
  assert.deepEqual(await a.page(workspaceId), original);
  assert.deepEqual(
    pages.map((p) => [!!p.tag, p.sent]),
    [
      [false, true],
      [true, false],
    ],
  );

  await b.configure(root);
  assert.equal((await a.online(false)).metrics, undefined);
  assert.equal((await b.online(true)).metrics?.memTotal, usage.memTotal);
  const incoming = await b.wait(
    () => b.frames.find((f) => f.workspace?.id === workspaceId)?.workspace,
  );
  const project = await b.wait(() => b.frames.find((f) => f.project?.id === projectId)?.project);
  assert.equal(project.hostId, "desktop");
  assert.equal(incoming.agents[0].id, member.id);
  assert.equal(incoming.projectLink.projectId, projectId);
  assert.equal(incoming.hostId, "desktop");
  assert.ok(b.frames.some((f) => f.workspace?.id === project.leadWorkspaceId));
  assert.equal(pages.length, 2);
  assert.deepEqual(await a.page(workspaceId), original);
  await a.image(url);
  assert.equal(pages.length, 2);
  assert.deepEqual(await b.page(workspaceId), original);
  assert.deepEqual(pages[2], { tag: undefined, sent: true });
  await b.image(url);
  await b.submit({ ...first, images: [await b.upload()] });
  assert.equal(host.lastSession, thread);
  assert.equal(thread.sent.length, 1);
  await b.submit({ workspaceId, clientId: randomUUID(), content: "from B" });
  await b.wait(() => thread.sent[1]);
  assert.equal(thread.sent.length, 2);
  await complete(b, "reply B");
  const updated = await b.page(workspaceId);
  assert.deepEqual(updated.slice(0, original.length), original);
  assert.ok(updated.some((m) => m.content === "reply B" && m.status === "done"));

  await a.configure(root);
  await b.online(false);
  await a.online(true);
  const returned = await a.page(workspaceId);
  assert.deepEqual(returned, updated);
  assert.equal(pages.at(-1)?.tag, pages[1].tag);
  assert.equal(pages.at(-1)?.sent, true);
  assert.equal(host.lastSession, thread);
  assert.deepEqual(await a.page(workspaceId), updated);
  assert.equal(pages.at(-1)?.sent, false);
});

void test("the Durable Object routes portable and hosted projects independently of the executor", async (t) => {
  process.env.VITEST = "1";
  process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";
  const root = await mkdtemp(join(tmpdir(), "portable-fleet-"));
  const desktop = join(root, "desktop");
  const phone = join(root, "phone");
  const projectDir = join(desktop, "project");
  const remoteDir = join(phone, "project");
  const moved = join(remoteDir, "view");
  await Promise.all([mkdir(projectDir, { recursive: true }), mkdir(moved, { recursive: true })]);
  await writeFile(join(remoteDir, "source.txt"), "on the phone");
  class TaskHost extends FakeHost {
    override getInfo() {
      return { ...super.getInfo(), taskChat: true };
    }
  }
  const c = await center(t, join(root, "center"));
  await Promise.all([c.configure(desktop), c.configure(phone, "phone")]);
  const leadHost = new TaskHost();
  const phoneHost = new TaskHost();
  let owner = new ExecutionNode(desktop, leadHost);
  const worker = new ExecutionNode(phone, phoneHost);
  t.after(async () => {
    owner.close();
    worker.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await Promise.all([c.online(true), c.online(true, "phone")]);
  const workspace = (name: string) =>
    c.wait(() => c.frames.find((f) => f.workspace?.name === name)?.workspace);
  const project = (name: string) =>
    c.wait(
      () => c.frames.find((f) => f.project?.name === name && f.project.leadWorkspaceId)?.project,
    );
  const model = c.init.config!.models.find((m) => m.backend === "codex")!.id;
  c.send("create_project", { name: "Portable fleet", path: projectDir, hostId: "desktop", model });
  const portable = await project("Portable fleet");
  const lead = await c.wait(
    () =>
      c.frames.find(
        (f) => f.workspace?.id === portable.leadWorkspaceId && f.workspace.agents.length,
      )?.workspace,
  );
  assert.equal(lead.libraryHostId, "desktop");
  const tools = leadHost.lastSession!.panelTools!.tools;
  const list = tools.find((tool) => tool.name === "list_device_dir")!;
  const fetch = tools.find((tool) => tool.name === "fetch_device_file")!;
  assert.match(await list.handler({ host_id: "phone", path: remoteDir }), /source\.txt/);
  const copied = JSON.parse(
    await fetch.handler({ host_id: "phone", path: join(remoteDir, "source.txt") }),
  ) as { path: string };
  assert.equal(await readFile(join(projectDir, copied.path), "utf8"), "on the phone");
  await tools
    .find((tool) => tool.name === "start_session")!
    .handler({
      title: "Dispatched",
      cwd: remoteDir,
      host_id: "phone",
      task: "Handle the remote folder",
      model,
    });
  const dispatched = await workspace("Dispatched");
  assert.equal(dispatched.projectLink.projectId, portable.id);
  assert.equal(dispatched.hostId, "phone");
  assert.equal(dispatched.libraryHostId, "desktop");
  const remote = await c.wait(() =>
    phoneHost.lastSession?.sent.some((p) => p.includes("Handle the remote folder"))
      ? phoneHost.lastSession
      : undefined,
  );
  remote.emit("event", { kind: "text_delta", content: "Phone output" });
  remote.isRunning = false;
  remote.emit("event", { kind: "result", content: "" });
  await c.wait(() =>
    c.frames.find(
      (f) =>
        f.type === "message_done" &&
        f.workspaceId === dispatched.id &&
        f.content === "Phone output",
    ),
  );
  c.send("archive_workspace", { workspaceId: dispatched.id });
  await c.wait(() => phoneHost.destroyed.length || undefined);
  c.send("unarchive_workspace", { workspaceId: dispatched.id });
  await c.wait(() =>
    phoneHost.lastSession !== remote ? (phoneHost.lastSession ?? undefined) : undefined,
  );
  await c.submit({ workspaceId: dispatched.id, clientId: randomUUID(), content: "After archive" });
  const revived = await c.wait(() =>
    phoneHost.lastSession?.sent[0] ? phoneHost.lastSession : undefined,
  );
  assert.match(revived.sent[0], /After archive/);
  revived.isRunning = false;
  revived.emit("event", { kind: "text_delta", content: "Restored worker" });
  revived.emit("event", { kind: "result", content: "" });
  await c.wait(() =>
    c.frames.find(
      (f) =>
        f.type === "message_done" &&
        f.workspaceId === dispatched.id &&
        f.content === "Restored worker",
    ),
  );
  c.send("create_workspace", {
    name: "User worker",
    path: remoteDir,
    hostId: "phone",
    projectId: portable.id,
  });
  assert.equal((await workspace("User worker")).libraryHostId, "desktop");

  const target = { hostId: "phone", surfaceId: "android:screen" };
  const handle = worker["handle"].bind(worker);
  const granted: string[] = [];
  worker["handle"] = (method, payload) => {
    if ((payload as { surfaceId?: unknown })?.surfaceId === target.surfaceId) {
      if (method === "surface_lease_grant") granted.push(method);
      if (method === "surface_agent") {
        assert.equal((payload as SurfaceAgentMessage).operation.type, "observe");
        return { title: "Phone screen" };
      }
      return;
    }
    return handle(method, payload);
  };
  worker["channel"].notify("surface_register", {
    surface: {
      id: target.surfaceId,
      hostId: target.hostId,
      kind: "android",
      title: "Phone",
      available: true,
      width: 400,
      height: 800,
      agentControl: true,
    },
    geometryEpoch: 0,
  });
  await c.wait(() =>
    c.frames.find((f) => f.type === "surface_state" && f.surface?.id === target.surfaceId),
  );
  c.send("permissions_set", {
    revision: 0,
    rule: { workspaceId: lead.id, hostId: "phone", modes: { input: "deny", files: "deny" } },
  });
  await c.wait(() => c.frames.find((f) => f.type === "permissions_state" && f.revision === 1));
  await assert.rejects(list.handler({ host_id: "phone", path: remoteDir }), /permission denied/i);
  c.send("surface_watch", { ...target, requestId: randomUUID(), tier: "server" });
  c.send("surface_delegate", {
    ...target,
    workspaceId: lead.id,
    agentId: lead.agents[0].id,
    ttlMs: 15000,
  });
  const leadSession = leadHost.lastSession!;
  const delegated = await c.wait(() =>
    leadSession.panelTools?.tools.find((tool) => tool.name === "use_surface"),
  );
  await c.wait(() =>
    c.frames.find(
      (f) => f.type === "surface_state" && f.surface?.controller?.workspaceId === lead.id,
    ),
  );
  assert.deepEqual(granted, ["surface_lease_grant"]);
  leadSession.isRunning = true;
  const observation = JSON.parse(await delegated.handler({ operation: { type: "observe" } })) as {
    observation: string;
    result: { title: string };
  };
  assert.equal(observation.result.title, "Phone screen");
  await assert.rejects(
    delegated.handler({
      observation: observation.observation,
      operation: { type: "activate", ref: "button" },
    }),
    /read-only/,
  );
  c.send("permissions_revoke", { id: "all" });
  await c.wait(() =>
    leadSession.panelTools?.tools.every((tool) => tool.name !== "use_surface") ? true : undefined,
  );
  await assert.rejects(delegated.handler({ operation: { type: "observe" } }), /permission ended/i);
  leadSession.isRunning = false;

  c.send("create_task", { name: "Hosted chat", hostId: "phone", model });
  const hostedChat = await workspace("Hosted chat");
  c.send("promote_task", { workspaceId: hostedChat.id, name: "Hosted project" });
  const hosted = await project("Hosted project");
  c.send("create_task", { name: "Hosted worker", hostId: "desktop", model, projectId: hosted.id });
  const hostedWorker = await workspace("Hosted worker");
  assert.equal(hostedWorker.hostId, "desktop");
  assert.equal(hostedWorker.libraryHostId, undefined);
  assert.equal(hostedWorker.projectLink.projectId, hosted.id);

  c.send("set_workspace_cwd", { workspaceId: dispatched.id, path: moved });
  await c.wait(() =>
    c.frames.find((f) => f.workspace?.id === dispatched.id && f.workspace.cwd === moved),
  );
  const destroyed = phoneHost.destroyed.length;
  owner.close();
  await c.online(false);
  await c.wait(() => (phoneHost.destroyed.length > destroyed ? true : undefined));
  const before = phoneHost.lastSession;
  owner = new ExecutionNode(desktop, leadHost);
  await c.online(true);
  const restored = await c.wait(() =>
    phoneHost.lastSession !== before ? (phoneHost.lastSession ?? undefined) : undefined,
  );
  assert.equal(restored.getState().config.cwd, remoteDir);
  assert.ok((await c.page(dispatched.id)).some((message) => message.content === "Phone output"));
  await c.submit({
    workspaceId: dispatched.id,
    clientId: randomUUID(),
    content: "After reconnect",
  });
  assert.match(await c.wait(() => restored.sent[0]), /After reconnect/);
});
