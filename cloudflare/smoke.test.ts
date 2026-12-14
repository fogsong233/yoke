import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile, readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import WebSocket from "ws";
import { ExecutionNode } from "../service/src/session/node";
import { FakeHost } from "../service/tests/unit/fakes";

type Wrangler = {
  unstable_dev(
    entry: string,
    options: Record<string, unknown>,
  ): Promise<{ port: number; stop(): Promise<void> }>;
};
type Frame = {
  type: string;
  hits?: { workspaceId: string; messageId: string; snippet: string }[];
  config?: { models: { id: string; backend: string }[] };
  workspaceId?: string;
  workspace?: {
    id: string;
    hostId: string;
    name: string;
    projectLink?: { role: string; unreported?: boolean };
  };
  workspaces?: {
    id: string;
    hostId: string;
    cwd: string;
    agents: { name: string; id: string }[];
  }[];
  agent?: { id: string };
  hasMore?: boolean;
  messageId?: string;
  hosts?: { id: string; connected: boolean }[];
  message?: { status: string; id: string; content: string };
  content?: string;
  messages?: { content: string; status: string; timestamp: number; id: string }[];
  dirs?: string[];
};
const key = () => randomBytes(32).toString("base64url");
const wait = async (check: () => boolean) => {
  for (let i = 0; i < 250; i++) {
    if (check()) return;
    await sleep(20);
  }
  assert.fail(check.toString());
};

