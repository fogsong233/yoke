import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import WebSocket from "ws";
import { startLocalWorker } from "./test-worker";

interface RegisteredNodeDto {
  id: string;
  label: string | null;
  source: "secret" | "dynamic";
  createdAt: number | null;
  connected: boolean;
}

interface ListResponse {
  supported: boolean;
  nodes: RegisteredNodeDto[];
}

interface IssuedResponse {
  id: string;
  label: string | null;
  token: string;
  createdAt: number;
}

interface Frame {
  type: string;
  requestId?: string;
  hosts?: { id: string; label: string; connected: boolean }[];
  surfaces?: { hostId: string; id: string }[];
}

const secret = () => randomBytes(32).toString("base64url");
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

async function waitFor(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await sleep(25);
  }
  assert.fail("Timed out waiting for condition");
}

async function connectNode(
  wsBase: string,
  id: string,
  token: string,
  sockets: WebSocket[],
): Promise<{ ws: WebSocket; closed: Promise<{ code: number; reason: string }> }> {
  const ws = new WebSocket(wsBase + "/api/node", {
    headers: {
      "x-agent-node": id,
      Authorization: "Bearer " + token,
    },
  });
  sockets.push(ws);
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.once("close", (code, reason) => resolve({ code, reason: reason.toString() }));
  });
  await once(ws, "open");
  const [helloRaw] = (await once(ws, "message")) as [Buffer];
  const hello = JSON.parse(helloRaw.toString()) as { epoch: string };
  assert.ok(hello.epoch);
  ws.send(JSON.stringify({ epoch: randomUUID(), received: 0 }));
  ws.send(
    JSON.stringify({
      seq: 1,
      method: "settings",
      payload: { accounts: [], defaultAccount: null, projects: {}, quota: [] },
    }),
  );
  return { ws, closed };
}

