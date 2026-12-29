import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import WebSocket from "ws";
import { z } from "zod";
import { ExecutionNode } from "./device-runtime";
import { FakeHost } from "../server/tests/fakes";

process.env.VITEST = "1";
process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";
process.env.WRANGLER_SEND_METRICS = "false";

type Runtime = { port: number; stop(): Promise<void> };
type Wrangler = { unstable_dev(entry: string, options: Record<string, unknown>): Promise<Runtime> };
type Message = { kind: string; content: string; status: string; id: string };
type Frame = {
  type: string;
  config?: { models: { id: string; backend: string }[] };
  hosts?: { id: string; connected: boolean }[];
  workspace?: { id: string; name: string; hostId: string; projectLink?: { role: string } };
  workspaceId?: string;
  message?: Message;
  messages?: Message[];
  status?: string;
  content?: string;
};
const secret = () => randomBytes(32).toString("base64url");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const ticket = z.object({
  port: z.int().min(1024).max(65535),
  token: z.string().regex(/^[\w-]{43}$/),
  expires: z.int(),
});
let phase = "arguments";
let stopped = false;
process.once("SIGINT", () => {
  stopped = true;
});
process.once("SIGTERM", () => {
  stopped = true;
});

async function attach(root: string, id: string, port: number, token: string) {
  const base = join(root, "device");
  const cwd = join(root, "workspace");
  await mkdir(base);
  await mkdir(cwd);
  await writeFile(
    join(base, "config.toml"),
    '[server]\nenabled=false\n[node]\nid="' +
      id +
      '"\nurl="ws://127.0.0.1:' +
      port +
      '/api/node"\ntoken="' +
      token +
      '"\n',
    { mode: 0o600, flag: "wx" },
  );
  const host = new FakeHost();
  const restore = host.restoreSession.bind(host);
  let calls = 0;
  host.restoreSession = (...args) => {
    const session = restore(...args);
    const fake = host.lastSession!;
    const send = session.send.bind(session);
    session.send = async (prompt) => {
      await send(prompt);
      calls++;
      fake.sent.length = 0;
      setTimeout(() => {
        if (prompt.startsWith("flight-")) node["channel"].disconnect();
        fake.emit("event", { kind: "text_delta", content: "reply-" + prompt });
        fake.isRunning = false;
        fake.emit("event", { kind: "result", content: "" });
      }, 80);
    };
    return session;
  };
  const node = new ExecutionNode(base, host);
  return { cwd, node, calls: () => calls };
}

async function peer(root: string, file: string) {
  phase = "peer-ticket";
  const { port, token, expires } = ticket.parse(JSON.parse(await readFile(file, "utf8")));
  if (expires <= Date.now() || expires - Date.now() > 49 * 3600000) throw Error();
  if (port === 9800) throw Error();
  await writeFile(file + ".ready", JSON.stringify({ cwd: join(root, "workspace") }), {
    flag: "wx",
    mode: 0o600,
  });
  const { node } = await attach(root, "peer", port, token);
  try {
    while (!stopped && Date.now() < expires) {
      await sleep(1000);
      if (
        !(await readFile(file).then(
          () => true,
          () => false,
        ))
      )
        break;
    }
  } finally {
    node.close();
  }
}

async function start(root: string, tokens: Record<string, string>, password: string) {
  const load = createRequire(__filename);
  const wrangler = load(
    load.resolve("wrangler", { paths: process.env.PATH?.split(delimiter) }),
  ) as Wrangler;
  return wrangler.unstable_dev("server/cloudflare/worker.ts", {
    config: "server/cloudflare/wrangler.jsonc",
    ip: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    local: true,
    persist: true,
    persistTo: join(root, "storage"),
    logLevel: "error",
    vars: {
      PANEL_TOKEN: password,
      NODE_HASHES: JSON.stringify(
        Object.fromEntries(Object.entries(tokens).map(([id, token]) => [id, hash(token)])),
      ),
    },
    envFiles: [],
    experimental: {
      disableDevRegistry: true,
      disableExperimentalWarning: true,
      watch: false,
      showInteractiveDevSession: false,
    },
  });
}

