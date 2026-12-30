import { it, expect, vi } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readdirSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localEndpoint } from "../../../scripts/device-runtime";
import { copyFile } from "../../../server/core/transfer/copy";
import { handleTransfer } from "../../../server/core/transfer/http";
import { ExecutionNode } from "../../../scripts/device-runtime";
import { Server } from "../../../scripts/local-center";
import { FakeHost } from "../../../server/tests/fakes";
import {
  checkExternalDownload,
  checkFileTransfer,
  pooledPost,
  pooledProbe,
} from "./transfer-probe";
import { TRANSFER_CHUNK, transferReply } from "yoke-wire/protocol/transfer";
import { LinkLost } from "yoke-wire/transport/route";
import { BrowserPeers } from "../../../server/core/transport/browser-peers";
import type { TransferEndpoint } from "yoke-wire/protocol/transfer";

it("lets the device track legacy RTC activity while the center can still revoke it", async () => {
  vi.useFakeTimers();
  const id = randomUUID();
  const cancelled: string[] = [];
  const endpoint: TransferEndpoint = (q) => {
    if (q.op === "create") return Promise.resolve({ op: "create", id, rtc: true } as const);
    if (q.op === "commit")
      return Promise.resolve({ op: "commit", path: "a", size: 1, sha256: "0".repeat(64) } as const);
    if (q.op !== "cancel") throw Error("unexpected operation");
    cancelled.push(q.id);
    return Promise.resolve({ op: "cancel" } as const);
  };
  endpoint.peer = {
    device: {},
    ice: () => Promise.resolve([]),
    command: (q) =>
      Promise.resolve(
        q.op === "offer" ? ({ op: "description", sdp: "offer" } as const) : ({ op: "ok" } as const),
      ),
  };
  const peers = new BrowserPeers(() => ({ cwd: ".", hostId: "node", endpoint }));
  const file = peers.filesAt("w", { session: { id: "s", allowed: () => true } })!;
  async function start() {
    await file({ op: "create", name: "a", dir: ".", size: 1 });
    await file.peer!.command({ op: "offer", id, route: "direct", servers: [] });
    await file.peer!.command({ op: "accept", id, route: "direct", sdp: "answer" });
    await vi.advanceTimersByTimeAsync(122000);
  }
  try {
    await start();
    expect(cancelled).toEqual([]);
    await expect(file({ op: "commit", id })).resolves.toMatchObject({ op: "commit" });
    await start();
    await peers.revoke("s");
    expect(cancelled).toEqual([id]);
    await expect(file({ op: "commit", id })).rejects.toThrow("expired");
  } finally {
    peers.close();
    vi.useRealTimers();
  }
});

it("returns structured channel loss to the browser without inspecting error text", async () => {
  const endpoint: TransferEndpoint = () => Promise.reject(Error("unexpected operation"));
  endpoint.peer = {
    device: {},
    command: () => Promise.resolve({ op: "ok" } as const),
    ice: () => Promise.resolve([]),
    pool: () => Promise.resolve({ op: "lost", scope: "channel" } as const),
  };
  const peers = new BrowserPeers(() => ({ cwd: ".", hostId: "device", endpoint }));
  try {
    const request = Buffer.from(
      JSON.stringify({ op: "offer", route: "direct", link: randomUUID() }),
    );
    const access = { page: randomUUID(), session: { id: "s", allowed: () => true } };
    const result = await peers.handle(new URL("https://test/?ws=demo"), request, access);
    expect(result).toMatchObject({ status: 502, body: { code: "channel_lost" } });
  } finally {
    peers.close();
  }
});

