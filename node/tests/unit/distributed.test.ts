import * as pdf from "../../src/pdf-images";
import { tinyPdf } from "./pdf-fixture";
import type { SearchRun } from "yoke-wire/protocol/task-search";
import { execFileSync } from "node:child_process";
import { it, expect, vi, onTestFinished } from "vitest";
import { randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import WebSocket, { WebSocketServer } from "ws";
import { Channel } from "yoke-wire/protocol/channel";
import { LinkLost } from "yoke-wire/transport/route";
import { randomUUID } from "node:crypto";
import { Server } from "../../../scripts/local-center";
import { ExecutionNode } from "../../../scripts/device-runtime";
import { FakeHost, type FakeSession } from "../../../server/tests/fakes";
import { GitScanner } from "../../../server/local/repo/scanner";
import { parseConfig } from "../../../server/local/config/config";
import type { HostInfo } from "yoke-wire/protocol/host";
import type { WorkspaceInfo, Message } from "../../../server/core/workspace/workspace";
import { usageClientReply, type TurnTelemetry } from "yoke-wire/protocol/usage";
import { historyOf } from "../../../server/local/workspace/state";
const key = () => randomBytes(32).toString("base64url");
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const auth = '[auth]\nusername="tester"\npassword="test"\nsession_secret="' + key() + '"\n';
it("keeps local defaults and rejects ambiguous or insecure node identities", () => {
  expect(parseConfig("")).toMatchObject({
    serverEnabled: true,
    node: { enabled: true },
    hosts: { local: { type: "local" } },
  });
  expect(parseConfig("[server]\nenabled=false\n[node]\nenabled=false")).toMatchObject({
    serverEnabled: false,
    node: { enabled: false },
    hosts: {},
  });
  expect(() =>
    parseConfig(
      '[server]\nenabled=false\n[node]\nid="a"\nurl="ws://lan/api/node"\ntoken="' + key() + '"',
    ),
  ).toThrow(/wss/);
  const digest = hash(key());
  expect(() =>
    parseConfig(
      auth + '[nodes.a]\ntoken_sha256="' + digest + '"\n[nodes.b]\ntoken_sha256="' + digest + '"',
    ),
  ).toThrow();
});

it("accepts only HTTP(S) proxy origins and keeps credentials out of errors", () => {
  expect(parseConfig('[node]\nproxy="HTTPS://proxy.example:8443"').node.proxy).toBe(
    "https://proxy.example:8443/",
  );
  for (const value of [
    false,
    "",
    "socks5://host",
    "http://user:secret@host:99999",
    "http://user:%ZZ@host",
    "https://%ff@host",
    "https://host/path",
  ]) {
    expect(() => parseConfig("[node]\nproxy=" + JSON.stringify(value))).toThrow(
      /^Invalid node proxy URL$/,
    );
  }
});

it.each(["explicit", "environment"])(
  "tunnels WSS through the %s proxy without disclosing the node token",
  async (mode) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "node-proxy-"));
    const proxy = http.createServer();
    onTestFinished(() => {
      proxy.close();
      vi.unstubAllEnvs();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const endpoint = "http://127.0.0.1:" + (proxy.address() as { port: number }).port;
    const explicit = mode === "explicit";
    vi.stubEnv("https_proxy", explicit ? "http://127.0.0.1:1" : endpoint.toUpperCase());
    vi.stubEnv("no_proxy", explicit ? "*" : "other.invalid");
    const config =
      '[server]\nenabled=false\n[node]\nid="device"\nurl="wss://center.invalid/api/node"\ntoken="' +
      key() +
      '"\n';
    fs.writeFileSync(
      path.join(dir, "config.toml"),
      config + (explicit ? 'proxy="' + endpoint + '"' : ""),
    );
    let request: http.IncomingMessage | undefined;
    proxy.on("connect", (req, socket) => {
      request = req;
      socket.destroy();
    });
    const node = new ExecutionNode(dir, new FakeHost());
    onTestFinished(() => node.close());
    await vi.waitFor(() => expect(request?.url).toBe("center.invalid:443"));
    expect(request?.headers.authorization).toBeUndefined();
    expect(request?.headers["x-agent-node"]).toBeUndefined();
  },
);

it("bypasses the environment proxy with NO_PROXY and reroutes on a config change", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "node-reroute-"));
  const proxy = http.createServer();
  const target = http.createServer();
  onTestFinished(() => {
    proxy.close();
    target.close();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  const listen = async (server: http.Server) => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return (server.address() as { port: number }).port;
  };
  const endpoint = "http://127.0.0.1:" + (await listen(proxy));
  const address = "127.0.0.1:" + (await listen(target));
  vi.stubEnv("https_proxy", endpoint);
  vi.stubEnv("no_proxy", "127.0.0.1");
  const file = path.join(dir, "config.toml");
  const config = `[server]\nenabled=false\n[node]\nid="device"\nurl="wss://${address}/api/node"\ntoken="${key()}"\n`;
  fs.writeFileSync(file, config);
  let tunnel: string | undefined;
  proxy.on("connect", (req, socket) => {
    tunnel = req.url;
    socket.destroy();
  });
  let direct = false;
  target.on("connection", () => {
    direct = true;
  });
  const node = new ExecutionNode(dir, new FakeHost());
  onTestFinished(() => node.close());
  await vi.waitFor(() => expect(direct).toBe(true));
  expect(tunnel).toBeUndefined();
  fs.writeFileSync(file, config + 'proxy="' + endpoint + '"');
  await vi.waitFor(() => expect(tunnel).toBe(address), { timeout: 8000 });
}, 12000);

it("starts portable Git scans on subscription and stops them when the center disconnects", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "node-polling-"));
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  let library: string | undefined;
  const hub = new Channel(
    (method, payload) => {
      if (method === "settings") library = (payload as { library?: string }).library;
    },
    () => {},
  );
  let keepalive: string | string[] | undefined;
  wss.on("connection", (ws, req) => {
    keepalive = req.headers["x-agent-node-keepalive"];
    hub.attach(ws, { clientKeepalive: keepalive === "channel-ack" });
  });
  const scan = vi.spyOn(GitScanner.prototype, "scan").mockResolvedValue();
  onTestFinished(() => {
    hub.close();
    wss.close();
    vi.useRealTimers();
    scan.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  await once(wss, "listening");
  const address = wss.address() as { port: number };
  fs.writeFileSync(
    path.join(dir, "config.toml"),
    `[server]\nenabled=false\n[node]\nportable=true\nid="node"\nurl="ws://127.0.0.1:${address.port}/api/node"\ntoken="${key()}"\n`,
  );
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const node = new ExecutionNode(dir, new FakeHost());
  try {
    await vi.waitFor(() => expect(library).toBeDefined());
    expect(keepalive).toBe("channel-ack");
    vi.advanceTimersByTime(3000);
    expect(scan).not.toHaveBeenCalled();
    hub.notify("subscribe_library", { id: library });
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(1));
    vi.advanceTimersByTime(3000);
    expect(scan).toHaveBeenCalledTimes(2);

    hub.disconnect();
    await vi.waitFor(() => expect(node["channel"].connected).toBe(false));
    vi.advanceTimersByTime(3000);
    expect(scan).toHaveBeenCalledTimes(2);
  } finally {
    node.close();
  }
});