void test("dynamic device registry supports issuance, dual-source auth, persistence, and immediate revocation", async (t) => {
  process.env.VITEST = "1";
  process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";
  const root = await mkdtemp(join(tmpdir(), "worker-nodes-"));
  const persistTo = join(root, "storage");
  const password = secret();
  const desktopToken = secret();
  const vars = {
    PANEL_TOKEN: password,
    AGENT_TEAM_STUN: "",
    NODE_HASHES: JSON.stringify({
      desktop: sha256(desktopToken),
    }),
  };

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
  let wsBase = "ws://127.0.0.1:" + worker.port;
  const sockets: WebSocket[] = [];
  t.after(async () => {
    for (const s of sockets) s.terminate();
    await worker.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const basic = { Authorization: "Basic " + Buffer.from("panel:" + password).toString("base64") };

  // Unauthenticated access is rejected with 401 and no-store
  for (const [path, method] of [
    ["/api/registered-nodes", "GET"],
    ["/api/registered-nodes", "POST"],
    ["/api/registered-nodes/android-phone", "DELETE"],
  ] as const) {
    const res = await fetch(origin + path, {
      method,
      headers: method === "GET" ? {} : { Origin: origin, "Content-Type": "application/json" },
      ...(method === "POST" ? { body: JSON.stringify({ id: "android-phone" }) } : {}),
    });
    assert.equal(res.status, 401);
    assert.match(res.headers.get("cache-control") ?? "", /no-store/);
  }

  // Sign in via session cookie
  const login = await fetch(origin + "/login", {
    method: "POST",
    redirect: "manual",
    headers: { Origin: origin },
    body: new URLSearchParams({ password }),
  });
  assert.equal(login.status, 303);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];

  // CSRF / Origin checks on write operations
  assert.equal(
    (
      await fetch(origin + "/api/registered-nodes", {
        method: "POST",
        headers: { cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ id: "android-phone" }),
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(origin + "/api/registered-nodes", {
        method: "POST",
        headers: { cookie, Origin: "https://evil.example", "Content-Type": "application/json" },
        body: JSON.stringify({ id: "android-phone" }),
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(origin + "/api/registered-nodes/android-phone", {
        method: "DELETE",
        headers: { cookie, Origin: "https://evil.example" },
      })
    ).status,
    403,
  );

  // Initial list shows only the static NODE_HASHES device and never leaks hashes
  const initialRes = await fetch(origin + "/api/registered-nodes", { headers: { cookie } });
  assert.equal(initialRes.status, 200);
  assert.equal(initialRes.headers.get("cache-control"), "private, no-store");
  const initialText = await initialRes.text();
  assert.equal(initialText.includes(desktopToken), false);
  assert.equal(initialText.includes(sha256(desktopToken)), false);
  assert.equal(initialText.includes("token_hash"), false);
  const initial = JSON.parse(initialText) as ListResponse;
  assert.equal(initial.supported, true);
  assert.deepEqual(initial.nodes, [
    { id: "desktop", label: null, source: "secret", createdAt: null, connected: false },
  ]);

  // Reject invalid IDs and static secret collisions
  for (const badId of [
    "",
    "local",
    "constructor",
    "__proto__",
    "toString",
    "bad id",
    "a".repeat(65),
  ]) {
    const res = await fetch(origin + "/api/registered-nodes", {
      method: "POST",
      headers: { cookie, Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ id: badId }),
    });
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(badId)}`);
  }
  assert.equal(
    (
      await fetch(origin + "/api/registered-nodes", {
        method: "POST",
        headers: { cookie, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ id: "desktop" }),
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await fetch(origin + "/api/registered-nodes/desktop", {
        method: "DELETE",
        headers: { cookie, Origin: origin },
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await fetch(origin + "/api/registered-nodes/missing-node", {
        method: "DELETE",
        headers: { cookie, Origin: origin },
      })
    ).status,
    404,
  );

  // Register a dynamic device
  const createRes = await fetch(origin + "/api/registered-nodes", {
    method: "POST",
    headers: { cookie, Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ id: "android-phone", label: "Pixel 9" }),
  });
  assert.equal(createRes.status, 201);
  assert.equal(createRes.headers.get("cache-control"), "private, no-store");
  const created = (await createRes.json()) as IssuedResponse;
  assert.equal(created.id, "android-phone");
  assert.equal(created.label, "Pixel 9");
  assert.match(created.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(typeof created.createdAt, "number");

  // Duplicate active dynamic ID is rejected
  assert.equal(
    (
      await fetch(origin + "/api/registered-nodes", {
        method: "POST",
        headers: { cookie, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ id: "android-phone" }),
      })
    ).status,
    409,
  );

  // List response includes dynamic device without leaking token or hash
  const afterCreateRes = await fetch(origin + "/api/registered-nodes", { headers: basic });
  assert.equal(afterCreateRes.status, 200);
  const afterCreateText = await afterCreateRes.text();
  assert.equal(afterCreateText.includes(created.token), false);
  assert.equal(afterCreateText.includes(sha256(created.token)), false);
  assert.equal(afterCreateText.includes("token_hash"), false);
  const afterCreate = JSON.parse(afterCreateText) as ListResponse;
  assert.equal(afterCreate.nodes.length, 2);
  assert.deepEqual(afterCreate.nodes[1], {
    id: "android-phone",
    label: "Pixel 9",
    source: "dynamic",
    createdAt: created.createdAt,
    connected: false,
  });

  // Connect browser WebSocket to watch hosts_update
  const frames: Frame[] = [];
  const connectBrowser = () => {
    const ui = new WebSocket(wsBase, { headers: basic, origin });
    sockets.push(ui);
    ui.on("message", (raw) => {
      frames.push(JSON.parse((raw as Buffer).toString()) as Frame);
    });
    return ui;
  };
  let ui = connectBrowser();
  await waitFor(() => frames.some((f) => f.type === "init"));

  const rejectNode = async (headers: Record<string, string>, code = 401) => {
    const bad = new WebSocket(wsBase + "/api/node", { headers });
    sockets.push(bad);
    await assert.rejects(once(bad, "open"), new RegExp(String(code)));
  };

  // Wrong token and forged internal auth header are rejected
  await rejectNode({
    "x-agent-node": "android-phone",
    Authorization: "Bearer " + secret(),
  });
  await rejectNode({
    "x-agent-node": "android-phone",
    "x-agent-node-auth": "static",
    Authorization: "Bearer " + secret(),
  });
  await rejectNode({
    "x-agent-node": "desktop",
    Authorization: "Bearer " + created.token,
  });

  // Both static NODE_HASHES device and dynamic device connect and coexist
  const desktopConn = await connectNode(wsBase, "desktop", desktopToken, sockets);
  const phoneConn = await connectNode(wsBase, "android-phone", created.token, sockets);

  await waitFor(() => {
    const latest = [...frames].reverse().find((f) => f.hosts)?.hosts;
    return (
      Boolean(latest?.find((h) => h.id === "desktop")?.connected) &&
      Boolean(latest?.find((h) => h.id === "android-phone")?.connected)
    );
  });

  // Dynamically registered device immediately attaches live surfaces without restart
  phoneConn.ws.send(
    JSON.stringify({
      seq: 2,
      method: "surface_register",
      payload: {
        surface: {
          hostId: "android-phone",
          id: "android:screen",
          kind: "android",
          title: "Android",
          available: true,
          width: 720,
          height: 1280,
        },
        geometryEpoch: 1,
      },
    }),
  );
  await waitFor(() => frames.some((f) => f.type === "surface_state"));
  ui.send(JSON.stringify({ type: "surface_list", hostId: "android-phone", requestId: "dyn-list" }));
  await waitFor(() => frames.some((f) => f.requestId === "dyn-list"));
  assert.deepEqual(
    frames.find((f) => f.requestId === "dyn-list")?.surfaces?.map((s) => `${s.hostId}/${s.id}`),
    ["android-phone/android:screen"],
  );

  const onlineList = (await (
    await fetch(origin + "/api/registered-nodes", { headers: basic })
  ).json()) as ListResponse;
  assert.equal(onlineList.nodes.find((n) => n.id === "desktop")?.connected, true);
  assert.equal(onlineList.nodes.find((n) => n.id === "android-phone")?.connected, true);

  // Restart worker and verify SQLite persists dynamic node without storing plaintext token
  desktopConn.ws.terminate();
  phoneConn.ws.terminate();
  ui.terminate();
  await worker.stop();

  const files = await readdir(persistTo, { recursive: true, withFileTypes: true });
  assert.ok(files.some((f) => f.name.endsWith(".sqlite")));
  for (const file of files.filter((f) => f.isFile())) {
    const bytes = await readFile(join(file.parentPath, file.name));
    for (const raw of [created.token, desktopToken, password]) {
      assert.equal(bytes.includes(raw), false);
    }
  }

  worker = await start();
  origin = "http://127.0.0.1:" + worker.port;
  wsBase = "ws://127.0.0.1:" + worker.port;
  frames.length = 0;
  ui = connectBrowser();
  await waitFor(() => frames.some((f) => f.type === "init"));

  const afterRestartDesktop = await connectNode(wsBase, "desktop", desktopToken, sockets);
  const afterRestartPhone = await connectNode(wsBase, "android-phone", created.token, sockets);
  await waitFor(() => {
    const latest = [...frames].reverse().find((f) => f.hosts)?.hosts;
    return (
      Boolean(latest?.find((h) => h.id === "desktop")?.connected) &&
      Boolean(latest?.find((h) => h.id === "android-phone")?.connected)
    );
  });
  afterRestartPhone.ws.send(
    JSON.stringify({
      seq: 2,
      method: "surface_register",
      payload: {
        surface: {
          hostId: "android-phone",
          id: "android:screen",
          kind: "android",
          title: "Android",
          available: true,
          width: 720,
          height: 1280,
        },
        geometryEpoch: 1,
      },
    }),
  );
  await waitFor(() => frames.some((f) => f.type === "surface_state"));

  // Revoking dynamic device immediately disconnects its active WebSocket with close code 1008
  const revokeRes = await fetch(origin + "/api/registered-nodes/android-phone", {
    method: "DELETE",
    headers: { ...basic, Origin: origin },
  });
  assert.equal(revokeRes.status, 200);
  assert.equal(revokeRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await revokeRes.json(), { id: "android-phone", revoked: true });

  const closeEvent = await afterRestartPhone.closed;
  assert.equal(closeEvent.code, 1008);

  // Static desktop stays online while revoked device is gone from hosts, surfaces, and rejected with 401
  await waitFor(() => {
    const latest = [...frames].reverse().find((f) => f.hosts)?.hosts;
    return (
      Boolean(latest?.find((h) => h.id === "desktop")?.connected) &&
      !latest?.some((h) => h.id === "android-phone")
    );
  });
  ui.send(
    JSON.stringify({ type: "surface_list", hostId: "android-phone", requestId: "revoked-list" }),
  );
  await waitFor(() => frames.some((f) => f.requestId === "revoked-list"));
  assert.deepEqual(frames.find((f) => f.requestId === "revoked-list")?.surfaces, []);
  await rejectNode({
    "x-agent-node": "android-phone",
    Authorization: "Bearer " + created.token,
  });

  const afterRevoke = (await (
    await fetch(origin + "/api/registered-nodes", { headers: basic })
  ).json()) as ListResponse;
  assert.deepEqual(
    afterRevoke.nodes.map((n) => n.id),
    ["desktop"],
  );

  // Re-issuing a previously revoked ID creates a fresh token and keeps old token invalid
  const reissueRes = await fetch(origin + "/api/registered-nodes", {
    method: "POST",
    headers: { ...basic, Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ id: "android-phone", label: "Pixel 10" }),
  });
  assert.equal(reissueRes.status, 201);
  const reissued = (await reissueRes.json()) as IssuedResponse;
  assert.notEqual(reissued.token, created.token);
  await rejectNode({
    "x-agent-node": "android-phone",
    Authorization: "Bearer " + created.token,
  });
  const reissuedConn = await connectNode(wsBase, "android-phone", reissued.token, sockets);
  await waitFor(() => {
    const latest = [...frames].reverse().find((f) => f.hosts)?.hosts;
    return Boolean(latest?.find((h) => h.id === "android-phone")?.connected);
  });
  reissuedConn.ws.terminate();
  afterRestartDesktop.ws.terminate();
});