it("drops obsolete link reservations on a device outage without disturbing other devices", async () => {
  const dropped: string[] = [];
  const endpoint: TransferEndpoint = () => Promise.reject(Error("unexpected operation"));
  endpoint.peer = {
    device: {},
    command: () => Promise.resolve({ op: "ok" } as const),
    ice: () => Promise.resolve([]),
    pool: (_owner, q) => {
      if (q.op === "drop") dropped.push(q.link);
      return Promise.resolve(
        q.op === "offer" ? ({ op: "description", sdp: "offer" } as const) : ({ op: "ok" } as const),
      );
    },
  };
  let offline = "";
  const peers = new BrowserPeers(
    (id) => ({ cwd: ".", hostId: id, endpoint }),
    (host: string) => host !== offline,
  );
  const access = { page: randomUUID(), session: { id: "s", allowed: () => true } };
  const a = randomUUID();
  const b = randomUUID();
  try {
    for (const [host, link] of [
      ["a", a],
      ["b", b],
    ]) {
      const request = Buffer.from(JSON.stringify({ op: "offer", route: "direct", link }));
      expect(
        (await peers.handle(new URL("https://test/?ws=" + host), request, access)).status,
      ).toBe(200);
    }
    offline = "a";
    peers.revalidate();
    expect(dropped).toEqual([a]);
  } finally {
    peers.close();
  }
});

it.each(["local", "remote", "portable"])(
  "routes HTTP and WebRTC through the active %s workspace",
  async (kind) => {
    const base = mkdtempSync(join(tmpdir(), "panel-transfer-"));
    const device = join(base, "device");
    mkdirSync(device);
    const token = randomBytes(32).toString("base64url");
    const secret = createHash("sha256").update(token).digest("hex");
    writeFileSync(
      join(base, "config.toml"),
      '[auth]\nusername="tester"\npassword="test"\nsession_secret="' +
        token +
        '"\n[nodes.r]\ntoken_sha256="' +
        secret +
        '"',
    );
    const server = new Server(0, base, base, { AGENT_TEAM_STUN: "" });
    let node: ExecutionNode | undefined;
    try {
      const port = await server.listening;
      const origin = "http://127.0.0.1:" + port;
      const auth = await fetch(origin + "/login", {
        method: "POST",
        redirect: "manual",
        body: "username=tester&password=test",
      });
      const headers = { Cookie: auth.headers.get("set-cookie")!.split(";")[0] };
      const local = server["makeWorkspace"]("Local", base, "local");
      if (kind === "local") {
        await checkFileTransfer(origin, headers, local.id, base);
        return;
      }
      writeFileSync(
        join(device, "config.toml"),
        '[server]\nenabled=false\n[node]\nportable=true\nid="r"\nurl="ws://127.0.0.1:' +
          port +
          '/api/node"\ntoken="' +
          token +
          '"',
      );
      node = new ExecutionNode(device, new FakeHost());
      const source = node["source"]!;
      await vi.waitFor(() => expect(server["remote"]("r")?.libraryId).toBe(source.id));
      await source.request({ body: { type: "create_workspace", name: "Test", path: device } });
      const portable = source.snapshot().workspaces.find((w) => w.name === "Test")!;
      await vi.waitFor(() =>
        expect(server["libraries"]?.resource(portable.id, false)?.hostId).toBe("r"),
      );
      const remote = server["makeWorkspace"]("Remote", device, "r");
      const selected = kind === "portable" ? portable : remote;
      await checkFileTransfer(origin, headers, selected.id, device);
      node.close();
      node = undefined;
      await vi.waitFor(() => expect(server["remote"]("r")?.connected).toBe(false));
      const request = {
        method: "POST",
        headers: { ...headers, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ op: "create", dir: ".", name: "miss.txt", size: 0 }),
      };
      const url = origin + "/api/transfer?ws=" + selected.id;
      expect((await fetch(url, request)).status).toBe(503);
      expect(
        (
          await fetch(url, {
            ...request,
            headers: { Origin: origin, "Content-Type": "application/json" },
            redirect: "manual",
          })
        ).status,
      ).toBe(302);
      expect(existsSync(join(device, "miss.txt"))).toBe(false);
    } finally {
      node?.close();
      server.close();
      rmSync(base, { force: true, recursive: true, maxRetries: 5 });
    }
  },
  20000,
);