it("routes two outbound nodes, replays a broken stream and keeps the center usable offline", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "distributed-"));
  const a = key(),
    b = key();
  const config = (token: string) =>
    auth +
    '[node]\nenabled=false\n[nodes.a]\ntoken_sha256="' +
    hash(token) +
    '"\n[nodes.b]\ntoken_sha256="' +
    hash(b) +
    '"';
  const file = path.join(dir, "config.toml");
  fs.writeFileSync(file, config(a));
  const server = new Server(0, dir, dir);
  const port = await server.listening;
  const address = "127.0.0.1:" + port;
  const url = "ws://" + address;
  const http = "http://" + address;
  const devices: ExecutionNode[] = [];
  const start = (id: string, token: string) => {
    const base = path.join(dir, id);
    fs.mkdirSync(base);
    fs.writeFileSync(
      path.join(base, "config.toml"),
      '[server]\nenabled=false\n[node]\nid="' +
        id +
        '"\nurl="' +
        url +
        '/api/node"\ntoken="' +
        token +
        '"\n[accounts.' +
        id +
        ']\noauth_token="secret-' +
        id +
        '"',
    );
    const host = new FakeHost();
    const node = new ExecutionNode(base, host);
    devices.push(node);
    return { node, host };
  };
  let ui: WebSocket | undefined;
  try {
    const login = await fetch(http + "/login", {
      method: "POST",
      body: "username=tester&password=test",
      redirect: "manual",
    });
    const Cookie = login.headers.get("set-cookie")!.split(";")[0];
    const invalid = new WebSocket(url + "/api/node", {
      headers: { Cookie, "x-agent-node": "a", Authorization: "Bearer " + b },
    });
    invalid.on("error", () => {});
    await expect(once(invalid, "open")).rejects.toThrow(/401/);
    const frames: {
      type: string;
      workspaceId?: string;
      agent?: { id: string };
      hosts?: HostInfo[];
      workspace?: WorkspaceInfo;
      message?: Message;
      content?: string;
      messages?: Message[];
    }[] = [];
    const socket = (ui = new WebSocket(url, { headers: { Cookie } }));
    socket.on("message", (raw) =>
      frames.push(
        JSON.parse(
          (Array.isArray(raw)
            ? Buffer.concat(raw)
            : Buffer.isBuffer(raw)
              ? raw
              : Buffer.from(raw)
          ).toString(),
        ) as (typeof frames)[number],
      ),
    );
    const send = (type: string, body: object) => socket.send(JSON.stringify({ type, ...body }));
    const wait = (ok: () => boolean) =>
      vi.waitFor(() => expect(ok(), ok.toString()).toBe(true), { interval: 25, timeout: 8000 });
    await wait(() => frames.some((f) => f.type === "init"));
    const left = start("a", a),
      right = start("b", b);
    const online = (id: string) =>
      frames
        .slice()
        .reverse()
        .find((f) => f.hosts)
        ?.hosts?.find((h) => h.id === id)?.connected === true;
    await wait(() => online("a") && online("b"));
    send("create_project", { name: "P", hostId: "a", path: dir });
    await wait(() => !!left.host.lastSession?.panelTools);
    const lead = left.host.lastSession!;
    expect(lead.getState().config.providerEnv).toBeUndefined();
    expect(lead.panelTools).not.toHaveProperty("workerReporting");
    const tool = (name: string) => lead.panelTools!.tools.find((t) => t.name === name)!;
    await tool("project_notes").handler({ file: "plan.md", content: "shared" });
    await tool("start_session").handler({ title: "child", host_id: "b", cwd: dir, task: "remote" });
    await wait(() => !!right.host.lastSession?.sent.length);
    const child = right.host.lastSession!;
    expect(child.sent).toHaveLength(1);
    expect(
      await child
        .panelTools!.tools.find((t) => t.name === "project_notes")!
        .handler({ file: "plan.md" }),
    ).toEqual("shared");
    const worker = frames.find(
      (f) => f.type === "workspace_created" && f.workspace?.hostId === "b",
    )!.workspace!;
    const workspaceId = worker.id;
    const report = () => child.panelTools?.tools.find((t) => t.name === "report_progress");
    const previous = report()!;
    expect(child.panelTools?.workerReporting).toBe(true);
    send("set_reporting", { workspaceId, reports: false });
    await wait(() => !!child.panelTools && !report());
    expect(child.panelTools?.workerReporting).toBe(false);
    await expect(previous.handler({ text: "revoked" })).rejects.toThrow("Tool unavailable");
    send("set_reporting", { workspaceId, reports: true });
    await wait(() => !!report());
    expect(child.panelTools?.workerReporting).toBe(true);
    const headers = { Cookie, "x-agent-team": "settings" };
    const upload = await fetch(http + "/upload", {
      method: "POST",
      headers: { Cookie, "x-filename": "receipt.png" },
      body: "image bytes",
    });
    const image = (await upload.json()) as { url: string; name: string };
    send("create_project", { name: "other", hostId: "b", path: dir });
    await wait(() =>
      frames.some(
        (f) =>
          f.type === "workspace_created" &&
          f.workspace?.hostId === "b" &&
          f.workspace.projectLink?.role === "lead",
      ),
    );
    const other = frames.find(
      (f) =>
        f.type === "workspace_created" &&
        f.workspace?.hostId === "b" &&
        f.workspace.projectLink?.role === "lead",
    )!.workspace!;
    expect(other.projectLink!.projectId).not.toBe(worker.projectLink!.projectId);
    send("send_message", { workspaceId: other.id, content: "look", images: [image] });
    await wait(() => right.host.lastSession !== child && !!right.host.lastSession?.sent.length);
    const dest = path.join(dir, "b", image.url);
    expect(right.host.lastSession!.sent[0]).toContain(dest);
    expect(fs.readFileSync(dest, "utf8")).toBe("image bytes");

    const settings = await fetch(http + "/api/settings?host=b", { headers });
    const data = await settings.text();
    expect(data).toContain("oauth_token");
    expect(data).not.toContain("secret-b");
    expect(data).not.toContain('"auth"');
    const api = http + "/api/file?ws=" + workspaceId + "&path=plan.txt";
    fs.writeFileSync(path.join(dir, "plan.txt"), "on device");
    expect(await (await fetch(api, { headers })).text()).toContain("on device");
    const raw = http + "/api/file/raw?ws=" + workspaceId + "&path=";
    const book = path.join(dir, "book.pdf");
    fs.writeFileSync(book, "");
    fs.truncateSync(book, 24 * 1024 * 1024);
    expect((await fetch(raw + "book.pdf", { headers })).status).toBe(413);
    expect(await (await fetch(raw + "plan.txt", { headers })).text()).toBe("on device");
    expect(
      (await fetch(http + "/api/file?ws=" + workspaceId + "&path=b/config.toml", { headers }))
        .status,
    ).toBe(404);
    await expect(
      right.node["channel"].call("tool", {
        id: frames.find((f) => f.type === "agent_added" && f.workspaceId === workspaceId)!.agent!
          .id,
        name: "start_session",
        args: {},
      }),
    ).rejects.toThrow("Tool unavailable");
    await expect(tool("project_notes").handler({ file: "../config.md" })).rejects.toThrow();
    for (let i = 0; i < 3; i++) right.node["channel"].recordFailure(0); // Keep the device offline for at least two seconds.
    right.node["channel"].disconnect();
    await wait(() => !online("b"));
    child.emit("event", { kind: "text_delta", content: "buffered" });
    child.isRunning = false;
    child.emit("event", { kind: "result", content: "" });
    expect((await fetch(api, { headers })).status).toBe(503);
    send("send_message", { workspaceId, content: "cancel this" });
    const queued = () => frames.find((f) => f.message?.status === "queued")?.message;
    await wait(() => !!queued());
    send("cancel_queued", { workspaceId, messageId: queued()!.id });
    send("send_message", { workspaceId, content: "next" });
    await wait(() => online("b") && child.sent.length === 2);
    expect(child.sent[1]).toBe("next");
    expect(
      frames.filter((f) => f.type === "message_done" && f.content === "buffered"),
    ).toHaveLength(1);
    fs.writeFileSync(file, config(key()));
    await wait(() => !online("a"));
    send("load_messages", { workspaceId });
    await wait(() => frames.some((f) => f.messages?.some((m) => m.content === "buffered")));
    for (const secret of [a, b, "secret-a", "secret-b", hash(a)])
      expect(JSON.stringify(frames)).not.toContain(secret);
  } finally {
    ui?.terminate();
    for (const n of devices) n.close();
    server.close();
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}, 30000);

it("deduplicates accepted commands and discards unresolved requests on a new peer epoch", async () => {
  const listener = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  const calls: string[] = [];
  const channel = new Channel(
    (method) => {
      calls.push(method);
    },
    () => {},
  );
  listener.on("connection", (s) => channel.attach(s));
  await once(listener, "listening");
  const port = (listener.address() as { port: number }).port;
  const connect = async () => {
    const socket = new WebSocket("ws://127.0.0.1:" + port);
    await once(socket, "message");
    socket.send(JSON.stringify({ epoch: randomUUID(), received: 0 }));
    await vi.waitFor(() => expect(channel.connected).toBe(true));
    return socket;
  };
  try {
    const first = await connect();
    const data = JSON.stringify({ seq: 1, method: "invoke", payload: {} });
    first.send(data);
    first.send(data);
    await vi.waitFor(() => expect(calls).toEqual(["invoke"]));
    const save = expect(channel.call("settings", { body: "secret" }, 15000)).rejects.toThrow(
      /unknown/,
    );
    const pending = expect(channel.call("start", {})).rejects.toThrow("Verify");
    first.terminate();
    await save;
    expect(channel["outbox"].get(1)).toBe(JSON.stringify({ seq: 1, payload: null }));
    await vi.waitFor(() => expect(channel.connected).toBe(false));
    const next = await connect();
    await pending;
    expect(calls).toEqual(["invoke"]);
    next.terminate();
  } finally {
    channel.close();
    listener.close();
  }
});

it("does not replay a settings write rejected by a synchronous send error", async () => {
  const { remote, node, up, wait, repo } = await rig();
  const channel = remote.channel;
  const original = node["channel"]["handle"];
  const calls: string[] = [];
  node["channel"]["handle"] = (method, payload) => {
    calls.push(method);
    return original(method, payload);
  };
  vi.spyOn(channel["socket"]!, "send").mockImplementationOnce(() => {
    throw Error("closed during send");
  });
  await expect(remote.request("settings", { body: {} })).rejects.toThrow();
  channel.disconnect();
  await up();
  await wait(() => remote.connected);
  await remote.request("dirs", { cwd: repo });
  expect(calls).not.toContain("settings");
  expect(calls).toContain("dirs");
});

it("replays a notification exactly once after a synchronous send error", async () => {
  const { remote, node, up, wait, repo } = await rig();
  const channel = remote.channel;
  const original = node["channel"]["handle"];
  const calls: string[] = [];
  node["channel"]["handle"] = (method, payload) => {
    calls.push(method);
    return original(method, payload);
  };
  vi.spyOn(channel["socket"]!, "send").mockImplementationOnce(() => {
    throw Error("closed during send");
  });
  channel.notify("destroy", { id: "removed" });
  await up();
  await wait(() => remote.connected);
  await remote.request("dirs", { cwd: repo });
  expect(calls.filter((m) => m === "destroy")).toHaveLength(1);
});