async function run(
  root: string,
  seconds: number,
  interval: number,
  withPeer: boolean,
  file: string,
) {
  const out = await open(file, "wx", 0o600);
  console.log("Stats", file);
  const started = Date.now();
  const stats = {
    cycles: 0,
    created: 0,
    completed: 0,
    queued: 0,
    inFlight: 0,
    recovered: 0,
    maxMs: 0,
  };
  const record = async (state: string) => {
    const line = JSON.stringify({
      time: new Date().toISOString(),
      elapsedMs: Date.now() - started,
      state,
      phase,
      ...stats,
    });
    await out.write(line + "\n");
    if (state === "alarm") console.error(line);
    else console.log(line);
  };
  let worker: Runtime | undefined;
  let local: Awaited<ReturnType<typeof attach>> | undefined;
  let socket: WebSocket | undefined;
  try {
    phase = "workerd";
    await record("starting");
    const password = secret();
    const tokens: Record<string, string> = { primary: secret() };
    if (withPeer) tokens.peer = secret();
    worker = await start(root, tokens, password);
    const { port } = worker;
    const frames: Frame[] = [];
    const online = new Map<string, boolean>();
    let fault = "";
    let expectedDrop = false;
    const check = () => {
      if (fault) {
        phase = fault;
        throw Error();
      }
    };
    const wait = async (label: string, ready: () => boolean, timeout = 15000) => {
      phase = label;
      const end = Date.now() + timeout;
      while (!ready()) {
        if (stopped) throw Error();
        check();
        if (Date.now() >= end) throw Error();
        await sleep(25);
      }
      check();
    };
    const connect = async () => {
      frames.length = 0;
      online.clear();
      const ui = new WebSocket("ws://127.0.0.1:" + port, {
        origin: "http://127.0.0.1:" + port,
        headers: { Authorization: "Basic " + Buffer.from("panel:" + password).toString("base64") },
        handshakeTimeout: 10000,
      });
      socket = ui;
      ui.on("error", () => {
        if (ui === socket) fault = "transport";
      });
      ui.on("close", () => {
        if (ui === socket) fault = "unexpected-close";
      });
      ui.on("message", (raw) => {
        if (ui !== socket) return;
        try {
          const f = JSON.parse((raw as Buffer).toString()) as Frame;
          if (f.type === "error" || f.status === "error" || f.message?.status === "error")
            fault = "server-error";
          if (f.hosts)
            for (const h of f.hosts) {
              if (!h.connected && online.get(h.id) && !(h.id === "primary" && expectedDrop))
                fault = "unexpected-offline";
              online.set(h.id, h.connected);
            }
          frames.push(f);
          if (frames.length > 256) frames.shift();
        } catch {
          fault = "invalid-frame";
        }
      });
      await wait("init", () => frames[0]?.type === "init");
    };
    const send = (type: string, fields: object = {}) =>
      socket!.send(JSON.stringify({ type, ...fields }));
    await connect();
    const model = frames[0].config?.models.find((m) => m.backend === "codex")?.id;
    if (!model) throw Error();
    local = await attach(root, "primary", port, tokens.primary);
    const devices = new Map([["primary", local.cwd]]);
    await wait("primary-online", () => !!online.get("primary"));
    if (withPeer) {
      const path = join(root, "peer.json");
      await writeFile(
        path,
        JSON.stringify({ port, token: tokens.peer, expires: Date.now() + (seconds + 600) * 1000 }),
        { mode: 0o600, flag: "wx" },
      );
      console.log("Local peer handoff --node", path);
      await wait("peer-online", () => !!online.get("peer"), 120000);
      const { cwd } = z
        .object({ cwd: z.string().min(1) })
        .parse(JSON.parse(await readFile(path + ".ready", "utf8")));
      devices.set("peer", cwd);
    }
    const workspaces = new Map<string, string>();
    for (const [hostId, path] of devices) {
      frames.length = 0;
      const name = "Soak-" + hostId;
      send("create_workspace", { hostId, name, path });
      const named = () =>
        frames.find((f) => f.type === "workspace_created" && f.workspace?.name === name)?.workspace;
      await wait("create-worker", () => !!named());
      const w = named()!;
      if (
        w.hostId !== hostId ||
        w.projectLink?.role !== "worker" ||
        !frames.some(
          (f) =>
            f.workspace?.projectLink?.role === "lead" &&
            f.workspace.name !== name &&
            f.workspace.hostId === hostId,
        )
      )
        throw Error();
      workspaces.set(hostId, w.id);
      send("add_agent", { workspaceId: w.id, name: "Synthetic", model });
      await wait("add-agent", () =>
        frames.some((f) => f.type === "agent_added" && f.workspaceId === w.id),
      );
      stats.created++;
    }
    const startAt = Date.now();
    let lastLog = 0;
    do {
      const cycle = ++stats.cycles;
      for (const [hostId, workspaceId] of workspaces) {
        for (const kind of hostId === "primary" && cycle % 10 === 1
          ? ["normal", "queue", "flight"]
          : ["normal"]) {
          frames.length = 0;
          send("ping");
          await wait("heartbeat", () => frames.some((f) => f.type === "pong"));
          const ts = Date.now();
          const before = local.calls();
          const content = kind + "-" + hostId + "-" + cycle;
          const reply = "reply-" + content;
          expectedDrop = kind !== "normal";
          if (kind === "queue") {
            for (let i = 0; i < 2; i++) local.node["channel"].recordFailure(0); // Allow at least a second to queue offline.
            local.node["channel"].disconnect();
            await wait("queue-offline", () => online.get(hostId) === false);
          }
          send("send_message", { workspaceId, content });
          const here = (f: Frame) => f.workspaceId === workspaceId;
          await wait("echo", () =>
            frames.some(
              (f) =>
                here(f) &&
                f.type === "new_message" &&
                f.message?.kind === "user" &&
                f.message.content === content &&
                f.message.status === (kind === "queue" ? "queued" : "done"),
            ),
          );
          if (kind === "flight")
            await wait("in-flight-offline", () => online.get(hostId) === false);
          if (expectedDrop) {
            await wait("reconnect", () => online.get(hostId) === true);
            expectedDrop = false;
            stats.recovered++;
          }
          await wait("result", () =>
            frames.some(
              (f) =>
                here(f) && f.type === "message_done" && f.content === reply && f.status === "done",
            ),
          );
          await wait("idle", () => frames.some((f) => here(f) && f.type === "agent_idle"));
          if (kind === "flight") {
            const previous = socket;
            socket = undefined;
            previous?.terminate();
            await connect();
            await wait("panel-reconnect", () => [...devices.keys()].every((id) => online.get(id)));
          }
          send("load_messages", { workspaceId, limit: 12 });
          const history = () =>
            frames.find((f) => here(f) && f.type === "workspace_messages")?.messages;
          await wait("history", () => !!history());
          const page = history()!;
          phase = "consistency";
          if (
            page.some((m) => m.status !== "done") ||
            page.filter((m) => m.kind === "user" && m.content === content).length !== 1 ||
            page.filter((m) => m.kind === "agent" && m.content === reply).length !== 1 ||
            local.calls() - before !== (hostId === "primary" ? 1 : 0)
          )
            throw Error();
          stats.completed++;
          if (kind === "flight") stats.inFlight++;
          if (kind === "queue") stats.queued++;
          stats.maxMs = Math.max(stats.maxMs, Date.now() - ts);
        }
      }
      if (Date.now() - lastLog >= 60000) {
        phase = "checkpoint";
        await record("running");
        lastLog = Date.now();
      }
      const next = Math.min(startAt + seconds * 1000, Date.now() + interval * 1000);
      while (!stopped && Date.now() < next) {
        await sleep(Math.min(1000, next - Date.now()));
        check();
      }
    } while (!stopped && Date.now() - startAt < seconds * 1000);
    phase = "finished";
    await record(stopped ? "interrupted" : "passed");
    if (stopped) process.exitCode = 130;
  } catch {
    if (stopped) {
      await record("interrupted");
      process.exitCode = 130;
    } else {
      await record("alarm");
      throw Error();
    }
  } finally {
    local?.node.close();
    socket?.terminate();
    await out.close();
    await worker?.stop();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      duration: { type: "string", default: "30" },
      interval: { type: "string", default: "5" },
      stats: { type: "string" },
      peer: { type: "boolean" },
      node: { type: "string" },
    },
  });
  const seconds = z.coerce
    .number()
    .int()
    .min(1)
    .max(48 * 3600)
    .parse(values.duration);
  const interval = z.coerce.number().int().min(1).max(3600).parse(values.interval);
  const root = await mkdtemp(join(tmpdir(), "agent-team-soak-"));
  try {
    if (values.node !== undefined) await peer(root, values.node);
    else
      await run(
        root,
        seconds,
        interval,
        !!values.peer,
        values.stats ?? "soak-" + randomUUID() + ".jsonl",
      );
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
void main().catch(() => {
  console.error("Soak failed during", phase);
  process.exitCode = 1;
});
