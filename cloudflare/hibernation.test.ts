import assert from "node:assert/strict";
import { randomBytes, createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import WebSocket from "ws";
type Wrangler = {
  unstable_dev(
    entry: string,
    options: Record<string, unknown>,
  ): Promise<{ port: number; stop(): Promise<void> }>;
};
const key = () => randomBytes(32).toString("base64url");
const wait = async (check: () => boolean) => {
  for (let i = 0; i < 250; i++) {
    if (check()) return;
    await sleep(20);
  }
  assert.fail(check.toString());
};

void test(
  "browser pings bypass the object, a sleeping browser resumes without another init, and devices stay resident",
  { timeout: 65000 },
  async (t) => {
    process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";
    const root = await mkdtemp(join(tmpdir(), "hibernation-"));
    const token = key(),
      password = key();
    const load = createRequire(__filename);
    const wrangler = load(
      load.resolve("wrangler", { paths: process.env.PATH?.split(delimiter) }),
    ) as Wrangler;
    const worker = await wrangler.unstable_dev("cloudflare/hibernation.test-worker.ts", {
      config: "cloudflare/wrangler.jsonc",
      ip: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      local: true,
      persistTo: root,
      logLevel: "error",
      envFiles: [],
      vars: {
        PANEL_TOKEN: password,
        NODE_HASHES: JSON.stringify({ desktop: createHash("sha256").update(token).digest("hex") }),
      },
      experimental: {
        disableDevRegistry: true,
        disableExperimentalWarning: true,
        watch: false,
        showInteractiveDevSession: false,
      },
    });
    const sockets: WebSocket[] = [];
    t.after(async () => {
      for (const s of sockets) s.terminate();
      await worker.stop();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    });
    const origin = "http://127.0.0.1:" + worker.port;
    const url = "ws://127.0.0.1:" + worker.port;
    const headers = {
      Authorization: "Basic " + Buffer.from("panel:" + password).toString("base64"),
    };
    const probe = async () =>
      (await (await fetch(origin + "/api/probe", { headers })).json()) as {
        instance: string;
        count: number;
        auto: number;
      };
    const ui = new WebSocket(url, { headers, origin });
    sockets.push(ui);
    const frames: string[] = [];
    ui.on("message", (raw) =>
      frames.push((JSON.parse((raw as Buffer).toString()) as { type: string }).type),
    );
    await wait(() => frames.includes("init"));
    const before = await probe();
    assert.equal(before.count, 1);
    const retired = new WebSocket(url + "/?retired", { headers, origin });
    sockets.push(retired);
    await once(retired, "open");
    const retiredClose = once(retired, "close");
    await sleep(13000);
    ui.send(JSON.stringify({ type: "ping" }));
    await wait(() => frames.includes("pong"));
    ui.send(JSON.stringify({ type: "search", query: "nothing" }));
    await wait(() => frames.includes("search_results"));
    const after = await probe();
    assert.equal(after.count, 1);
    assert.equal(after.auto, 1);
    assert.notEqual(after.instance, before.instance);
    assert.equal(frames.filter((x) => x === "init").length, 1);
    const node = new WebSocket(url + "/api/node", {
      headers: { "x-agent-node": "desktop", Authorization: "Bearer " + token },
    });
    sockets.push(node);
    const received: string[] = [];
    node.on("message", (raw) => received.push((raw as Buffer).toString()));
    await wait(() => received.length === 1);
    const epoch = randomUUID();
    const center = (JSON.parse(received[0]) as { epoch: string }).epoch;
    node.send(JSON.stringify({ epoch, received: 0 }));
    node.send(
      JSON.stringify({
        seq: 1,
        method: "settings",
        payload: { accounts: [], projects: {}, defaultAccount: null, quota: [] },
      }),
    );
    await wait(() => received.includes('{"ack":1}'));
    ui.send(JSON.stringify({ type: "list_dirs", hostId: "desktop", prefix: "/idle" }));
    await wait(() => received.some((x) => x.includes('"method":"dirs"')));
    const request = JSON.parse(received.find((x) => x.includes('"method":"dirs"'))!) as {
      id: string;
      seq: number;
    };
    await sleep(11000);
    node.send(JSON.stringify({ ack: request.seq }));
    node.send(JSON.stringify({ seq: 2, id: request.id, payload: ["/idle"] }));
    await wait(() => frames.includes("dirs"));
    assert.equal((await probe()).instance, after.instance);
    assert.equal(received.filter((x) => x.includes('"epoch"')).length, 1);
    ui.send(JSON.stringify({ type: "list_dirs", hostId: "desktop", prefix: "/cancelled" }));
    await wait(() => received.some((x) => x.includes("/cancelled")));
    node.terminate();
    await wait(() => frames.includes("error"));
    await sleep(13000);
    const resumed = new WebSocket(url + "/api/node", {
      headers: { "x-agent-node": "desktop", Authorization: "Bearer " + token },
    });
    sockets.push(resumed);
    const replay: string[] = [];
    resumed.on("message", (raw) => replay.push((raw as Buffer).toString()));
    await wait(() => replay.length === 1);
    assert.deepEqual(JSON.parse(replay[0]), { epoch: center, peer: epoch, received: 2 });
    resumed.send(JSON.stringify({ epoch, peer: center, received: request.seq }));
    await wait(() => replay.length === 2);
    assert.deepEqual(JSON.parse(replay[1]), { seq: request.seq + 1, payload: null });
    resumed.send(JSON.stringify({ ack: request.seq + 1 }));
    resumed.send(
      JSON.stringify({
        seq: 3,
        method: "settings",
        payload: { accounts: [], projects: {}, defaultAccount: null, quota: [] },
      }),
    );
    await wait(() => replay.includes('{"ack":3}'));
    assert.equal((await probe()).instance, after.instance);
    const closed = once(ui, "close");
    ui.send(Buffer.from("binary"));
    assert.equal((await closed)[0], 1003);
    assert.equal((await retiredClose)[0], 1008);
  },
);