async function rig(portable = false, secondToken?: string, shareRepo = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "remote-"));
  const repo = path.join(root, "repo"),
    base = path.join(root, "device");
  fs.mkdirSync(repo);
  fs.mkdirSync(base);
  const token = key();
  fs.writeFileSync(
    path.join(root, "config.toml"),
    auth +
      '[node]\nenabled=false\n[nodes.r]\ntoken_sha256="' +
      hash(token) +
      '"' +
      (secondToken ? '\n[nodes.peer]\ntoken_sha256="' + hash(secondToken) + '"' : ""),
  );
  const server = new Server(0, root, root, { AGENT_TEAM_STUN: "" });
  const url = "127.0.0.1:" + (await server.listening);
  fs.writeFileSync(
    path.join(base, "config.toml"),
    "[server]\nenabled=false\n[node]\nportable=" +
      portable +
      '\nid="r"\ntoken="' +
      token +
      '"\nurl="ws://' +
      url +
      '/api/node"' +
      (shareRepo ? "\n[node.shares.books]\npath=" + JSON.stringify(repo) : "") +
      (portable
        ? '\n[accounts.first]\noauth_token="first-secret"\n[accounts.second]\noauth_token="second-secret"\n'
        : ""),
  );
  const host = new FakeHost();
  const node = new ExecutionNode(base, host);
  const remote = server["remote"]("r")!;
  const nodes = [node];
  let centerOpen = true;
  const closeCenter = () => {
    if (!centerOpen) return;
    centerOpen = false;
    server.close();
  };
  onTestFinished(async () => {
    await vi.waitFor(() => expect(remote.channel["waiting"].size).toBe(0), { interval: 10 });
    for (const n of nodes) n.close();
    closeCenter();
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const wait = (test: () => boolean) =>
    vi.waitFor(() => expect(test(), test.toString()).toBe(true), { interval: 10 });
  await wait(() => remote.connected);
  const projects = server["projects"];
  const create = async (dir = repo) => {
    const prev = host.lastSession;
    const project = projects.create("test", dir, undefined, "r");
    const w = server["workspaces"].get(project.leadWorkspaceId!)!;
    await wait(() => host.lastSession !== prev && !!host.lastSession?.panelTools);
    const s = host.lastSession!;
    const id = w.resolveAgent()!.info.id;
    const tool = (name: string) => s.panelTools!.tools.find((t) => t.name === name)!;
    return { w, id, s, tool, project };
  };
  const down = async () => {
    node["channel"].disconnect();
    await wait(() => !remote.connected);
  };
  const up = () => wait(() => remote.connected);
  return {
    root,
    repo,
    base,
    server,
    projects,
    create,
    host,
    node,
    remote,
    wait,
    down,
    up,
    nodes,
    url,
    closeCenter,
  };
}

it.each([false, true])(
  "reads the usage ledger across real device sockets (portable %s)",
  async (portable) => {
    const { server, node, host, remote, wait, url, create } = await rig(portable);
    let workspaceId: string;
    let agentId: string;
    if (portable) {
      vi.spyOn(host, "getInfo").mockReturnValue({ ...host.getInfo(), taskChat: true });
      node["publish"]();
      await wait(() => remote.settings.taskChat === true);
      const libraries = server["libraries"]!;
      await libraries.route(
        {
          type: "create_task",
          name: "Usage",
          hostId: "r",
          model: "claude-opus-5-5",
        },
        () => {},
      );
      await wait(() => libraries.view().workspaces.length === 1);
      const [workspace] = libraries.view().workspaces;
      workspaceId = workspace.id;
      agentId = workspace.agents[0].id;
    } else {
      const { w, id } = await create();
      workspaceId = w.id;
      agentId = id;
    }
    const login = await fetch("http://" + url + "/login", {
      method: "POST",
      body: "username=tester&password=test",
      redirect: "manual",
    });
    const browser = new WebSocket("ws://" + url, {
      headers: { Cookie: login.headers.get("set-cookie")!.split(";")[0] },
    });
    onTestFinished(() => browser.terminate());
    const receive = (match: (frame: Record<string, unknown>) => boolean) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const listen = (raw: Buffer) => {
          const frame = JSON.parse(raw.toString()) as Record<string, unknown>;
          if (!match(frame)) return;
          browser.off("message", listen);
          resolve(frame);
        };
        browser.on("message", listen);
      });
    await receive((frame) => frame.type === "init");
    const live = receive((frame) => frame.type === "fingerprint_passive");
    const observation: TurnTelemetry = {
      id: randomUUID(),
      backend: "claude",
      timestamp: Date.now(),
      requestedModel: host.lastSession!.getState().config.model ?? null,
      granularity: "turn",
      usage: [
        {
          model: "claude-opus-5-5",
          inputTokens: 4,
          outputTokens: 3,
          cacheReadTokens: 2,
          cacheCreationTokens: 1,
          reasoningTokens: 0,
          completeness: "complete",
        },
      ],
      fingerprint: {
        status: "consistent",
        protocol: "agent-sdk",
        observedModels: ["claude-opus-5-5"],
        usageFields: ["inputTokens"],
        reasoning: null,
        stopReason: "end_turn",
      },
    };
    host.lastSession!.emit("turnTelemetry", observation);
    expect(usageClientReply.parse(await live)).toMatchObject({ workspaceId, agentId });
    const query = async () => {
      const requestId = randomUUID();
      const reply = receive((frame) => frame.requestId === requestId);
      browser.send(
        JSON.stringify({ type: "usage_query", requestId, scope: { kind: "all" }, window: "7d" }),
      );
      return usageClientReply.parse(await reply);
    };
    expect(await query()).toMatchObject({
      type: "usage_result",
      result: {
        turnCount: 1,
        unavailableHosts: [],
        turns: [{ id: observation.id, workspaceId, agentId }],
      },
    });
    node.close();
    await wait(() => !server["remote"]("r")!.connected);
    expect(await query()).toMatchObject({
      type: "usage_result",
      result: { turnCount: portable ? 0 : 1, unavailableHosts: portable ? ["r"] : [] },
    });
  },
  15_000,
);

it("replays SQLite-backed usage from a disconnected node after the center restarts", async () => {
  const { root, base, url, server, node, create, wait, closeCenter } = await rig();
  const { w, s } = await create();
  const channel = node["channel"];
  const closed = once(server["httpServer"], "close");
  channel.disconnect();
  const turn: TurnTelemetry = {
    id: randomUUID(),
    backend: "claude",
    timestamp: Date.now(),
    requestedModel: s.getState().config.model ?? null,
    granularity: "turn",
    usage: [
      {
        model: "claude-opus-5-5",
        inputTokens: 1,
        outputTokens: 2,
        cacheReadTokens: 3,
        cacheCreationTokens: 0,
        reasoningTokens: null,
        completeness: "partial",
      },
    ],
    fingerprint: {
      status: "inconclusive",
      protocol: "agent-sdk",
      observedModels: [],
      usageFields: ["inputTokens"],
      reasoning: null,
      stopReason: "end_turn",
    },
  };
  s.emit("turnTelemetry", turn);
  const center = JSON.stringify(["r", "ws://" + url + "/api/node"]);
  expect(historyOf(base).usageOutbox().first(center)?.turn.id).toBe(turn.id);
  closeCenter();
  await closed;
  const resumed = new Server(Number(url.split(":").at(-1)), root, root, { AGENT_TEAM_STUN: "" });
  onTestFinished(() => resumed.close());
  await resumed.listening;
  await wait(() => resumed["remote"]("r")!.connected);
  await wait(() => !historyOf(base).usageOutbox().first(center));
  expect(
    historyOf(root)
      .usage()
      .read(
        { kind: "session", workspaceId: w.id },
        { start: turn.timestamp, end: turn.timestamp, interval: "hour", zone: "UTC" },
      )
      .map(({ id }) => id),
  ).toEqual([turn.id]);
}, 15_000);

it("allows creation only on a project resolve request sent to the execution node", async () => {
  const { remote, repo } = await rig();
  const request = { root: fs.realpathSync(repo), cwd: "project" };
  const cwd = path.join(request.root, request.cwd);
  await expect(remote.request("resolve", request)).rejects.toThrow("Not a directory");
  expect(fs.existsSync(cwd)).toBe(false);
  await expect(
    remote.request("resolve", { ...request, createIfMissing: true }),
  ).resolves.toMatchObject({ cwd });
  expect(fs.statSync(cwd).isDirectory()).toBe(true);
});