it.each([
  ["C:\\Work", "D:/Books/sub/test.pdf", "D:/"],
  ["\\\\nas\\share\\work", "//NAS/share/Books/sub/test.pdf", "//nas/share/"],
  ["/repo", "/Books/sub/test.pdf", "/"],
])(
  "keeps the read grant for %s on its volume through legacy RTC and revocation",
  async (cwd, path, root) => {
    const id = randomUUID();
    const session = { id: "user", allowed: () => true };
    const access = { session, page: randomUUID() };
    const ops: string[] = [];
    const device = {};
    const endpoint = (dir: string) => {
      const call: TransferEndpoint = (q) => {
        ops.push(dir + q.op);
        if (q.op === "cancel") return Promise.resolve({ op: "cancel" } as const);
        expect(q).toEqual({ op: "open", path: "Books/sub/test.pdf" });
        return Promise.resolve({ op: "open", size: 23, id, rtc: true } as const);
      };
      call.peer = {
        device,
        ice: () => Promise.resolve([]),
        command: (q) => {
          ops.push(dir + q.op);
          return Promise.resolve({ op: "description", sdp: "offer" });
        },
      };
      return call;
    };
    const peers = new BrowserPeers(() => ({
      cwd,
      hostId: "node",
      endpoint: endpoint(cwd),
      downloadAt: endpoint,
    }));
    try {
      const open = { op: "open", path } as const;
      await expect(peers.filesAt("a", { session })!(open)).rejects.toThrow(/revoked/);
      const files = peers.filesAt("a", access)!;
      await expect(files({ op: "open", path: "//unrelated/share/test.pdf" })).rejects.toThrow();
      await files(open);
      await files.peer!.command({ op: "offer", id, route: "direct", servers: [] });
      await peers.revoke(session.id);
      expect(ops).toEqual([root + "open", root + "offer", root + "cancel"]);
    } finally {
      peers.close();
    }
  },
);

