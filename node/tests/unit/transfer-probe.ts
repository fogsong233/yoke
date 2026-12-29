import assert from "node:assert/strict";
import { ExecutionNode } from "../../../scripts/device-runtime";
import { FakeHost } from "../../../server/tests/fakes";
import { setTimeout as delay } from "node:timers/promises";
import { randomBytes, createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodeRtc } from "../../src/transport/rtc";
import { connectClient } from "agent-team-wire/transport/client";
import { MultiplexPeer } from "agent-team-wire/transport/multiplex";
import { peerClientHeader, parsePeerReply } from "agent-team-wire/transport/peer-reply";
import type { Negotiated } from "agent-team-wire/transport/signal";
import type { Route } from "agent-team-wire/transport/route";
import { TRANSFER_CHUNK, transferReply } from "agent-team-wire/protocol/transfer";

export function pooledPost(
  origin: string,
  headers: Record<string, string>,
  page = randomUUID(),
  share?: { device: string; share: string; version: string },
) {
  return (
    scope: "peer" | "transfer",
    workspace: string,
    body: unknown,
    extra: Record<string, string> = {},
  ) =>
    fetch(
      origin +
        `/api/${scope}?` +
        (share ? new URLSearchParams(share).toString() : "ws=" + encodeURIComponent(workspace)),
      {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          [peerClientHeader]: page,
          ...headers,
          ...extra,
        },
        body: JSON.stringify(body),
        redirect: "manual",
      },
    );
}

export async function pooledProbe(
  post: ReturnType<typeof pooledPost>,
  workspace: string,
  route: Route = "direct",
) {
  const link = randomUUID();
  const signaling = async (workspace: string, q: object) => {
    const response = await post("peer", workspace, { link, ...q });
    assert.equal(response.status, 200, await response.clone().text());
    return parsePeerReply(await response.json());
  };
  const offered = await signaling(workspace, { op: "offer", route });
  assert.equal(offered.op, "description");
  const peer = new MultiplexPeer(await nodeRtc(), route, offered.servers, () => {});
  try {
    const sdp = await peer.describe(offered.sdp);
    assert.equal((await signaling(workspace, { op: "accept", sdp })).op, "ok");
    await peer.ready();
  } catch (error) {
    peer.close();
    throw error;
  }
  return {
    peer,
    link,
    async bind(ws: string, transfer: string, channel = randomUUID()) {
      const blocks = peer.open(channel);
      try {
        assert.equal((await signaling(ws, { op: "bind", channel, transfer })).op, "ok");
        return { blocks, channel };
      } catch (error) {
        blocks.close();
        throw error;
      }
    },
  };
}

export async function checkDeviceRouting(
  origin: string,
  headers: Record<string, string>,
  first: { device: string; version: string; root: string },
  secondToken: string,
  secondVersion: () => string | undefined,
) {
  const base = await mkdtemp(join(tmpdir(), "books-peer-"));
  const name = "same-name.txt";
  const host = new FakeHost();
  const url = origin.replace(/^http/, "ws") + "/api/node";
  let node: ExecutionNode | undefined;
  try {
    await writeFile(
      join(base, "config.toml"),
      `[server]\nenabled=false\n[node]\nid="twin"\nurl="${url}"\ntoken="${secondToken}"\n[node.shares.books]\npath=${JSON.stringify(base)}\n`,
    );
    await writeFile(join(first.root, name), "first");
    await writeFile(join(base, name), "second");
    node = new ExecutionNode(base, host);
    for (let i = 0; i < 200 && !secondVersion(); i++) await delay(20);
    const other = secondVersion();
    assert.ok(other);
    assert.notEqual(other, first.version);
    const load = (device: string, version: string) =>
      fetch(
        origin +
          "/api/file/raw?" +
          new URLSearchParams({ device, version, share: "books", path: name }).toString(),
        { headers },
      );
    assert.equal(await (await load(first.device, first.version)).text(), "first");
    assert.equal(await (await load("twin", other)).text(), "second");
    assert.equal((await load("twin", first.version)).status, 403);
    assert.equal((await load(first.device, other)).status, 403);
    const page = randomUUID();
    const a = pooledPost(origin, headers, page, {
      device: first.device,
      share: "books",
      version: first.version,
    });
    const b = pooledPost(origin, headers, page, { device: "twin", share: "books", version: other });
    const open = transferReply.parse(
      await (await a("transfer", "", { op: "open", path: name })).json(),
    );
    assert.equal(open.op, "open");
    const read = { op: "read", id: open.id, offset: 0 };
    assert.equal((await b("transfer", "", read)).status, 410);
    const reply = transferReply.parse(await (await a("transfer", "", read)).json());
    assert.equal(reply.op, "read");
    assert.equal(Buffer.from(reply.data, "base64").toString(), "first");
    assert.equal(host.lastSession, null);
  } finally {
    node?.close();
    await rm(base, { recursive: true, force: true, maxRetries: 5 });
  }
}