it.each(["project", "worker", "agent", "browser"])(
  "discards a pending folder grant when the %s changes during remote resolution",
  async (change) => {
    const { server, projects, host, node, remote, repo, wait, url } = await rig();
    vi.spyOn(host, "getInfo").mockReturnValue({ ...host.getInfo(), taskChat: true });
    node["publish"]();
    await wait(() => !!remote.settings.taskChat);
    const create = { name: "Reader", hostId: remote.id, model: "claude-opus-5-5" };
    const task = projects.createTask(create);
    const session = task.resolveAgent()!.session;
    const project = change === "worker" ? projects.promoteTask(task.id, "Group") : undefined;
    const request = project
      ? { type: "bind_project_folder", projectId: project.id, path: repo }
      : { type: "promote_task", workspaceId: task.id, name: "Folder", path: repo };
    const login = await fetch("http://" + url + "/login", {
      method: "POST",
      body: "username=tester&password=test",
      redirect: "manual",
    });
    const ui = new WebSocket("ws://" + url, {
      headers: { Cookie: login.headers.get("set-cookie")!.split(";")[0] },
    });
    const errors: string[] = [];
    ui.on("message", (frame: Buffer) => {
      const event = JSON.parse(frame.toString("utf8")) as { type: string; message: string };
      if (event.type === "error") errors.push(event.message);
    });
    onTestFinished(() => ui.terminate());
    await once(ui, "open");
    let resolve!: (value: unknown) => void;
    const pending = new Promise<unknown>((done) => {
      resolve = done;
    });
    const rpc = vi.spyOn(remote, "request").mockReturnValueOnce(pending);
    const routed = vi.spyOn(server["projects"], "promoteTask");
    ui.send(JSON.stringify(request));
    await wait(() => rpc.mock.calls.some(([method]) => method === "resolve"));
    if (change === "project") projects.promoteTask(task.id, "Another group");
    if (change === "agent") task.addAgent("New", create.model, "", "", {});
    const worker = project ? projects.createTask({ ...create, projectId: project.id }) : undefined;
    if (change === "browser") {
      ui.close();
      await once(ui, "close");
      await wait(() => server["uiClients"].size === 0);
    }
    routed.mockClear();
    resolve({ cwd: repo, root: repo });
    if (change !== "browser") await wait(() => errors.length > 0 || !task.task);
    else await new Promise((done) => setImmediate(done));
    expect(task.task).toBe(true);
    expect(task.cwd).toBe("");
    expect(task.resolveAgent()!.session).toBe(session);
    expect(routed).not.toHaveBeenCalled();
    if (change !== "browser") expect(errors).toEqual([expect.stringMatching(/changed/i)]);
    if (worker) expect(worker.task).toBe(true);
    if (change === "browser") expect(projects.list()).toHaveLength(0);
  },
);

it("keeps the portable task but revokes its search grant when the node changes centers", async () => {
  const first = await rig(true, undefined, true);
  const { root, base, repo, server, node, host, remote, wait } = first;
  const second = path.join(root, "second");
  fs.mkdirSync(second);
  const token = key();
  fs.writeFileSync(
    path.join(second, "config.toml"),
    auth + '[node]\nenabled=false\n[nodes.r]\ntoken_sha256="' + hash(token) + '"',
  );
  const next = new Server(0, second, second, { AGENT_TEAM_STUN: "" });
  try {
    const port = await next.listening;
    fs.writeFileSync(path.join(repo, "guide.pdf"), "local bytes");
    const info = host.getInfo();
    vi.spyOn(host, "getInfo").mockReturnValue({ ...info, taskChat: true });
    node["publish"]();
    await wait(() => !!remote.getInfo().taskChat && !!remote.getInfo().shares?.length);
    const version = remote.getInfo().shares![0].version;
    const library = server["libraries"]!;
    await library.route(
      { type: "create_task", name: "Travel", hostId: "r", model: "claude-opus-5-5" },
      () => {},
    );
    await wait(() => library.view().workspaces.length === 1);
    const task = library.view().workspaces[0];
    const session = host.lastSession!;
    const grant = (version: string) => ({
      type: "grant_task_search",
      workspaceId: task.id,
      agentId: task.agents[0].id,
      targets: [{ device: "r", share: "books", version }],
      requestId: 1,
    });
    const owner = {};
    const events: string[] = [];
    server["searches"].route(owner, grant(version), (e) => events.push(e.state));
    await wait(() => events.includes("ready") && !!session.panelTools);
    const stale = session.panelTools!.tools.find((t) => t.name === "find_files")!;
    const pathToConfig = path.join(base, "config.toml");
    fs.writeFileSync(
      pathToConfig,
      fs
        .readFileSync(pathToConfig, "utf8")
        .replace(first.url, "127.0.0.1:" + port)
        .replace(/token="[^"]+"/, 'token="' + token + '"'),
    );
    const nextRemote = next["remote"]("r")!;
    const moved = next["libraries"]!;
    await vi.waitFor(
      () => {
        expect(nextRemote.connected).toBe(true);
        expect(remote.connected).toBe(false);
        expect(moved.view().workspaces.map((w) => w.id)).toEqual([task.id]);
        expect(events).toEqual(["ready", "closed"]);
      },
      { timeout: 6500, interval: 20 },
    );
    expect(host.lastSession).toBe(session);
    expect(session.panelTools).toBeNull();
    expect(moved.view().workspaces[0].agents[0].id).toBe(task.agents[0].id);
    const updated = nextRemote.getInfo().shares![0].version;
    expect(updated).not.toBe(version);
    const refused: string[] = [];
    server["searches"].route(owner, grant(version), (e) => refused.push(e.state));
    next["searches"].route(owner, grant(version), (e) => refused.push(e.state));
    expect(refused).toEqual(["failed", "failed"]);
    const current: string[] = [];
    next["searches"].route(owner, grant(updated), (e) => current.push(e.state));
    await wait(() => current.includes("ready") && !!session.panelTools);
    const fresh = session.panelTools!.tools.find((t) => t.name === "find_files")!;
    await moved.route(
      {
        type: "send_message",
        workspaceId: task.id,
        content: "find the guide",
        clientId: randomUUID(),
      },
      () => {},
    );
    await wait(() => session.isRunning);
    await expect(stale.handler({ name: "guide" })).rejects.toThrow();
    await expect(fresh.handler({ name: "guide" })).resolves.toContain("guide.pdf");
    expect(current).toEqual(["ready", "searching", "done"]);
    next["searches"].close(owner);
  } finally {
    next.close();
  }
}, 15000);

