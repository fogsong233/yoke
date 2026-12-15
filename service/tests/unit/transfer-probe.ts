import assert from "node:assert/strict";
import { randomBytes, createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { nodeRtc } from "../../src/node/rtc";
import { connectClient } from "../../src/transport/client";
import { MultiplexPeer } from "../../src/transport/multiplex";
import { peerClientHeader, parsePeerReply } from "../../src/transport/peer-reply";
import type { Negotiated } from "../../src/transport/signal";
import type { Route } from "../../src/transport/route";
import { TRANSFER_CHUNK, transferReply } from "../../src/protocol/transfer";

export function pooledPost(origin: string, headers: Record<string, string>, page = randomUUID()) {
  return (
    scope: "peer" | "transfer",
    workspace: string,
    body: unknown,
    extra: Record<string, string> = {},
  ) =>
    fetch(origin + `/api/${scope}?ws=${encodeURIComponent(workspace)}`, {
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
    });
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
  assert.equal((await post({ pad: "a".repeat(400000) })).status, 413);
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