export async function checkSharedDownload(
  origin: string,
  headers: Record<string, string>,
  device: string,
  version: string,
  root: string,
  revoke?: () => Promise<void>,
) {
  const target = { device, share: "books", version };
  const query = new URLSearchParams(target).toString();
  const get = (path: string, raw = false, extra = "") =>
    fetch(
      origin +
        "/api/file" +
        (raw ? "/raw" : "") +
        "?" +
        query +
        "&path=" +
        encodeURIComponent(path) +
        extra,
      { headers },
    );
  const large = randomBytes(24 * 1024 * 1024);
  const tiny = Buffer.from("new page");
  await writeFile(join(root, "handbook.pdf"), large);
  await writeFile(join(root, "chapter.txt"), tiny);
  const photo = "Notes # 讲义 ".repeat(8) + "1.png";
  const picture = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(join(root, photo), picture);
  const listing = await get(".");
  assert.equal(listing.status, 200);
  const text = await listing.text();
  assert.ok(text.includes("chapter.txt") && !text.includes("config.toml"));
  assert.doesNotMatch(text, /"path":"[^.]/);
  assert.ok(text.includes(photo));
  assert.deepEqual(await (await get(photo)).json(), {
    kind: "image",
    path: photo,
    size: picture.length,
  });
  const rawImage = await get(photo, true);
  assert.equal(rawImage.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await rawImage.arrayBuffer()), picture);
  assert.equal((await get("../config.toml")).status, 403);
  assert.equal((await get("chapter.txt", false, "&version=" + version)).status, 400);
  assert.equal((await get("chapter.txt", false, "&ws=local")).status, 400);
  assert.equal((await get("handbook.pdf", true)).status, 413);
  assert.equal(await (await get("chapter.txt", true)).text(), "new page");
  const post = pooledPost(origin, headers, randomUUID(), target);
  const other = pooledPost(origin, headers, randomUUID(), target);
  assert.equal(
    (await post("transfer", "", { op: "create", dir: ".", name: "invalid", size: 0 })).status,
    403,
  );
  const pool = await pooledProbe(post, "");
  try {
    for (const [path, bytes] of [
      ["handbook.pdf", large],
      ["chapter.txt", tiny],
    ] as const) {
      const response = await post("transfer", "", { op: "open", path });
      assert.equal(response.status, 200);
      const opened = transferReply.parse(await response.json());
      assert.ok(opened.op === "open" && opened.size === bytes.length);
      const takeover = await other("transfer", "", { op: "read", id: opened.id, offset: 0 });
      assert.equal(takeover.status, 410);
      const { blocks } = await pool.bind("", opened.id);
      try {
        const hash = createHash("sha256");
        let offset = 0;
        while (offset < bytes.length) {
          const block = await blocks.exchange(offset);
          assert.ok(block.data.length > 0);
          offset += block.data.length;
          hash.update(block.data);
          if (offset === bytes.length)
            assert.equal(block.tag, createHash("sha256").update(bytes).digest("hex"));
        }
        assert.equal(hash.digest("hex"), createHash("sha256").update(bytes).digest("hex"));
      } finally {
        blocks.close();
        await post("transfer", "", { op: "cancel", id: opened.id });
      }
    }
    if (revoke) {
      const opened = transferReply.parse(
        await (await post("transfer", "", { op: "open", path: "handbook.pdf" })).json(),
      );
      assert.equal(opened.op, "open");
      const { blocks } = await pool.bind("", opened.id);
      try {
        const first = await blocks.exchange(0);
        assert.equal(first.data.length, TRANSFER_CHUNK);
        await revoke();
        await assert.rejects(async () => blocks.exchange(first.data.length));
        assert.equal((await get("chapter.txt")).status, 403);
      } finally {
        blocks.close();
      }
    }
  } finally {
    pool.peer.close();
    await post("peer", "", { op: "close", link: pool.link });
  }
}