it.each([false, true])(
  "delegates one search from an authorized task to a different node (portable %s)",
  async (portable) => {
    const token = key();
    const { root, host, node, remote, nodes, url, server, wait, projects } = await rig(
      portable,
      token,
    );
    const device = path.join(root, "peer");
    const dir = path.join(device, "docs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "book.pdf"), "never send file text");
    fs.writeFileSync(path.join(dir, ".env.book"), "private");
    fs.writeFileSync(
      path.join(device, "config.toml"),
      '[server]\nenabled=false\n[node]\nid="peer"\ntoken="' +
        token +
        '"\nurl="ws://' +
        url +
        '/api/node"\n[node.shares.books]\npath=' +
        JSON.stringify(dir),
    );
    const other = new FakeHost();
    nodes.push(new ExecutionNode(device, other));
    const info = host.getInfo();
    vi.spyOn(host, "getInfo").mockReturnValue({ ...info, taskChat: true });
    node["publish"]();
    const target = server["remote"]("peer")!;
    await wait(() => !!remote.getInfo().taskChat && !!target.getInfo().shares?.length);
    const create = {
      type: "create_task",
      name: "Find",
      hostId: "r",
      model: "claude-opus-5-5",
      effort: "low",
    };
    let workspaceId: string, agentId: string;
    if (portable) {
      const library = server["libraries"]!;
      await library.route(create, () => {});
      await wait(() => library.view().workspaces.length === 1);
      const task = library.view().workspaces[0];
      workspaceId = task.id;
      agentId = task.agents[0].id;
    } else {
      const task = projects.createTask(create);
      workspaceId = task.id;
      agentId = task.resolveAgent()!.info.id;
    }
    await wait(() => !!host.lastSession);
    const peer = host.lastSession!;
    expect(peer.getState().config.effort).toBe("low");
    const statuses: string[] = [];
    const grants = server["searches"];
    const owner = {};
    const request = {
      type: "grant_task_search",
      workspaceId,
      agentId,
      targets: [{ device: "peer", share: "books", version: target.getInfo().shares![0].version }],
    };
    const updates: unknown[] = [];
    grants.route(owner, { ...request, requestId: 17 }, (e) => {
      statuses.push(e.state);
      updates.push(e);
    });
    await wait(() => statuses.includes("ready") && !!peer.panelTools);
    const search = peer.panelTools!.tools.find((t) => t.name === "find_files")!;
    expect(peer.panelTools!.tools).toHaveLength(1);
    const collision: string[] = [];
    grants.route({}, request, (e) => collision.push(e.state));
    expect(collision).toEqual(["failed"]);
    const msg = {
      type: "send_message",
      workspaceId,
      content: "Find my book",
      clientId: randomUUID(),
    };
    if (portable) await server["libraries"]!.route(msg, () => {});
    else await server["workspaces"].get(workspaceId)!.sendMessage(msg.content);
    await wait(() => peer.isRunning);
    const content = await search.handler({ name: "book" });
    expect(JSON.parse(content)).toMatchObject([
      { device: "peer", status: "done", result: { files: [{ path: "book.pdf", size: 20 }] } },
    ]);
    expect(updates).toContainEqual(
      expect.objectContaining({
        requestId: 17,
        state: "done",
        runs: [
          {
            device: "peer",
            status: "done",
            result: {
              partial: false,
              files: [
                {
                  path: "book.pdf",
                  revision: expect.stringMatching(/^[a-f0-9]{64}$/) as string,
                  size: 20,
                  modified: Number(
                    fs.statSync(path.join(dir, "book.pdf"), { bigint: true }).mtimeMs,
                  ),
                },
              ],
            },
          },
        ],
      }),
    );
    expect(content).not.toContain("revision");
    expect(content).not.toContain("never send");
    expect(content).not.toContain(dir);
    expect(other.lastSession).toBeNull();
    await expect(search.handler({ name: "book" })).rejects.toThrow();
    grants.close(owner);
    await wait(() => !peer.panelTools);
    await expect(search.handler({ name: "book" })).rejects.toThrow();
    expect(statuses).toEqual(["ready", "searching", "done", "closed"]);
  },
  15000,
);
it("delivers only a confirmed PDF by peer and clears temporary files", async () => {
  const token = key();
  const program = pdf.pdfProgram();
  if (process.env.AGENT_TEAM_PDFIMAGES === "/usr/bin/pdfimages")
    expect(program).toBe("/usr/bin/pdfimages");
  const fake = !program;
  const actual = pdf.extractPdf;
  const used: string[] = [];
  const settings = vi.spyOn(pdf, "pdfProgram").mockReturnValue(program ?? "fake");
  const processPdf = vi
    .spyOn(pdf, "extractPdf")
    .mockImplementation((read, exe, dir, input, signal) => {
      used.push(dir);
      expect(fs.readFileSync(input, "utf8")).toBe(tinyPdf());
      return fake
        ? Promise.resolve({ images: ["iVBORw0KGgo="], partial: false })
        : actual(read, exe, dir, input, signal);
    });
  onTestFinished(() => {
    settings.mockRestore();
    processPdf.mockRestore();
  });
  const { root, remote, wait, url, nodes, server } = await rig(false, token);
  const peer = path.join(root, "peer");
  const folder = path.join(peer, "books");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "one.pdf"), tinyPdf());
  fs.writeFileSync(
    path.join(peer, "config.toml"),
    '[server]\nenabled=false\n[node]\nid="peer"\ntoken="' +
      token +
      '"\nurl="ws://' +
      url +
      '/api/node"\n[node.shares.books]\npath=' +
      JSON.stringify(folder),
  );
  nodes.push(new ExecutionNode(peer, new FakeHost()));
  const source = server["remote"]("peer")!;
  await wait(() => !!remote.settings.pdfImages && !!source.settings.shares?.length);
  const ref = { share: "books", version: source.settings.shares![0].version };
  const requester = {};
  const job = { requestId: 17, workspaceId: "task", agentId: "caller" };
  const result = await source.request<{ files: { revision: string }[]; partial: boolean }>(
    "search_metadata",
    {
      ...job,
      requestId: undefined,
      grant: randomUUID(),
      expires: Date.now() + 30000,
      ref,
      filter: { name: "one" },
    },
  );
  const runs = [{ device: "peer", status: "done", result }] as SearchRun[];
  const pdfs = server["searches"]["pdf"];
  pdfs.remember(requester, {
    ...job,
    runs,
    targets: [{ device: "peer", ...ref }],
    expires: Date.now() + 60000,
    live: () => true,
  });
  const params = {
    type: "extract_images",
    ...job,
    device: "peer",
    destination: "r",
    allowRead: true,
    allowExtract: true,
    revision: result.files[0].revision,
  };
  const denied: string[] = [];
  pdfs.run({}, params, (e) => denied.push(e.state));
  pdfs.run(requester, { ...params, revision: "0".repeat(64) }, (e) => denied.push(e.state));
  expect(denied).toEqual(["failed", "failed"]);
  expect(() => pdfs.run(requester, { ...params, allowRead: false }, () => {})).toThrow();
  const sourceRequests = vi.spyOn(source, "request");
  const targetRequests = vi.spyOn(remote, "request");
  const ice = remote.ice;
  const routes: string[] = [];
  remote.ice = (route) => {
    routes.push(route);
    return Promise.reject(new LinkLost());
  };
  const failed: string[] = [];
  try {
    pdfs.run(requester, params, (e) => failed.push(e.state));
    await wait(() => failed.includes("failed"));
    for (const [spy, first] of [
      [sourceRequests, "open"],
      [targetRequests, "create"],
    ] as const) {
      const ops = spy.mock.calls.flatMap(([method, payload]) => {
        if (method !== "pdf_job") return [];
        const job = payload as { op: string; request?: { op: string } };
        return job.op === "transfer" ? [job.request?.op] : [];
      });
      expect.soft(ops).toEqual([first, "cancel"]);
    }
  } finally {
    remote.ice = ice;
    sourceRequests.mockRestore();
    targetRequests.mockRestore();
  }
  expect(routes).toEqual(["direct", "relay"]);
  expect(failed).toEqual(["sending", "failed"]);
  expect(used).toHaveLength(0);
  const updates: string[] = [];
  let images: string[] = [];
  pdfs.run(requester, params, (e) => {
    updates.push(e.state);
    images = e.result?.images ?? [];
  });
  pdfs.run(requester, params, (e) => updates.push(e.state));
  await vi.waitFor(() => expect(updates).toContain("done"), { timeout: 16000 });
  expect(updates).toEqual(["sending", "extracting", "done"]);
  expect(images).toHaveLength(1);
  expect(images[0]).toMatch(/^iVBORw0KGgo/);
  expect(used).toHaveLength(1);
  expect(fs.existsSync(used[0])).toBe(false);
  if (!fake) expect(Buffer.from(images[0], "base64").readUInt32BE(16)).toBe(2);
  pdfs.run(requester, params, (e) => denied.push(e.state));
  expect(denied).toEqual(["failed", "failed", "failed"]);
  for (const action of ["cancel", "revoke"]) {
    const client = {};
    const index = used.length;
    pdfs.remember(client, {
      ...job,
      runs,
      targets: [{ device: "peer", ...ref }],
      expires: Date.now() + 60000,
      live: () => true,
    });
    processPdf.mockImplementationOnce(
      (_read, _exe, dir, _input, signal) =>
        new Promise((resolve) => {
          used.push(dir);
          signal.addEventListener(
            "abort",
            () => resolve({ images: ["iVBORw0KGgo="], partial: false }),
            { once: true },
          );
        }),
    );
    const late: string[] = [];
    pdfs.run(client, params, (e) => late.push(e.state));
    await vi.waitFor(() => expect(used).toHaveLength(index + 1), { timeout: 3500 });
    if (action === "cancel") pdfs.close(client);
    else {
      source.settings.shares = [];
      server["searches"].changed(source);
    }
    await vi.waitFor(() => expect(fs.existsSync(used[index])).toBe(false), { timeout: 3000 });
    expect(late).toEqual(
      action === "cancel" ? ["sending", "extracting"] : ["sending", "extracting", "failed"],
    );
  }
  expect(fs.readFileSync(path.join(folder, "one.pdf"), "utf8")).toBe(tinyPdf());
}, 25000);
it.each(["pooled", "legacy"])(
  "sends files between two execution nodes with a %s receiver without prompting the recipient",
  async (version) => {
    const token = key();
    const { root, repo, url, server, create, nodes, wait, projects } = await rig(false, token);
    const peer = path.join(root, "peer");
    const checkout = path.join(peer, "checkout");
    fs.mkdirSync(checkout, { recursive: true });
    fs.writeFileSync(
      path.join(peer, "config.toml"),
      `[server]\nenabled=false\n[node]\nid="peer"\ntoken="${token}"\nurl="ws://${url}/api/node"`,
    );
    const host = new FakeHost();
    nodes.push(new ExecutionNode(peer, host));
    await wait(() => server["remote"]("peer")!.connected);
    if (version === "legacy") server["remote"]("peer")!.settings.peerPool = undefined;
    for (const id of ["r", "peer"]) expect(await server["remote"](id)!.ice!("direct")).toEqual([]);
    const { tool, w, s } = await create();
    await tool("start_session").handler({
      title: "Receiver",
      host_id: "peer",
      cwd: checkout,
      task: "Work",
    });
    await wait(() => !!host.lastSession?.sent.length);
    const worker = [...server["workspaces"].values()].find((ws) => ws.hostId === "peer")!;
    const session = host.lastSession!;
    const bytes = randomBytes(600_000);
    fs.writeFileSync(path.join(repo, "data.bin"), bytes);
    const calls = ["r", "peer"].map((id) => vi.spyOn(server["remote"](id)!, "request"));
    const send = () => tool("send_file").handler({ session_id: worker.id, path: "data.bin" });
    const result = await send();
    const receipt = JSON.parse(result) as { path: string };
    expect(receipt).toMatchObject({
      from: w.id,
      to: worker.id,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    expect(receipt.path).toMatch(/^\.yoke\/inbox\/[a-f0-9-]+\/data\.bin$/);
    expect(fs.readFileSync(path.join(checkout, receipt.path)).equals(bytes)).toBe(true);
    expect(fs.existsSync(path.join(repo, receipt.path))).toBe(false);
    expect(worker.getMessages().filter((m) => m.content.includes(receipt.path))).toMatchObject([
      { kind: "system", content: "File received " + result },
    ]);
    expect(session.sent).toHaveLength(1);
    const reply = () => session.panelTools!.tools.find((t) => t.name === "send_file");
    const previous = reply()!;
    projects.setReporting(worker.id, false);
    await wait(() => !reply());
    await expect(send()).rejects.toThrow("unavailable");
    await expect(previous.handler({ session_id: "lead", path: "answer.txt" })).rejects.toThrow(
      "unavailable",
    );
    projects.setReporting(worker.id, true);
    await wait(
      () =>
        !!reply() && !(worker.resolveAgent()!.session as { grantPending?: boolean }).grantPending,
    );
    fs.writeFileSync(path.join(checkout, "answer.txt"), "private answer");
    const back = await reply()!.handler({ session_id: "lead", path: "answer.txt" });
    expect(back).not.toContain("private answer");
    expect(
      fs.readFileSync(path.join(repo, (JSON.parse(back) as { path: string }).path), "utf8"),
    ).toBe("private answer");
    expect(s.sent).toHaveLength(0);
    const negotiations = calls
      .flatMap((call) => call.mock.calls)
      .filter(([method]) => method === "peer_pool")
      .map(
        ([, payload]) => payload as { principal?: string; command: { op: string; link: string } },
      );
    if (version === "legacy") {
      expect(negotiations).toEqual([]);
      expect(
        calls.flatMap((call) => call.mock.calls).filter(([method]) => method === "rtc").length,
      ).toBeGreaterThan(0);
      return;
    }
    expect(negotiations.filter((item) => item.command.op === "offer")).toHaveLength(1);
    expect(negotiations.filter((item) => item.command.op === "answer")).toHaveLength(1);
    expect(negotiations.filter((item) => item.command.op === "accept")).toHaveLength(1);
    expect(new Set(negotiations.map((item) => item.command.link)).size).toBe(1);
    expect(
      new Set(
        negotiations.filter((item) => item.command.op === "bind").map((item) => item.principal),
      ).size,
    ).toBe(2);
  },
);
it("refuses a pending send_file when its remote caller is removed", async () => {
  const { create, remote, repo, server, wait } = await rig();
  const { tool, w, id } = await create();
  await tool("start_session").handler({ title: "Receiver", cwd: repo, task: "Work" });
  const target = [...server["workspaces"].values()].find((ws) => ws !== w)!;
  const other = w.addAgent("Other", "claude-opus-5-5", "", "", { backend: "claude" });
  let release!: (value: unknown) => void;
  const gate = new Promise<unknown>((resolve) => {
    release = resolve;
  });
  const request = vi.spyOn(remote, "request").mockReturnValueOnce(gate);
  const pending = tool("send_file").handler({ session_id: target.id, path: "report.txt" });
  await wait(() => request.mock.calls.some(([method]) => method === "transfer"));
  w.removeAgent(id);
  expect(w.agents.has(other.id)).toBe(true);
  release({ op: "open", id: randomUUID(), size: 0 });
  await expect(pending).rejects.toThrow(/permission|unavailable/i);
  expect(fs.existsSync(path.join(repo, ".yoke", "inbox"))).toBe(false);
});
it("reports only CPU and memory counters from connected devices and tolerates older nodes", async () => {
  const { node, remote, down, up, wait } = await rig();
  const metrics = remote.getInfo().metrics!;
  expect(Object.keys(metrics).sort()).toEqual(["cpuUsage", "memTotal", "memUsed"]);
  expect(metrics.cpuUsage).toBeGreaterThanOrEqual(0);
  expect(metrics.cpuUsage).toBeLessThanOrEqual(100);
  expect(metrics.memTotal).toBeGreaterThan(0);
  expect(metrics.memUsed).toBeGreaterThanOrEqual(0);
  expect(metrics.memUsed).toBeLessThanOrEqual(metrics.memTotal);

  const send = async (account: string, counters?: unknown) => {
    node["channel"].notify("settings", {
      accounts: [account],
      defaultAccount: account,
      projects: {},
      quota: [],
      metrics: counters,
    });
    await wait(() => remote.settings.defaultAccount === account);
    return remote.getInfo().metrics;
  };
  const changed = { cpuUsage: 0, memTotal: 1024, memUsed: 256 };
  expect(await send("updated", { ...changed, hostname: "private" })).toEqual(changed);
  expect(await send("legacy")).toBeUndefined();
  expect(await send("overflow", { ...changed, memUsed: 1025 })).toBeUndefined();
  expect(await send("zero", { ...changed, memTotal: 0 })).toBeUndefined();
  expect(await send("invalid", { ...changed, cpuUsage: -1 })).toBeUndefined();
  expect(await send("back", changed)).toEqual(changed);
  await down();
  expect(remote.getInfo().metrics).toBeUndefined();
  await up();
  expect(remote.getInfo().metrics?.memTotal).toBe(metrics.memTotal);
});
it("refreshes counters every ten seconds and does not replay a lost sample on reconnect", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { node, remote, wait } = await rig();
  const reading = { ...node["system"].snapshot(), cpuUsage: 10, memTotal: 101, memUsed: 25 };
  const sample = vi.spyOn(node["system"], "snapshot").mockReturnValue(reading);
  vi.advanceTimersByTime(10000);
  await wait(() => remote.getInfo().metrics?.memTotal === 101);
  expect(sample).toHaveBeenCalledTimes(1);
  expect(remote.getInfo().metrics?.cpuUsage).toBe(10);
  const broadcasts = vi.spyOn(remote, "getInfo");
  sample
    .mockReturnValueOnce({ ...reading, cpuUsage: 20 })
    .mockReturnValue({ ...reading, cpuUsage: 30 });
  vi.spyOn(node["ws"]!, "send").mockImplementationOnce(() => {
    throw Error("sample lost");
  });
  vi.advanceTimersByTime(10000);
  await wait(() => !remote.connected);
  await wait(() => remote.connected && remote.settings.metrics?.cpuUsage === 30);
  const online = broadcasts.mock.results.flatMap((r) =>
    r.type === "return" && r.value.connected ? [r.value.metrics?.cpuUsage] : [],
  );
  expect(online[0]).toBe(30);
});
it("keeps the device account in sync when a portable agent rotates logins", async () => {
  const { base, node, remote, host, wait, create } = await rig(true);
  const source = node["source"]!;
  await remote.request("account", { account: "first" });
  await wait(() => remote.settings.defaultAccount === "first");
  await source.request({ body: { type: "create_workspace", name: "Worker", path: base } });
  const w = source.snapshot().workspaces.find((w) => w.projectLink?.role === "worker")!;
  await source.request({
    body: {
      type: "add_agent",
      name: "Bot",
      avatar: "x",
      color: "red",
      model: "claude-opus-5-5",
      workspaceId: w.id,
    },
  });
  host.lastSession!.emit("rateLimit", { rateLimitType: "seven_day" });
  await wait(() => remote.settings.defaultAccount === "second");
  const { s } = await create();
  expect(s.getState().config.providerEnv?.CLAUDE_CODE_OAUTH_TOKEN).toBe("second-secret");
});
it("rejects reports queued offline before revocation and accepts fresh reports after regrant", async () => {
  const { create, projects, host, down, up, wait, repo, server } = await rig();
  const { tool, s } = await create();
  await tool("start_session").handler({ title: "Worker", host_id: "r", cwd: repo, task: "child" });
  await wait(() => host.lastSession !== s && !!host.lastSession?.sent.length);
  const child = host.lastSession!;
  const report = () => child.panelTools?.tools.find((t) => t.name === "report_progress");
  const worker = [...server["workspaces"].values()].find((w) => w.projectLink?.role === "worker")!;
  await down();
  const old = report()!;
  const rejected = expect(old.handler({ text: "revoked" })).rejects.toThrow(/Tool unavailable/);
  projects.setReporting(worker.id, false);
  projects.setReporting(worker.id, true);
  await Promise.all([up(), rejected]);
  await wait(() => !!report() && report() !== old);
  await report()!.handler({ text: "new grant" });
  await wait(() => s.sent.length > 0);
  expect(s.sent).toHaveLength(1);
  expect(s.sent[0]).toContain("new grant");
});

it("respects the reconnect start slot for queued, forwarded and fresh messages", async () => {
  const { create, base, down, up, wait } = await rig();
  const first = await create(),
    { w, id, s } = await create(base);
  await down();
  await first.w.sendMessage("first");
  await w.sendMessage("step 1");
  const source = w.messages.find((m) => m.content === "step 1")!;
  const resume = vi.spyOn(w, "resumeAfter");
  await up();
  await wait(() => first.s.sent.length === 1);
  expect(resume.mock.calls[0][1]).toBeGreaterThan(10000);
  await w.sendMessage("step 2");
  await w.forwardMessage(source.id, id);
  expect(w.messages.filter((m) => m.status === "queued")).toHaveLength(3);
  expect(s.sent).toEqual([]);
  w.cancelQueued(w.messages.find((m) => m.forwardRef)!.id);
  w.dequeueNext(id);
  expect(source.status).toBe("queued");
  w.resumeAfter(id, 0);
  await wait(() => s.sent.length === 1);
  expect(s.sent).toEqual(["step 1"]);
  s.isRunning = false;
  s.emit("event", { kind: "result", content: "" });
  await wait(() => s.sent.length === 2);
  expect(s.sent).toEqual(["step 1", "step 2"]);
});
function idleOnAbort(s: NonNullable<FakeHost["lastSession"]>) {
  vi.spyOn(s, "abort").mockImplementation(() => {
    s.isRunning = false;
    s.emit("runState", "idle");
  });
}

it("drops buffered deltas after abort while keeping status and the next turn", async () => {
  const { create, wait, down, up } = await rig();
  const { w, s, id } = await create();
  const replies = () => w.messages.filter((m) => m.kind === "agent");
  idleOnAbort(s);
  await w.sendMessage("first");
  s.emit("event", { kind: "text_delta", content: "kept" });
  await wait(() => replies()[0]?.content === "kept");
  await down();
  s.emit("event", { kind: "text_delta", content: "stale" });
  w.abortAgent(id);
  await up();
  await wait(() => !w.resolveAgent()!.session.isRunning);
  expect(replies()).toHaveLength(1);
  expect(replies()[0].status).toBe("done");
  expect(replies()[0].content).toMatch(/^kept.*interrupted/s);
  expect(w.isIdle).toBe(true);
  await w.sendMessage("next");
  s.emit("event", { kind: "text_delta", content: "new" });
  s.isRunning = false;
  s.emit("event", { kind: "result", content: "" });
  await wait(() => w.isIdle);
  expect(replies()).toHaveLength(2);
  expect(replies()[1]).toMatchObject({ status: "done", content: "new" });
});

it("drains a pending delivery when an offline retry has no prompt", async () => {
  const { create, down, up, wait } = await rig();
  const { w, id, s } = await create();
  await down();
  w.pauseAgent(id, Date.now() - 1, true);
  w.deliver("pending", { workspaceId: "other", role: "worker", name: "peer" }, "pending");
  if (!w.retryLast(id)) w.dequeueNext(id);
  await up();
  await wait(() => s.sent.length === 1);
  expect(s.sent).toEqual(["pending"]);
});
function pendingWake(s: NonNullable<FakeHost["lastSession"]>) {
  const pending: string[] = [];
  Object.defineProperty(s, "wakeDue", { get: () => !s.isRunning && pending.length > 0 });
  Object.assign(s, {
    takeWake: () => {
      const prompt = pending.shift();
      return prompt ? { prompt, reason: prompt, banner: "finished " + prompt } : null;
    },
  });
  return pending;
}

it.each(["buffered", "queued"])("discards a %s wake on hard abort", async (mode) => {
  const { create, down, up, wait } = await rig();
  const { s, w, id } = await create();
  const session = w.resolveAgent()!.session;
  const pending = pendingWake(s);
  idleOnAbort(s);
  await w.sendMessage("first");
  await down();
  s.isRunning = false;
  if (mode === "queued") {
    s.emit("event", { kind: "result", content: "" });
    pending.push("second");
    s.emit("wakeDue");
  }
  pending.push("cancelled");
  s.emit("wakeDue");
  if (mode === "queued") {
    await up();
    await wait(() => s.sent.length === 2 && !!session.wakeDue);
  }
  w.abortAgent(id);
  if (mode === "buffered") await up();
  await wait(() => (!s.isRunning && !session.isRunning) || s.sent.includes("cancelled"));
  expect(s.sent).not.toContain("cancelled");
  expect(session.wakeDue).toBe(false);
  expect(w.isIdle).toBe(true);
});

it("acknowledges a buffered steer after abort without reopening the reply", async () => {
  const { create, down, up, wait } = await rig();
  const { s, w, id } = await create();
  Object.assign(s, { steer: () => Promise.resolve(true) });
  idleOnAbort(s);
  await w.sendMessage("first");
  await w.sendMessage("steer");
  const msg = w.messages.find((m) => m.content === "steer")!;
  expect(msg.steering).toBe(true);
  await down();
  s.emit("steered", msg.id);
  w.abortAgent(id);
  await up();
  await wait(() => !w.resolveAgent()!.session.isRunning);
  expect(msg.status).toBe("done");
  expect(msg.steering).toBeUndefined();
  expect(w.messages.filter((m) => m.kind === "agent")).toHaveLength(1);
  expect(w.isIdle).toBe(true);
});

it("closes the original task card when abort emits subagent_done", async () => {
  const { create, wait } = await rig();
  const { s, w, id } = await create();
  const task = { taskId: "task", description: "job" };
  vi.spyOn(s, "abort").mockImplementation(() => {
    s.emit("event", {
      kind: "subagent_done",
      content: "",
      subagent: { taskId: "unknown", status: "stopped" },
    });
    s.emit("event", {
      kind: "subagent_done",
      content: "",
      toolUseId: "call",
      subagent: { ...task, status: "stopped" },
    });
    s.isRunning = false;
    s.emit("runState", "idle");
  });
  await w.sendMessage("first");
  s.emit("event", {
    kind: "subagent_start",
    content: "job",
    toolUseId: "call",
    subagent: { ...task, status: "running" },
  });
  const card = () => w.messages.find((m) => m.kind === "agent")?.events?.[0].subagent;
  await wait(() => card()?.status === "running");
  w.abortAgent(id);
  await wait(() => !w.resolveAgent()!.session.isRunning);
  expect(card()?.status).toBe("stopped");
  expect(w.isIdle).toBe(true);
});

it("delivers a task that ended mid-turn from the terminal snapshot without a wakeDue event", async () => {
  const { create, wait } = await rig();
  const { s, w } = await create();
  const pending = pendingWake(s);
  await w.sendMessage("foreground");
  pending.push("finished task");
  s.isRunning = false;
  s.emit("event", { kind: "result", content: "" });
  s.emit("runState", "idle");
  await wait(() => s.sent.length === 2);
  expect(s.sent).toEqual(["foreground", "finished task"]);
  expect(w.messages.at(-1)?.events?.[0]).toMatchObject({
    kind: "notice",
    level: "wakeup",
    content: "finished finished task",
  });
  expect(pending).toEqual([]);
});

it("retains both offline wake-ups and sends them in order after reconnect", async () => {
  const { create, wait, down, up } = await rig();
  const { s } = await create();
  const pending = pendingWake(s);
  await down();
  for (const result of ["first", "second"]) {
    pending.push(result);
    s.emit("wakeDue");
  }
  await up();
  await wait(() => s.sent.length > 0);
  expect(s.sent).toEqual(["first"]);
  s.isRunning = false;
  s.emit("event", { kind: "result", content: "" });
  await wait(() => s.sent.length === 2);
  expect(s.sent).toEqual(["first", "second"]);
});

function holdNextSend(s: FakeSession) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const send = s.send.bind(s);
  vi.spyOn(s, "send").mockImplementationOnce((prompt) => {
    void send(prompt);
    return held;
  });
  return release;
}