it("isolates browser downloads outside the workspace by page and workspace", async () => {
  const base = mkdtempSync(join(tmpdir(), "browser-download-"));
  const dir = join(base, "work");
  mkdirSync(dir);
  writeFileSync(join(base, "config.toml"), "[server]\nenabled=true\n");
  const path = join(base, "external.txt").replaceAll("\\", "/");
  writeFileSync(path, "abc");
  const server = new Server(0, base, base, { AGENT_TEAM_STUN: "" });
  try {
    const origin = "http://127.0.0.1:" + (await server.listening);
    const a = server["makeWorkspace"]("A", dir, "local");
    const b = server["makeWorkspace"]("B", dir, "local");
    const post = pooledPost(origin, {});
    const other = pooledPost(origin, {});
    const local = localEndpoint(base, dir);
    await expect(local({ op: "open", path })).rejects.toThrow();
    await expect(copyFile(local, local, path, () => {})).rejects.toThrow(/workspace-relative/);
    for (const invalid of [
      "../external.txt",
      path.replace("external.txt", "work/../external.txt"),
      path.replace("external.txt", "config.toml"),
      path.replace("external.txt", ".ssh/id_rsa"),
    ]) {
      expect(
        (await post("transfer", a.id, { op: "open", path: invalid })).status,
      ).toBeGreaterThanOrEqual(400);
    }
    const opened = transferReply.parse(
      await (await post("transfer", a.id, { op: "open", path })).json(),
    );
    if (opened.op !== "open") throw Error("Expected download");
    const read = { op: "read", id: opened.id, offset: 0 };
    expect((await other("transfer", a.id, read)).status).toBe(410);
    expect((await post("transfer", b.id, read)).status).toBe(410);
    expect(await (await post("transfer", a.id, read)).json()).toMatchObject({
      op: "read",
      data: "YWJj",
    });
    expect((await post("transfer", a.id, read)).status).toBe(410);
  } finally {
    server.close();
    rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("isolates handles in a shared directory and closes local files with the center", async () => {
  const base = mkdtempSync(join(tmpdir(), "transfer-scope-"));
  writeFileSync(join(base, "config.toml"), "[server]\nenabled=true\n");
  const app = new Server(0, base, base, { AGENT_TEAM_STUN: "" });
  let closed = false;
  try {
    const origin = "http://127.0.0.1:" + (await app.listening);
    const a = app["makeWorkspace"]("A", base, "local");
    const b = app["makeWorkspace"]("B", base, "local");
    const post = (ws: string, body: unknown) =>
      fetch(origin + "/api/transfer?ws=" + ws, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify(body),
      });
    const upload = await post(a.id, { op: "create", name: "foo", dir: ".", size: 3 });
    expect(upload.status).toBe(200);
    const { id } = (await upload.json()) as { id: string };
    const write = { op: "write", id, offset: 0, data: "YWJj" };
    expect((await post(b.id, write)).status).toBe(410);
    expect((await post(b.id, { op: "offer", id, route: "direct" })).status).toBe(410);
    await post(b.id, { op: "cancel", id });
    expect((await post(a.id, write)).status).toBe(200);
    const staging = () => readdirSync(base).filter((n) => n.startsWith(".transfer-"));
    expect(staging()).toHaveLength(1);
    app.close();
    closed = true;
    await vi.waitFor(() => expect(staging()).toEqual([]));
  } finally {
    if (!closed) app.close();
    rmSync(base, { force: true, recursive: true, maxRetries: 5 });
  }
});

it.each(["login", "open"])(
  "reuses a connection with isolated grants in a %s panel",
  async (mode) => {
    const base = mkdtempSync(join(tmpdir(), "transfer-pool-"));
    const data = randomBytes(TRANSFER_CHUNK + 137);
    const digest = createHash("sha256").update(data).digest("hex");
    writeFileSync(join(base, "file.bin"), data);
    writeFileSync(
      join(base, "config.toml"),
      mode === "login"
        ? '[auth]\nusername="tester"\npassword="test"\nsession_secret="' + randomUUID() + '"'
        : "[server]\nenabled=true\n",
    );
    const app = new Server(0, base, base, { AGENT_TEAM_STUN: "" });
    let probe: Awaited<ReturnType<typeof pooledProbe>> | undefined;
    let reconnect: Awaited<ReturnType<typeof pooledProbe>> | undefined;
    try {
      const origin = "http://127.0.0.1:" + (await app.listening);
      const login = async () => {
        const response = await fetch(origin + "/login", {
          method: "POST",
          redirect: "manual",
          body: "username=tester&password=test",
        });
        return { Cookie: response.headers.get("set-cookie")!.split(";")[0] };
      };
      const session: Record<string, string> = mode === "login" ? await login() : {};
      const page = randomUUID();
      const post = pooledPost(origin, session, page);
      const otherTab = pooledPost(origin, session);
      const a = app["makeWorkspace"]("A", base, "local");
      const b = app["makeWorkspace"]("B", base, "local");
      probe = await pooledProbe(post, a.id);
      await checkExternalDownload(post, probe, a.id);
      const replies = await Promise.all([
        post("transfer", a.id, { op: "open", path: "file.bin" }),
        post("transfer", b.id, { op: "create", dir: ".", name: "copy.bin", size: data.length }),
      ]);
      const opened = transferReply.parse(await replies[0].json());
      const created = transferReply.parse(await replies[1].json());
      if (opened.op !== "open" || created.op !== "create") throw Error("Expected file handles");
      const q = { op: "bind", channel: randomUUID(), link: probe.link, transfer: opened.id };
      expect((await otherTab("peer", a.id, q)).status).toBe(502);
      expect((await post("peer", b.id, q)).status).toBe(410);
      if (mode === "login") {
        const different = await login();
        expect(different.Cookie).not.toBe(session.Cookie);
        const otherSession = pooledPost(origin, different, page);
        expect((await otherSession("peer", a.id, q)).status).toBe(502);
        expect(
          (await otherSession("transfer", a.id, { op: "read", id: opened.id, offset: 0 })).status,
        ).toBe(410);
      }
      const unscoped = await fetch(origin + "/api/transfer?ws=" + a.id, {
        method: "POST",
        headers: { ...session, "Content-Type": "application/json" },
        body: JSON.stringify({ op: "offer", id: opened.id, route: "direct" }),
      });
      expect(unscoped.status).toBe(410);
      expect((await post("peer", a.id, q, { "X-Agent-Team-Peer-Client": "invalid" })).status).toBe(
        400,
      );
      const [reader, writer] = await Promise.all([
        probe.bind(a.id, opened.id),
        probe.bind(b.id, created.id),
      ]);
      const [first] = await Promise.all([
        reader.blocks.exchange(0),
        writer.blocks.exchange(0, data.subarray(0, TRANSFER_CHUNK)),
      ]);
      expect(Buffer.from(first.data)).toEqual(data.subarray(0, TRANSFER_CHUNK));

      if (mode === "login") app["archive"](a);
      else app["removeWorkspace"](a.id);
      await vi.waitFor(() => expect(reader.blocks.available).toBe(false), { timeout: 3000 });
      expect(probe.peer.available).toBe(true);
      expect(
        (await post("peer", b.id, { op: "keep", link: probe.link, channel: reader.channel }))
          .status,
      ).toBe(410);
      expect((await otherTab("peer", b.id, { op: "close", link: probe.link })).status).toBe(502);
      await writer.blocks.exchange(TRANSFER_CHUNK, data.subarray(TRANSFER_CHUNK));
      expect(
        (await post("transfer", b.id, { op: "commit", id: created.id, sha256: digest })).status,
      ).toBe(200);

      const next = transferReply.parse(
        await (await post("transfer", b.id, { op: "open", path: "copy.bin" })).json(),
      );
      if (next.op !== "open") throw Error("Expected persisted copy");
      const active = await probe.bind(b.id, next.id);
      await active.blocks.exchange(0);
      expect((await post("peer", b.id, { op: "close", link: probe.link })).status).toBe(200);
      await expect(active.blocks.exchange(TRANSFER_CHUNK)).rejects.toThrow(LinkLost);
      reconnect = await pooledProbe(post, b.id);
      const restored = await reconnect.bind(b.id, next.id);
      expect(Buffer.from((await restored.blocks.exchange(0)).data)).toEqual(
        data.subarray(0, TRANSFER_CHUNK),
      );
      const remainder = await restored.blocks.exchange(TRANSFER_CHUNK);
      expect(remainder.tag).toBe(digest);
      expect(Buffer.from(remainder.data)).toEqual(data.subarray(TRANSFER_CHUNK));
      await post("transfer", b.id, { op: "cancel", id: next.id });
      expect(
        (
          await post("peer", b.id, {
            op: "bind",
            link: reconnect.link,
            channel: restored.channel,
            transfer: next.id,
          })
        ).status,
      ).toBe(410);
    } finally {
      probe?.peer.close();
      reconnect?.peer.close();
      app.close();
      rmSync(base, { force: true, recursive: true, maxRetries: 5 });
    }
  },
  20000,
);

it("rejects oversized resumed writes as invalid chunks without advancing the cursor", async () => {
  const base = mkdtempSync(join(tmpdir(), "transfer-resume-"));
  const endpoint = localEndpoint(base, base);
  let id: string | undefined;
  try {
    const size = TRANSFER_CHUNK + 2;
    const created = await endpoint({ op: "create", name: "dest", dir: ".", size });
    if (created.op !== "create") throw Error("Expected upload handle");
    id = created.id;
    const write = { op: "write", id, offset: 0, resume: true } as const;
    // These two oversized chunks have the same Base64 length as a full block.
    for (const bytes of [TRANSFER_CHUNK + 1, TRANSFER_CHUNK + 2]) {
      const data = Buffer.alloc(bytes).toString("base64");
      const raw = Buffer.from(JSON.stringify({ ...write, data }));
      const result = await handleTransfer(new URL("https://test/?ws=a"), raw, () => endpoint);
      expect(result).toEqual({
        status: 400,
        body: { code: "invalid_chunk", error: "Invalid transfer chunk" },
      });
    }
    const data = Buffer.alloc(TRANSFER_CHUNK).toString("base64");
    await expect(endpoint({ ...write, data })).resolves.toEqual({
      op: "write",
      offset: TRANSFER_CHUNK,
    });
  } finally {
    if (id) await endpoint({ op: "cancel", id });
    rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  }
});

it.each(["bytes", "offset", "checksum", "permission"])(
  "does not publish a file after a bad %s",
  async (fault) => {
    const base = mkdtempSync(join(tmpdir(), "pump-"));
    try {
      writeFileSync(join(base, "source"), randomBytes(64));
      const endpoint = localEndpoint(base, base);
      let dest = "";
      let allow = true;
      let cancelled = false;
      await expect(
        copyFile(
          async (q) => {
            const reply = await endpoint(q);
            if (reply.op === "read") {
              if (fault === "bytes") reply.data = Buffer.alloc(64).toString("base64");
              if (fault === "checksum") reply.sha256 = undefined;
            }
            return reply;
          },
          async (q) => {
            if (q.op === "create") dest = join(base, q.dir, q.name);
            if (q.op === "cancel") cancelled = true;
            const reply = await endpoint(q);
            if (reply.op === "write") {
              if (fault === "offset") reply.offset++;
              if (fault === "permission") allow = false;
            }
            return reply;
          },
          "source",
          () => {
            if (!allow) throw Error("Revoked");
          },
        ),
      ).rejects.toThrow();
      expect(dest).not.toBe("");
      expect(cancelled).toBe(true);
      expect(existsSync(dest)).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

it("returns 413 without resetting the socket on repeated oversized transfer and settings requests", async () => {
  const base = mkdtempSync(join(tmpdir(), "panel-oversized-"));
  writeFileSync(join(base, "config.toml"), "");
  const server = new Server(0, base, base, { AGENT_TEAM_STUN: "" });
  try {
    const port = await server.listening;
    const origin = "http://127.0.0.1:" + port;
    const ws = server["makeWorkspace"]("Local", base, "local");
    for (const size of [400_000, 1_500_000, 400_000]) {
      const response = await fetch(origin + "/api/transfer?ws=" + ws.id, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ pad: "a".repeat(size) }),
      });
      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({ error: "Transfer request too large." });
    }
    const oversizedSettings = await fetch(origin + "/api/settings", {
      method: "PATCH",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        "X-Agent-Team": "settings",
      },
      body: JSON.stringify({ pad: "b".repeat(200_000) }),
    });
    expect(oversizedSettings.status).toBe(413);
    expect(await oversizedSettings.json()).toEqual({ error: "Settings update too large." });
    const followUp = await fetch(origin + "/api/transfer?ws=" + ws.id, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ op: "create", dir: ".", name: "after-413.txt", size: 0 }),
    });
    expect(followUp.status).toBe(200);
    const created = transferReply.parse(await followUp.json());
    expect(created.op).toBe("create");
    if (created.op === "create") {
      await fetch(origin + "/api/transfer?ws=" + ws.id, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ op: "cancel", id: created.id }),
      });
    }
  } finally {
    server.close();
    rmSync(base, { force: true, recursive: true, maxRetries: 5 });
  }
});