export async function checkExternalDownload(
  post: ReturnType<typeof pooledPost>,
  pool: Awaited<ReturnType<typeof pooledProbe>>,
  workspace: string,
) {
  const folder = await mkdtemp(join(tmpdir(), "outside-download-"));
  try {
    const file = join(folder, "Book #1.pdf");
    const data = randomBytes(TRANSFER_CHUNK + 13);
    await writeFile(file, data);
    const path = file.replaceAll("\\", "/");
    const result = await post("transfer", workspace, { op: "open", path });
    assert.equal(result.status, 200, await result.clone().text());
    const opened = transferReply.parse(await result.json());
    assert.ok(opened.op === "open" && opened.rtc && opened.size === data.length);
    try {
      const { blocks, channel } = await pool.bind(workspace, opened.id);
      try {
        const first = await blocks.exchange(0);
        const keep = await post("peer", workspace, { op: "keep", link: pool.link, channel });
        assert.equal(keep.status, 200);
        const last = await blocks.exchange(first.data.length);
        assert.deepEqual(Buffer.concat([first.data, last.data]), data);
        assert.equal(last.tag, createHash("sha256").update(data).digest("hex"));
      } finally {
        blocks.close();
      }
    } finally {
      const cancelled = await post("transfer", workspace, { op: "cancel", id: opened.id });
      assert.equal(cancelled.status, 200);
    }
    const write = await post("transfer", workspace, {
      op: "create",
      dir: folder.replaceAll("\\", "/"),
      name: "forbidden",
      size: 0,
    });
    assert.notEqual(write.status, 200);
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

export async function checkFileTransfer(
  origin: string,
  headers: Record<string, string>,
  workspace: string,
  dir: string,
) {
  const url = origin + "/api/transfer?ws=" + encodeURIComponent(workspace);
  const post = (body: unknown, opts: Record<string, string> = {}, endpoint = url) =>
    fetch(endpoint, {
      method: "POST",
      headers: { ...headers, Origin: origin, "Content-Type": "application/json", ...opts },
      body: JSON.stringify(body),
    });
  const ok = async (body: unknown) => {
    const r = await post(body);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("Cache-Control") ?? "", /no-store/);
    return transferReply.parse(await r.json());
  };
  const name = "报告 #" + randomUUID() + ".bin";
  const data = randomBytes(TRANSFER_CHUNK + 137);
  const sha256 = createHash("sha256").update(data).digest("hex");
  const upload = { op: "create", dir: ".", name, size: data.length };
  assert.equal((await post(upload, { Origin: "https://foreign.invalid" })).status, 403);
  assert.equal((await post(upload, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await post({ ...upload, cwd: dir })).status, 400);
  assert.equal((await post(upload, {}, url + "&ws=other")).status, 400);
  assert.equal((await post(upload, {}, origin + "/api/transfer?ws=missing")).status, 404);
  assert.equal((await post({ ...upload, dir: ".." })).status, 400);
  const oversized = await post({ pad: "a".repeat(400000) });
  assert.equal(oversized.status, 413, (await oversized.text()).slice(0, 250));
  const created = await ok(upload);
  assert.ok(created.op === "create");
  const id = created.id;
  for (let offset = 0; offset < data.length; offset += TRANSFER_CHUNK) {
    const chunk = data.subarray(offset, offset + TRANSFER_CHUNK);
    assert.deepEqual(await ok({ op: "write", id, offset, data: chunk.toString("base64") }), {
      op: "write",
      offset: offset + chunk.length,
    });
  }
  assert.deepEqual(await ok({ op: "commit", id, sha256 }), {
    op: "commit",
    sha256,
    size: data.length,
    path: name,
  });
  assert.deepEqual(await readFile(join(dir, name)), data);
  assert.equal((await post(upload)).status, 409);
  const open = await ok({ op: "open", path: name });
  assert.ok(open.op === "open");
  assert.equal(open.size, data.length);
  const parts = [];
  for (let offset = 0; offset < data.length; offset += TRANSFER_CHUNK) {
    const chunk = await ok({ op: "read", offset, id: open.id });
    assert.ok(chunk.op === "read");
    assert.equal(chunk.sha256, offset ? sha256 : undefined);
    parts.push(Buffer.from(chunk.data, "base64"));
  }
  assert.deepEqual(Buffer.concat(parts), data);
  const handle = await ok({ op: "open", path: name });
  assert.ok(handle.op === "open" && handle.rtc);
  const ops: string[] = [];
  const client = connectClient(
    await nodeRtc(),
    handle.id,
    new AbortController().signal,
    async (q) => {
      assert.equal(q.route, "direct");
      ops.push(q.op);
      const reply = await post(q);
      assert.equal(reply.status, 200);
      assert.match(reply.headers.get("Cache-Control") ?? "", /no-store/);
      const body = (await reply.json()) as Negotiated;
      assert.equal(body.op, q.op);
      if (body.op === "offer") assert.deepEqual(body.servers, []);
      return body;
    },
  );
  try {
    const first = await client.exchange(0);
    const last = await client.exchange(first.data.length);
    assert.equal(last.tag, sha256);
    assert.deepEqual(Buffer.concat([first.data, last.data]), data);
    assert.deepEqual(ops, ["offer", "accept"]);
  } finally {
    client.close();
    await ok({ op: "cancel", id: handle.id });
  }
  const second = await ok({ ...upload, name: "cancel-" + name });
  assert.ok(second.op === "create");
  assert.deepEqual(await ok({ op: "cancel", id: second.id }), { op: "cancel" });
  assert.equal((await post({ op: "commit", id: second.id })).status, 410);
}