it("accepts the next turn while the device holds its previous send open", async () => {
  const { create, wait } = await rig();
  const { w, s } = await create();
  const release = holdNextSend(s);
  const first = w.sendMessage("held");
  await wait(() => s.isRunning);
  s.isRunning = false;
  s.emit("runState", "waiting");
  const info = () => w.getInfo().agents[0];
  await wait(() => info().state === "waiting");
  expect(info().busy).toBe(false);
  await w.sendMessage("next");
  release();
  await first;
  expect(s.sent).toEqual(["held", "next"]);
  expect(info().busy).toBe(true);
});
it.each(["start_session", "write_issues", "write_objective"] as const)(
  "rejects a removed lead agent's pending %s even with another member",
  async (name) => {
    const { create, remote, repo, server, host, wait, projects } = await rig();
    const { tool, w, id, s } = await create();
    await tool("write_issue_group").handler({ module: "core", title: "Core" });
    const other = w.addAgent("Other", "claude-opus-5-5", "", "", { backend: "claude" });
    await wait(() => host.lastSession !== s);
    const survivor = host.lastSession;
    let release!: (value: unknown) => void;
    const gate = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    const request = vi.spyOn(remote, "request").mockReturnValueOnce(gate);
    const start = name === "start_session";
    const pending = tool(name).handler(
      start
        ? { title: "late", cwd: repo, task: "late worker" }
        : name === "write_issues"
          ? { issues: [{ module: "core", text: "late issue" }] }
          : { id: "test/late", title: "Late", goal: "late", context: "late context" },
    );
    await wait(() => request.mock.calls.length === 1);
    expect(request).toHaveBeenCalledWith(start ? "resolve" : "head", expect.anything());
    w.removeAgent(id);
    expect(w.agents.has(other.id)).toBe(true);
    release(start ? { cwd: repo } : "commit");
    await expect(pending).rejects.toThrow(/permission|unavailable/i);
    expect(server["workspaces"].size).toBe(1);
    expect(host.lastSession).toBe(survivor);
    expect(JSON.stringify(projects.issueSets())).not.toContain("late issue");
    expect(projects.list()[0].objectives).toEqual([]);
  },
);
it("drops an old send receipt after the next turn starts, even without a center", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "node-turn-"));
  const offline = vi
    .spyOn(ExecutionNode.prototype as unknown as { connect(): void }, "connect")
    .mockImplementation(() => {});
  onTestFinished(() => {
    offline.mockRestore();
    fs.rmSync(base, { recursive: true, force: true });
  });
  fs.writeFileSync(
    path.join(base, "config.toml"),
    `[server]\nenabled=false\n[node]\nid="test"\nurl="ws://127.0.0.1:1/api/node"\ntoken="${key()}"\n`,
  );
  const host = new FakeHost();
  const node = new ExecutionNode(base, host, { autoStart: false });
  onTestFinished(() => node.close());
  const notify = vi.spyOn(node["channel"], "notify").mockImplementation(() => {});
  const id = "worker";
  const state = host.createSession(id, { cwd: base }).getState();
  node["handle"]("restore", { id, state });
  const session = host.lastSession!;
  const release = holdNextSend(session);
  const start = (turn: number) =>
    node["handle"]("action", { id, action: "send", args: ["work", {}, turn] });
  const first = start(7);
  Object.assign(session, { isRunning: false, runState: "waiting" });
  session.emit("runState", "waiting");
  expect(notify.mock.lastCall?.[1]).toMatchObject({
    turn: 7,
    status: { running: false, runState: "waiting" },
  });
  Object.assign(session, { runState: "working" });
  await start(8);
  expect(notify.mock.lastCall?.[1]).toMatchObject({ turn: 8, status: { running: true } });
  notify.mockClear();
  release();
  await first;
  expect(notify).not.toHaveBeenCalled();
  await expect(start(9)).rejects.toThrow("Session is busy");
});