void test("Cloudflare authenticates both sockets and restores history and queued work across two restarts", async (t) => {
  process.env.VITEST = "1";
  process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";
  const root = await mkdtemp(join(tmpdir(), "worker-center-"));
  const token = key(),
    password = key();
  const providerKey = key();
  const load = createRequire(__filename);
  const wrangler = load(
    load.resolve("wrangler", { paths: process.env.PATH?.split(delimiter) }),
  ) as Wrangler;
  const vars = {
    PANEL_TOKEN: password,
    NODE_HASHES: JSON.stringify({ desktop: createHash("sha256").update(token).digest("hex") }),
  };
  const persistTo = join(root, "storage");
  const start = () =>
    wrangler.unstable_dev("cloudflare/worker.ts", {
      config: "cloudflare/wrangler.jsonc",
      ip: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      local: true,
      persist: true,
      persistTo,
      logLevel: "error",
      vars,
      envFiles: [],
      experimental: {
        disableDevRegistry: true,
        disableExperimentalWarning: true,
        watch: false,
        showInteractiveDevSession: false,
      },
    });
  let worker = await start();
  let origin = "http://127.0.0.1:" + worker.port;
  let ws = "ws://127.0.0.1:" + worker.port;
  const headers = { Authorization: "Basic " + Buffer.from("panel:" + password).toString("base64") };

  const sockets: WebSocket[] = [];
  const nodes: ExecutionNode[] = [];
  t.after(async () => {
    for (const n of nodes) n.close();
    for (const s of sockets) s.terminate();

    await worker.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  assert.equal((await fetch(origin)).status, 401);
  const page = await fetch(origin, { headers });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<div id="root"/);
  const rejected = async (path: string, options: Record<string, string>, code: number) => {
    const bad = new WebSocket(ws + path, { headers: options });
    sockets.push(bad);
    await assert.rejects(once(bad, "open"), new RegExp(String(code)));
  };
  await rejected("/api/node", { "x-agent-node": "desktop", Authorization: "Bearer " + key() }, 401);
  await rejected("/api/node", { "x-agent-node": "other", Authorization: "Bearer " + token }, 401);
  await rejected("/", { ...headers, Origin: "https://other.invalid" }, 403);
  await rejected("/", { Authorization: "Bearer " + token, Origin: origin }, 401);
  const frames: Frame[] = [];
  const connect = () => {
    const ui = new WebSocket(ws, { headers, origin });
    sockets.push(ui);
    ui.on("message", (raw) => {
      const frame = JSON.parse((raw as Buffer).toString()) as Frame;
      if (frame.type === "error") console.error(frame);
      frames.push(frame);
    });
    return ui;
  };
  let ui = connect();
  const restart = async () => {
    ui.terminate();
    await worker.stop();
    const files = await readdir(persistTo, { recursive: true, withFileTypes: true });
    assert.ok(files.some((f) => f.name.endsWith(".sqlite")));
    for (const f of files.filter((f) => f.isFile())) {
      const bytes = await readFile(join(f.parentPath, f.name));
      for (const secret of [
        token,
        providerKey,
        password,
        createHash("sha256").update(token).digest("hex"),
        headers.Authorization,
      ])
        assert.equal(bytes.includes(secret), false);
    }
    worker = await start();
    origin = "http://127.0.0.1:" + worker.port;
    ws = "ws://127.0.0.1:" + worker.port;
    assert.deepEqual(
      frames.filter((f) => f.type === "error"),
      [],
    );
    frames.length = 0;
    ui = connect();
    await wait(() => frames[0]?.type === "init");
  };
  const send = (type: string, body: object = {}) => ui.send(JSON.stringify({ type, ...body }));
  await wait(() => frames[0]?.type === "init");
  const connected = () =>
    frames
      .slice()
      .reverse()
      .find((f) => f.hosts)?.hosts?.[0]?.connected;
  assert.equal(connected(), false);
  const attach = async (host: FakeHost) => {
    await writeFile(
      join(root, "config.toml"),
      `[server]\nenabled=false\n[node]\nid="desktop"\nurl="${ws}/api/node"\ntoken="${token}"\n`,
    );
    const node = new ExecutionNode(root, host);
    nodes.push(node);
    await wait(() => connected() === true);
    return node;
  };
  class Sessions extends FakeHost {
    readonly byId = new Map<string, NonNullable<FakeHost["lastSession"]>>();
    override restoreSession(...args: Parameters<FakeHost["restoreSession"]>) {
      const s = super.restoreSession(...args);
      this.byId.set(args[0], this.lastSession!);
      return s;
    }
  }
  const host = new Sessions();
  const node = await attach(host);
  send("ping");
  await wait(() => frames.some((f) => f.type === "pong"));
  send("list_dirs", { hostId: "desktop", prefix: root });
  await wait(() => frames.some((f) => f.type === "dirs"));
  send("create_workspace", { hostId: "desktop", name: "Test", path: root });
  await wait(() => frames.some((f) => f.workspace?.name === "Test"));
  const workspace = frames.find((f) => f.workspace?.name === "Test")!.workspace!;
  const lead = frames.find((f) => f.workspace?.projectLink?.role === "lead")!.workspace!;
  assert.equal(workspace.projectLink?.unreported, true);
  assert.equal(workspace.hostId, "desktop");
  const workspaceId = workspace.id;
  send("add_agent", {
    workspaceId,
    name: "Fake",
    model: frames[0].config!.models.find((m) => m.backend === "codex")!.id,
  });
  await wait(() => frames.some((f) => f.type === "agent_added" && f.workspaceId === workspaceId));
  send("send_message", { workspaceId, content: "First" });
  await wait(() => host.lastSession?.sent[0] === "First");
  const agent = host.lastSession!;
  agent.getState().config.providerEnv = { API_KEY: providerKey };
  agent.emit("event", { kind: "text_delta", content: "Result" });
  agent.isRunning = false;
  agent.emit("event", { kind: "result", content: "" });
  await wait(() => frames.some((f) => f.type === "message_done" && f.content === "Result"));
  assert.ok(frames.some((f) => f.type === "stream_event"));
  send("load_messages", { workspaceId });
  await wait(() => frames.some((f) => !!f.messages?.some((m) => m.content === "Result")));
  await writeFile(join(root, "test.txt"), "File on node");
  const file = origin + "/api/file?ws=" + workspaceId + "&path=test.txt";
  assert.equal((await fetch(file)).status, 401);
  assert.match(await (await fetch(file, { headers })).text(), /File on node/);
  const rawFile = origin + "/api/file/raw?ws=" + workspaceId + "&path=test.txt";
  const raw = await fetch(rawFile, { headers });
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await raw.text(), "File on node");
  assert.equal((await fetch(file + "404", { headers })).status, 404);
  const settingsUrl = origin + "/api/settings?host=desktop";
  const settingsHeaders = {
    ...headers,
    "X-Agent-Team": "settings",
    "Content-Type": "application/json",
    Origin: origin,
  };
  assert.equal((await fetch(settingsUrl, { headers })).status, 403);
  const config = await fetch(settingsUrl, { headers: settingsHeaders });
  assert.equal(config.status, 200);
  const data = await config.text();
  assert(!data.includes(token));
  assert(!data.includes(password));
  assert.equal(
    (
      await fetch(settingsUrl, {
        headers: { ...settingsHeaders, Origin: "https://unrelated.invalid" },
        method: "PATCH",
        body: "{}",
      })
    ).status,
    403,
  );
  const channel = node["channel"];
  const original = channel["handle"];
  let reading = false;
  let releaseRead!: () => void;
  const slow = new Promise<void>((r) => {
    releaseRead = r;
  });
  channel["handle"] = (method, payload) => {
    if (method !== "file") return original(method, payload);
    reading = true;
    return slow;
  };
  const interrupted = fetch(file, { headers, signal: AbortSignal.timeout(8000) });
  await wait(() => reading);
  node["delay"] = 600;
  channel.disconnect();
  try {
    assert.equal((await interrupted).status, 503);
  } finally {
    channel["handle"] = original;
    releaseRead();
  }
  await wait(() => connected() === true);
  assert.equal((await fetch(file, { headers })).status, 200);
  node["delay"] = 1000;
  node["channel"].disconnect();
  await wait(() => connected() === false);
  send("send_message", { workspaceId, content: "cancel" });
  await wait(() => frames.some((f) => f.message?.status === "queued"));
  send("cancel_queued", {
    workspaceId,
    messageId: frames.find((f) => f.message?.status === "queued")!.message!.id,
  });
  send("send_message", { workspaceId, content: "Second" });
  await wait(() => agent.sent.length === 2);
  assert.deepEqual(agent.sent, ["First", "Second"]);
  const agentId = frames.find((f) => f.agent && f.workspaceId === workspaceId)?.agent?.id;
  assert.ok(agentId);
  node.close();
  nodes.pop();
  await wait(() => connected() === false);
  send("send_message", { workspaceId, content: "drop" });
  const dropped = () => frames.find((f) => f.message?.content === "drop")?.message?.id;
  await wait(() => !!dropped());
  send("cancel_queued", { workspaceId, messageId: dropped() });
  await wait(() => frames.some((f) => f.type === "message_removed" && f.messageId === dropped()));
  const long = "界".repeat(180000);
  send("send_message", { workspaceId, content: long });
  await wait(() =>
    frames.some((f) => f.message?.content === long && f.message.status === "queued"),
  );
  send("send_message", { workspaceId, content: "After restart" });
  await wait(() =>
    frames.some((f) => f.message?.content === "After restart" && f.message.status === "queued"),
  );
  await restart();
  const restored = frames[0].workspaces!.find((w) => w.id === workspaceId)!;
  assert.equal(restored.hostId, "desktop");
  assert.equal(restored.id, workspaceId);
  assert.equal(restored.agents[0].id, agentId);
  assert.equal(restored.agents[0].name, "Fake");
  assert.equal(connected(), false);
  send("load_messages", { workspaceId, limit: 1 });
  await wait(() => frames.some((f) => f.messages));
  const newest = frames.find((f) => f.messages)!;
  assert.ok(newest.hasMore);
  assert.equal(newest.messages![0].content, "After restart");
  send("load_messages", { workspaceId, before: newest.messages![0].timestamp });
  await wait(() => frames.filter((f) => f.messages).length === 2);
  send("search", { query: "Result" });
  await wait(() => frames.some((f) => f.type === "search_results"));
  assert.ok(
    frames
      .find((f) => f.type === "search_results")
      ?.hits?.some((h) => h.workspaceId === workspaceId && h.snippet.includes("Result")),
  );
  const older = frames.filter((f) => f.messages)[1].messages!;
  assert.ok(older.some((m) => m.content === "Result"));
  assert.ok(older.some((m) => m.status === "error" && m.content.includes("Verify the result")));
  assert.ok(!older.some((m) => ["drop", "cancel"].includes(m.content)));
  const recovered = older.find((m) => m.content === long);
  assert.equal(recovered?.status, "queued");
  send("cancel_queued", { workspaceId, messageId: recovered.id });
  await wait(() =>
    frames.some((f) => f.type === "message_removed" && f.messageId === recovered.id),
  );
  const second = new Sessions();
  const nextNode = await attach(second);
  await wait(() => !!second.byId.get(agentId)?.sent.length);
  assert.deepEqual(second.byId.get(agentId)!.sent, ["After restart"]);
  send("create_workspace", { hostId: "desktop", name: "Disposable", path: root });
  await wait(() => frames.some((f) => f.workspace?.name === "Disposable"));
  const gone = frames.find((f) => f.workspace?.name === "Disposable")!.workspace!.id;
  send("add_agent", {
    workspaceId: gone,
    name: "Transient",
    model: frames[0].config!.models.find((m) => m.backend === "codex")!.id,
  });
  await wait(() => frames.some((f) => f.type === "agent_added" && f.workspaceId === gone));
  nextNode.close();
  nodes.pop();
  await wait(() => connected() === false);
  send("send_message", { workspaceId: gone, content: "Never deliver" });
  await wait(() =>
    frames.some((f) => f.message?.content === "Never deliver" && f.message.status === "queued"),
  );
  send("delete_workspace", { workspaceId: gone });
  await wait(() => frames.some((f) => f.type === "workspace_deleted"));
  assert.equal(
    (await fetch(origin + "/api/file?ws=" + gone + "&path=test.txt", { headers })).status,
    404,
  );
  await restart();
  assert.deepEqual(frames[0].workspaces!.map((w) => w.id).sort(), [workspaceId, lead.id].sort());
  send("load_messages", { workspaceId });
  await wait(() => frames.some((f) => f.messages));
  const history = frames.find((f) => f.messages)!.messages!;
  assert.equal(
    history.filter((m) => m.content === "After restart" && m.status === "done").length,
    1,
  );
  assert.equal(
    history.filter((m) => m.status === "error" && m.content.includes("Verify the result")).length,
    2,
  );
  assert.ok(!history.some((m) => m.status === "queued"));
  assert.ok(!history.some((m) => m.content === long));
  const third = new Sessions();
  await attach(third);
  await wait(() => !!third.byId.get(agentId));
  send("send_message", { workspaceId, content: "Fresh" });
  await wait(() => !!third.byId.get(agentId)?.sent.length);
  assert.deepEqual(third.byId.get(agentId)!.sent, ["Fresh"]);
  send("delete_workspace", { workspaceId });
  await wait(() => frames.some((f) => f.type === "workspace_deleted"));
  assert.equal(
    (await fetch(origin + "/api/file?ws=" + workspaceId + "&path=test.txt", { headers })).status,
    404,
  );
  assert.ok(!JSON.stringify(frames).includes(token));
  assert.ok(!JSON.stringify(frames).includes(password));
  assert.deepEqual(
    frames.filter((f) => f.type === "error"),
    [],
  );
});
