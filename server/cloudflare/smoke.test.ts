import {
  checkExternalDownload,
  checkSharedDownload,
  checkDeviceRouting,
  checkFileTransfer,
  pooledPost,
  pooledProbe,
} from "../../node/tests/unit/transfer-probe";
import { transferReply } from "yoke-wire/protocol/transfer";
import { LinkLost } from "yoke-wire/transport/route";
import assert from "node:assert/strict";
import { randomBytes, createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile, readdir, readFile, truncate } from "node:fs/promises";
import { startLocalWorker } from "./test-worker";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import WebSocket from "ws";
import { ExecutionNode } from "../../scripts/device-runtime";
import { FakeHost } from "../tests/fakes";
import { Channel } from "yoke-wire/protocol/channel";
import type { SurfaceInfo } from "yoke-wire/protocol/surface";
import { usageClientReply, type TurnTelemetry } from "yoke-wire/protocol/usage";

type Frame = {
  type: string;
  requestId?: string;
  surfaces?: SurfaceInfo[];
  clientId?: string;
  ok?: boolean;
  error?: string;
  hits?: { workspaceId: string; messageId: string; snippet: string }[];
  config?: { models: { id: string; backend: string }[]; capabilities?: { sendAck?: boolean } };
  workspaceId?: string;
  workspace?: {
    id: string;
    hostId: string;
    name: string;
    projectLink?: { projectId: string; role: string; unreported?: boolean };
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
  hosts?: { id: string; connected: boolean; shares?: { id: string; version: string }[] }[];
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

void test("Cloudflare authenticates both sockets and restores history and queued work across three restarts", async (t) => {
  process.env.VITEST = "1";
  process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";
  const root = await mkdtemp(join(tmpdir(), "worker-center-"));
  const token = key(),
    password = key();
  const providerKey = key();
  const twin = key();
  const vars = {
    PANEL_TOKEN: password,
    AGENT_TEAM_STUN: "",
    NODE_HASHES: JSON.stringify({
      desktop: createHash("sha256").update(token).digest("hex"),
      twin: createHash("sha256").update(twin).digest("hex"),
    }),
  };
  const persistTo = join(root, "storage");
  const start = () =>
    startLocalWorker("server/cloudflare/worker.ts", {
      config: "server/cloudflare/wrangler.jsonc",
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
  const loginPage = await (await fetch(origin + "/login")).text();
  assert.match(loginPage, /<title>Sign in · Yoke<\/title>/);
  assert.match(loginPage, /yoke-mark-dark\.svg/);
  assert.match(loginPage, /yoke-mark-light\.svg/);
  const login = await fetch(origin + "/login", {
    method: "POST",
    redirect: "manual",
    headers: { Origin: origin },
    body: new URLSearchParams({ password }),
  });
  assert.equal(login.status, 303);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  assert.equal((await fetch(origin, { headers: { cookie } })).status, 200);
  assert.equal((await fetch(origin + "/.yoke/session", { headers })).status, 400);
  const manifest = await fetch(origin + "/manifest.webmanifest");
  assert.equal(manifest.status, 200);
  const installed = (await manifest.json()) as {
    display: string;
    name: string;
    short_name: string;
  };
  assert.equal(installed.display, "standalone");
  assert.equal(installed.name, "Yoke");
  assert.equal(installed.short_name, "Yoke");
  for (const icon of ["apple-touch-icon", "icon-192", "icon-512", "icon-maskable-512"]) {
    const image = await fetch(origin + "/icons/" + icon + ".png");
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/png");
  }
  for (const icon of ["yoke-icon", "yoke-mark-dark", "yoke-mark-light"]) {
    const image = await fetch(origin + "/" + icon + ".svg");
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/svg+xml");
  }
  for (const path of ["/icons/other.png", "/index.html", "/api/settings", "/assets/unknown.js"])
    assert.equal((await fetch(origin + path)).status, 401);
  const page = await fetch(origin, { headers });
  assert.equal(page.status, 200);
  assert.match(page.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  assert.equal(page.headers.get("referrer-policy"), "same-origin");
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
        cookie.split("=")[1],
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
  assert.equal(frames[0].config?.capabilities?.sendAck, true);
  const connected = () =>
    frames
      .slice()
      .reverse()
      .find((f) => f.hosts)?.hosts?.[0]?.connected;
  assert.equal(connected(), false);
  const androidSocket = new WebSocket(ws + "/api/node", {
    headers: { Authorization: "Bearer " + twin, "x-agent-node": "twin" },
  });
  sockets.push(androidSocket);
  const android = {
    hostId: "twin",
    id: "android:screen",
    kind: "android",
    title: "Android",
    available: true,
    width: 720,
    height: 1280,
  } as const;
  const snapshot = {
    type: "surface_frame",
    hostId: android.hostId,
    geometryEpoch: 1,
    meta: {
      surfaceId: android.id,
      tier: "server",
      width: 360,
      height: 640,
      mime: "image/jpeg",
      seq: 1,
      timestamp: Date.now(),
      bytes: 3,
    },
    data: "AAAA",
  };
  const watch: string[] = [];
  const row = {
    msgId: "android-msg",
    seq: 8,
    workspaceId: "mobile",
    role: "assistant",
    text: "Synced",
    timestamp: 100,
  };
  let acknowledged = false;
  const androidChannel = new Channel(
    (method, body) => {
      const request = body as { requestId: string; msgId?: string; seq?: number };
      if (method === "node_sync_pull")
        return {
          type: method,
          requestId: request.requestId,
          result: { messages: acknowledged ? [] : [row] },
        };
      if (method === "node_sync_ack") {
        assert.equal(request.msgId, row.msgId);
        assert.equal(request.seq, row.seq);
        acknowledged = true;
        return { type: method, requestId: request.requestId, result: { acknowledged } };
      }
      watch.push(method);
      if (method === "surface_snapshot") return snapshot;
    },
    (online) => {
      if (!online) return;
      androidChannel.notify("settings", {
        accounts: [],
        defaultAccount: null,
        projects: {},
        quota: [],
      });
      androidChannel.notify("surface_register", { surface: android, geometryEpoch: 1 });
      androidChannel.notify("node_sync_available", { hostId: android.hostId });
    },
  );
  androidSocket.once("open", () => androidChannel.attach(androidSocket));
  await wait(() => acknowledged && frames.some((f) => f.type === "surface_state"));
  send("surface_list", { hostId: android.hostId, requestId: "android-list" });
  await wait(() => frames.some((f) => f.requestId === "android-list"));
  assert.deepEqual(frames.find((f) => f.requestId === "android-list")?.surfaces, [
    { ...android, controlMode: "idle", geometryEpoch: 1 },
  ]);
  const target = { hostId: android.hostId, surfaceId: android.id };
  send("surface_watch", { ...target, tier: "server", requestId: "screen-watch" });
  send("surface_snapshot", { ...target, requestId: "android-frame" });
  await wait(() => frames.some((f) => f.requestId === "android-frame"));
  assert.deepEqual(
    frames.find((f) => f.requestId === "android-frame"),
    { ...snapshot, requestId: "android-frame" },
  );
  send("surface_unwatch", target);
  await wait(() => watch.includes("surface_unwatch"));
  androidChannel.close();
  const pricing = "\n[usage_pricing.providers.codex]\ninput=0.5\noutput=4\n";
  const attach = async (host: FakeHost) => {
    await writeFile(
      join(root, "config.toml"),
      `[server]\nenabled=false\n[node]\nid="desktop"\nurl="${ws}/api/node"\ntoken="${token}"\n[node.shares.books]\npath=${JSON.stringify(root)}\n` +
        pricing,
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
  const share = frames
    .find((f) => f.hosts?.[0]?.connected)
    ?.hosts?.[0]?.shares?.find((s) => s.id === "books");
  assert.ok(share);
  assert.deepEqual(frames.at(0)?.workspaces, []);
  await checkDeviceRouting(
    origin,
    headers,
    { device: "desktop", version: share.version, root },
    twin,
    () =>
      frames
        .slice()
        .reverse()
        .find((f) => f.hosts)
        ?.hosts?.find((h) => h.id === "twin" && h.connected)?.shares?.[0]?.version,
  );
  await checkSharedDownload(origin, headers, "desktop", share.version, root, async () => {
    await writeFile(
      join(root, "config.toml"),
      `[server]\nenabled=false\n[node]\nid="desktop"\nurl="${ws}/api/node"\ntoken="${token}"\n` +
        pricing,
    );
    await wait(() =>
      frames.some((f) => f.hosts?.[0]?.connected && f.hosts[0].shares?.length === 0),
    );
  });
  assert.equal(host.lastSession, null);
  assert.ok(!frames.some((f) => f.type === "workspace_created"));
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
    model: frames[0].config.models.find((m) => m.backend === "codex")!.id,
  });
  await wait(() => frames.some((f) => f.type === "agent_added" && f.workspaceId === workspaceId));
  const other = new WebSocket(ws, { origin, headers: { cookie } });
  sockets.push(other);
  const otherFrames: Frame[] = [];
  other.on("message", (raw) => otherFrames.push(JSON.parse((raw as Buffer).toString()) as Frame));
  await wait(() => otherFrames[0]?.type === "init");
  const first = { workspaceId, content: "First", clientId: randomUUID() };
  const ack = (clientId: string, source = frames) =>
    source.filter((f) => f.type === "send_ack" && f.clientId === clientId);
  send("send_message", { ...first, target: "Nobody" });
  await wait(() => ack(first.clientId).length === 1);
  assert.equal(ack(first.clientId)[0].ok, false);
  assert.equal(ack(first.clientId, otherFrames).length, 0);
  send("send_message", first);
  other.send(JSON.stringify({ type: "send_message", ...first }));
  await wait(
    () => ack(first.clientId).length === 2 && ack(first.clientId, otherFrames).length === 1,
  );
  assert.equal(ack(first.clientId)[1].ok, true);
  assert.equal(ack(first.clientId, otherFrames)[0].ok, true);
  assert.equal(frames.filter((f) => f.message?.content === "First").length, 1);
  send("send_message", { ...first, content: "Something else" });
  await wait(() => ack(first.clientId).length === 3);
  assert.equal(ack(first.clientId)[2].ok, false);
  other.terminate();
  await wait(() => host.lastSession?.sent[0] === "First");
  const agent = host.lastSession!;
  agent.getState().config.providerEnv = { API_KEY: providerKey };
  const telemetry: TurnTelemetry = {
    id: randomUUID(),
    backend: "codex",
    requestedModel: agent.getState().config.model ?? null,
    timestamp: Date.now(),
    granularity: "turn",
    usage: [
      {
        model: null,
        inputTokens: 21,
        outputTokens: 4,
        cacheReadTokens: 10,
        cacheCreationTokens: 0,
        reasoningTokens: 2,
        completeness: "complete",
      },
    ],
    fingerprint: {
      status: "inconclusive",
      protocol: "app-server",
      observedModels: [],
      reasoning: "reasoning-present",
      stopReason: "completed",
      usageFields: ["inputTokens"],
    },
  };
  agent.emit("turnTelemetry", telemetry);
  agent.emit("event", { kind: "text_delta", content: "Result" });
  agent.isRunning = false;
  agent.emit("event", { kind: "result", content: "" });
  await wait(() => frames.some((f) => f.type === "message_done" && f.content === "Result"));
  await wait(() =>
    frames.some((f) => f.type === "fingerprint_passive" && f.workspaceId === workspaceId),
  );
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
  const book = join(root, "book.pdf");
  await writeFile(book, "%PDF-1.4\n%%EOF\n");
  const rawBook = origin + "/api/file/raw?ws=" + workspaceId + "&path=book.pdf";
  const pdfRes = await fetch(rawBook, { headers });
  assert.equal(pdfRes.status, 200);
  assert.equal(pdfRes.headers.get("content-type"), "application/pdf");
  assert.match(pdfRes.headers.get("content-disposition") ?? "", /^inline;/);
  assert.equal(pdfRes.headers.get("content-security-policy"), "frame-ancestors 'self'");
  await writeFile(book, "<html><script>alert(1)</script></html>");
  const fakePdfRes = await fetch(rawBook, { headers });
  assert.equal(fakePdfRes.status, 200);
  assert.equal(fakePdfRes.headers.get("content-type"), "application/octet-stream");
  assert.match(fakePdfRes.headers.get("content-security-policy") ?? "", /sandbox/);
  await writeFile(book, "");
  for (const size of [10, 24, 51]) {
    await truncate(book, size * 1024 * 1024);
    assert.equal((await fetch(rawBook, { headers })).status, 413);
    assert.equal(connected(), true);
  }
  assert.equal(await (await fetch(rawFile, { headers })).text(), "File on node");
  await rm(book);
  assert.equal((await fetch(file + "404", { headers })).status, 404);
  await checkFileTransfer(origin, headers, workspaceId, root);
  const peerLogin = await fetch(origin + "/login", {
    method: "POST",
    redirect: "manual",
    headers: { Origin: origin },
    body: new URLSearchParams({ password }),
  });
  assert.equal(peerLogin.status, 303);
  const peerCookie = peerLogin.headers.get("set-cookie")!.split(";")[0];
  const peerPage = randomUUID();
  const peerPost = pooledPost(origin, { Cookie: peerCookie }, peerPage);
  const basicPost = pooledPost(origin, headers, peerPage);
  const browser = await pooledProbe(peerPost, workspaceId);
  const basic = await pooledProbe(basicPost, workspaceId);
  try {
    await checkExternalDownload(peerPost, browser, workspaceId);
    const created = transferReply.parse(
      await (
        await peerPost("transfer", workspaceId, {
          op: "create",
          dir: ".",
          name: "revoked.bin",
          size: 3,
        })
      ).json(),
    );
    assert.equal(created.op, "create");
    const bound = await browser.bind(workspaceId, created.id);
    const keep = { op: "keep", link: browser.link, channel: bound.channel };
    assert.equal((await peerPost("peer", workspaceId, keep)).status, 200);
    assert.equal((await basicPost("peer", workspaceId, keep)).status, 502);
    const signedOut = await fetch(origin + "/logout", {
      method: "POST",
      redirect: "manual",
      headers: { Cookie: peerCookie, Origin: origin },
    });
    assert.equal(signedOut.status, 303);
    await assert.rejects(bound.blocks.exchange(0, Uint8Array.of(1, 2, 3)), LinkLost);
    assert.equal((await peerPost("peer", workspaceId, keep)).status, 401);
    assert.equal(basic.peer.available, true);
    assert.equal(
      (await basicPost("peer", workspaceId, { op: "close", link: basic.link })).status,
      200,
    );
    assert.ok(!(await readdir(root)).includes("revoked.bin"));
    assert.ok(!(await readdir(root)).some((name) => name.startsWith(".transfer-")));
  } finally {
    browser.peer.close();
    basic.peer.close();
  }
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
  const opens: unknown[] = [];
  channel["handle"] = (method, payload) => {
    if (method !== "file") return original(method, payload);
    opens.push(payload);
    const { query } = payload as { query: { path: string } };
    return query.path === "test.txt"
      ? { missing: true, candidates: ["src/test.txt"] }
      : { opened: join(root, query.path) };
  };
  const open = (path: string, source = origin, authenticated = true) =>
    fetch(origin + "/api/open", {
      method: "POST",
      headers: {
        ...(authenticated ? headers : {}),
        Origin: source,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ project: workspace.projectLink!.projectId, path, line: 16 }),
    });
  try {
    assert.equal((await open("test.txt", origin, false)).status, 401);
    assert.equal((await open("test.txt", "https://unrelated.invalid")).status, 403);
    assert.equal((await open("notes/shared.md")).status, 400);
    assert.equal(opens.length, 0);
    assert.equal((await open("test.txt")).status, 200);
    assert.deepEqual(
      opens,
      ["test.txt", "src/test.txt"].map((path) => ({
        project: true,
        op: "/api/open",
        cwd: root,
        query: { path },
        line: 16,
      })),
    );
  } finally {
    channel["handle"] = original;
  }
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
  node["channel"].recordFailure(0);
  channel.disconnect();
  try {
    assert.equal((await interrupted).status, 503);
  } finally {
    channel["handle"] = original;
    releaseRead();
  }
  await wait(() => connected() === true);
  assert.equal((await fetch(file, { headers })).status, 200);
  for (let i = 0; i < 2; i++) node["channel"].recordFailure(0);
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
  const usageRequest = randomUUID();
  send("usage_query", {
    requestId: usageRequest,
    scope: { kind: "session", workspaceId },
    window: "30d",
  });
  await wait(() => frames.some((frame) => frame.requestId === usageRequest));
  const usage = usageClientReply.parse(frames.find((frame) => frame.requestId === usageRequest));
  assert.ok(usage.type === "usage_result" && typeof usage.result !== "string");
  assert.equal(usage.result.turnCount, 1);
  assert.equal(usage.result.turns[0].id, telemetry.id);
  assert.equal(usage.result.turns[0].usage[0].estimate.source, "custom");
  assert.deepEqual(usage.result.totals.tokens.inputTokens, { known: 21, reported: 1 });
  assert.equal((await fetch(origin, { headers: { cookie } })).status, 200);
  const loginSocket = new WebSocket(ws, { origin, headers: { cookie } });
  sockets.push(loginSocket);
  await once(loginSocket, "open");
  const closed = once(loginSocket, "close");
  const logout = await fetch(origin + "/logout", {
    method: "POST",
    redirect: "manual",
    headers: { cookie, Origin: origin },
  });
  assert.equal(logout.status, 303);
  assert.equal((await closed)[0], 1008);
  assert.equal((await fetch(origin, { headers: { cookie } })).status, 401);
  send("send_message", first);
  await wait(() => ack(first.clientId).length === 1);
  assert.equal(ack(first.clientId)[0].ok, true);
  assert.equal(frames.filter((f) => f.message?.content === "First").length, 0);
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
    model: frames[0].config.models.find((m) => m.backend === "codex")!.id,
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
  const thirdNode = await attach(third);
  await wait(() => !!third.byId.get(agentId));
  send("send_message", { workspaceId, content: "Fresh" });
  await wait(() => !!third.byId.get(agentId)?.sent.length);
  assert.deepEqual(third.byId.get(agentId)!.sent, ["Fresh"]);
  thirdNode.close();
  nodes.pop();
  await wait(() => connected() === false);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1sAAAAASUVORK5CYII=",
    "base64",
  );
  const name = "截图 1.png";
  const upload = (source = origin) =>
    fetch(origin + "/upload", {
      method: "POST",
      headers: {
        ...headers,
        Origin: source,
        "X-Filename": encodeURIComponent(name),
        "Content-Type": "image/png",
      },
      body: png,
    });
  assert.equal((await upload("https://unrelated.invalid")).status, 403);
  const uploaded = await upload();
  assert.equal(uploaded.status, 200);
  const image = (await uploaded.json()) as { name: string; url: string };
  assert.equal(image.name, name);
  const picture = { workspaceId, clientId: randomUUID(), content: "Look", images: [image] };
  send("send_message", picture);
  await wait(() => ack(picture.clientId).length === 1);
  assert.equal(ack(picture.clientId)[0].ok, true);
  assert.equal(frames.find((f) => f.message?.content === "Look")?.message?.status, "queued");
  await restart();
  const imagePath = origin + "/" + image.url;
  assert.equal((await fetch(imagePath)).status, 401);
  assert.deepEqual(Buffer.from(await (await fetch(imagePath, { headers })).arrayBuffer()), png);
  const reuploaded = (await (await upload()).json()) as typeof image;
  assert.notEqual(reuploaded.url, image.url);
  send("send_message", { ...picture, images: [reuploaded] });
  await wait(() => ack(picture.clientId).length === 1);
  assert.equal(ack(picture.clientId)[0].ok, true);
  const fourth = new Sessions();
  await attach(fourth);
  await wait(() => !!fourth.byId.get(agentId)?.sent.length);
  const prompts = fourth.byId.get(agentId)!.sent;
  assert.equal(prompts.length, 1);
  const localFile = join(root, image.url);
  assert.ok(prompts[0].includes(localFile));
  assert.deepEqual(await readFile(localFile), png);
  send("delete_workspace", { workspaceId });
  await wait(() =>
    frames.some((f) => f.type === "workspace_deleted" && f.workspaceId === workspaceId),
  );
  assert.equal((await fetch(imagePath, { headers })).status, 404);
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