it.each(["waiting", "sleeping"] as const)(
  "keeps the device %s state when the previous send resolves",
  async (state) => {
    const { create, wait } = await rig();
    const { s, w } = await create();
    const release = holdNextSend(s);
    const first = w.sendMessage("held");
    await wait(() => s.isRunning);
    Object.assign(s, { isRunning: false, runState: state });
    s.emit("event", { kind: "result", content: "" });
    s.emit("runState", state);
    await wait(() => w.getInfo().agents[0].state === state);
    release();
    await first;
    expect(w.getInfo().agents[0].state).toBe(state);
    expect(w.isIdle).toBe(state === "sleeping");
    expect(w.isQuiet).toBe(false);
  },
);

it.each(["caller", "renamed caller", "other"] as const)(
  "checks the local lead caller while resolving a remote worker after removing %s",
  async (removed) => {
    const { server, host, repo, projects, remote, wait } = await rig();
    const local = new FakeHost();
    server["hostRegistry"].register(local);
    const project = projects.create("mixed", repo, undefined, "local");
    const lead = server["workspaces"].get(project.leadWorkspaceId!)!;
    const caller = local.lastSession!;
    const id = lead.resolveAgent()!.info.id;
    server["addAgentTo"](lead, "Other", "claude-opus-5-5", "", "");
    const other = [...lead.agents.keys()].find((k) => k !== id)!;
    if (removed === "renamed caller") projects.rename(project.id, "renamed");
    const start = caller.panelTools!.tools.find((t) => t.name === "start_session")!;
    let release!: (value: { cwd: string }) => void;
    const gate = new Promise<{ cwd: string }>((resolve) => {
      release = resolve;
    });
    const request = vi.spyOn(remote, "request").mockReturnValueOnce(gate);
    const pending = start.handler({ title: "late", cwd: repo, host_id: "r", task: "late worker" });
    await wait(() => request.mock.calls.length === 1);
    expect(request).toHaveBeenCalledWith("resolve", expect.anything());
    lead.removeAgent(removed === "other" ? other : id);
    expect(lead.agents.size).toBe(1);
    release({ cwd: repo });
    if (removed === "other") {
      await expect(pending).resolves.toContain("Started session");
      await wait(() => !!host.lastSession?.sent.length);
      expect(host.lastSession!.sent).toEqual(["[From the project lead]\n\nlate worker"]);
    } else {
      await expect(pending).rejects.toThrow(/permission|unavailable/i);
      expect(server["workspaces"].size).toBe(1);
      expect(host.lastSession).toBeNull();
    }
  },
);
it("rejects a worker if its project disappears while resolving the directory", async () => {
  const { create, projects, remote, repo, server, host } = await rig();
  const { tool, project, s } = await create();
  let resume!: (value: { cwd: string }) => void;
  const gate = new Promise<{ cwd: string }>((resolve) => {
    resume = resolve;
  });
  const request = vi.spyOn(remote, "request").mockReturnValueOnce(gate);
  const start = tool("start_session").handler({ title: "late", cwd: repo, task: "late worker" });
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith("resolve", expect.anything()));
  projects.delete(project.id);
  resume({ cwd: repo });
  await expect(start).rejects.toThrow();
  expect(server["workspaces"].size).toBe(0);
  expect(host.lastSession).toBe(s);
});
it.each(["working", "waiting"])(
  "resets %s and stale activity on device replacement",
  async (state) => {
    const { create, wait, node, nodes, base, remote, up } = await rig();
    const { w, s } = await create();
    s.isRunning = state === "working";
    s.emit("runState", state);
    s.emit("activity", "reading files");
    const info = () => w.getInfo().agents[0];
    await wait(() => info().activity === "reading files" && info().state === state);
    node.close();
    await wait(() => !remote.connected);
    if (state === "working") await w.sendMessage("queued");
    const next = new FakeHost();
    nodes.push(new ExecutionNode(base, next));
    await up();
    expect(info()).toMatchObject({ activity: null, state: "idle", busy: false });
    if (state === "working") await wait(() => next.lastSession?.sent[0] === "queued");
    else expect(w.isQuiet).toBe(true);
  },
);
it.each(["file", "dirs", "resolve", "git", "pr", "trees", "head", "since"])(
  "cancels an in-flight %s request on disconnect",
  async (method) => {
    const { node, remote, wait } = await rig();
    let received = false;
    let release!: () => void;
    const pending = new Promise<void>((r) => {
      release = r;
    });
    const handle = node["channel"]["handle"];
    node["channel"]["handle"] = (action, payload) => {
      if (action !== method) return handle(action, payload);
      received = true;
      return pending;
    };
    const result = remote.request(method, {}).then(
      () => "answered",
      (e: unknown) => (e instanceof Error ? e.name : "invalid"),
    );
    await wait(() => received);
    remote.channel.disconnect();
    try {
      expect(remote.channel["waiting"].size).toBe(0);
      expect(await result).toBe("DeviceUnavailable");
    } finally {
      release();
    }
  },
);
it("round trips nested note names", async () => {
  const { create } = await rig();
  const { tool } = await create();
  const notes = tool("project_notes");
  await notes.handler({ file: "rules/cli.md", content: "shared" });
  const file = await notes.handler({});
  expect(file).toBe("rules/cli.md");
  expect(await notes.handler({ file })).toBe("shared");
});
it("resolves remote repository suffixes, ambiguities and workspace notes before shared notes", async () => {
  const { create, repo, url } = await rig();
  const { tool, w, project } = await create();
  for (const dir of ["src", "lib", "notes"]) fs.mkdirSync(path.join(repo, dir));
  for (const file of ["src/panel.ts", "lib/a.ts", "src/a.ts", "notes/work.md"])
    fs.writeFileSync(path.join(repo, file), "repository");
  execFileSync("git", ["init", "-q", repo]);
  const login = await fetch("http://" + url + "/login", {
    method: "POST",
    body: "username=tester&password=test",
    redirect: "manual",
  });
  const read = async (p: string, ws = false) => {
    const response = await fetch(
      "http://" + url + "/api/file?" + (ws ? "ws=" + w.id : "project=" + project.id) + "&path=" + p,
      { headers: { cookie: login.headers.get("set-cookie")!.split(";")[0] } },
    );
    const data: unknown = await response.json();
    return { status: response.status, data };
  };
  const notes = tool("project_notes");
  await notes.handler({ file: "work.md", content: "shared" });
  await notes.handler({ file: "other.md", content: "fallback" });
  expect(await read("notes/work.md", true)).toMatchObject({ data: { content: "repository" } });
  expect(await read("notes/work.md")).toMatchObject({ data: { content: "shared" } });
  expect(await read("notes/other.md", true)).toMatchObject({ data: { content: "fallback" } });
  expect(await read("panel.ts")).toMatchObject({ data: { ref: "src/panel.ts" } });
  expect(await read("a.ts")).toMatchObject({
    status: 404,
    data: { candidates: ["lib/a.ts", "src/a.ts"] },
  });
  expect(await read("other.md")).toMatchObject({ data: { ref: "notes/other.md" } });
  expect(await read("work.md")).toMatchObject({
    status: 404,
    data: { candidates: ["./notes/work.md", "notes/work.md"] },
  });
  expect(await read("./notes/work.md")).toMatchObject({
    data: { content: "repository", ref: "./notes/work.md" },
  });
});

it.each(["disconnect", "timeout"])(
  "expires settings on %s without replaying a write or losing the next command",
  async (reason) => {
    const { remote, node, wait, up, repo } = await rig();
    const channel = remote.channel;

    const handle = node["channel"]["handle"];
    const methods: string[] = [];
    let release!: (data: unknown) => void;
    const delayed = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    node["channel"]["handle"] = (method, payload) => {
      methods.push(method);
      return method === "settings" ? delayed : handle(method, payload);
    };
    const result =
      reason === "disconnect"
        ? remote.request("settings", { body: {} })
        : channel.call("settings", { body: {} }, 100);
    const rejected = expect(result).rejects.toThrow(/unknown/);
    await wait(() => methods.includes("settings"));
    if (reason === "disconnect") channel.disconnect();
    await rejected;
    release({ late: true });
    await up();
    expect(await remote.request("resolve", { cwd: repo })).toBeTruthy();
    expect(methods.filter((m) => m === "settings")).toHaveLength(1);
    expect(channel["waiting"].size).toBe(0);
  },
);
