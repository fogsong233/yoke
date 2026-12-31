import { EventEmitter } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { Channel, type ChannelSocket } from "yoke-wire/protocol/channel";
import { NodeMessageStore, NodeSync } from "../core/workspace/node-sync";
import { SurfaceSessions } from "../core/surface/sessions";
import { BrowserPeers, type SurfacePeerEndpoint } from "../core/transport/browser-peers";
import { relayIdle } from "yoke-wire/transport/pool";
import type {
  SurfaceNodeNotification,
  SurfaceSnapshotReply,
  SurfaceStateMessage,
} from "yoke-wire/protocol/surface";

function gate() {
  let done!: () => void;
  const promise = new Promise<void>((resolve) => {
    done = resolve;
  });
  return { promise, resolve: done };
}

class Socket extends EventEmitter implements ChannelSocket {
  packets: Record<string, unknown>[] = [];
  fail = false;
  send(data: string, callback?: (error?: Error) => void) {
    this.packets.push(JSON.parse(data) as Record<string, unknown>);
    if (this.fail) queueMicrotask(() => callback?.(Error("Write failed")));
  }
  terminate() {
    this.emit("close");
  }
  receive(data: object) {
    this.emit("message", Buffer.from(JSON.stringify(data)));
  }
}

it("expires an abandoned dedicated surface link while keeping a shared browser link reusable", async () => {
  vi.useFakeTimers();
  const device = new AbortController();
  const access = {
    page: crypto.randomUUID(),
    session: { id: "viewer", allowed: () => true },
  };
  const sdp =
    "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 x\r\n";
  const pool = vi
    .fn<SurfacePeerEndpoint["pool"]>()
    .mockImplementation((_owner, req) =>
      Promise.resolve(req.op === "offer" ? { op: "description", sdp } : { op: "ok" }),
    );
  const peers = new BrowserPeers(
    () => undefined,
    () => true,
    undefined,
    () => ({
      device: device.signal,
      ice: () => Promise.resolve([]),
      pool,
    }),
  );
  try {
    const url = new URL("http://localhost/api/peer?surfaceHost=win");
    const send = (value: object, lifetime?: string) =>
      peers.handle(url, Buffer.from(JSON.stringify(value)), access, lifetime);
    const dedicated = crypto.randomUUID();
    const shared = crypto.randomUUID();
    for (const [link, lifetime] of [
      [dedicated, "dedicated"],
      [shared, undefined],
    ] as const) {
      expect(await send({ op: "offer", link, route: "direct" }, lifetime)).toMatchObject({
        status: 200,
      });
      expect(await send({ op: "accept", link, sdp })).toMatchObject({ status: 200 });
    }
    await vi.advanceTimersByTimeAsync(relayIdle);
    expect(pool.mock.calls.map(([, command]) => command)).toContainEqual({
      op: "drop",
      link: dedicated,
    });
    expect(pool.mock.calls.map(([, command]) => command)).not.toContainEqual({
      op: "drop",
      link: shared,
    });
  } finally {
    peers.close();
    vi.useRealTimers();
  }
});

it("replays only sequence placeholders for Surface traffic and drops on asynchronous write failure", async () => {
  const changed = vi.fn();
  const channel = new Channel(vi.fn(), changed);
  const peer = crypto.randomUUID();
  const first = new Socket();
  const methods = [
    "surface_watch",
    "surface_unwatch",
    "surface_lease_grant",
    "surface_lease_revoke",
    "surface_human_input",
  ];
  channel.attach(first);
  first.receive({ epoch: peer, received: 0 });
  for (const method of methods) channel.notify(method, {});
  const snapshot = channel.call("surface_snapshot", {}, 10000);
  const scopedTimeoutless = channel.call("node_sync_pull", {});
  const cancelled = expect(snapshot).rejects.toThrow("Device offline");
  const cancelledNoTimeout = expect(scopedTimeoutless).rejects.toThrow("Device offline");
  channel.notify("event", { keep: true });
  channel.disconnect();
  await cancelled;
  await cancelledNoTimeout;
  expect(() => channel.notify("surface_lease_grant", {})).toThrow("Device offline");

  const next = new Socket();
  channel.attach(next);
  next.receive({ epoch: peer, received: 0, peer: first.packets[0].epoch });
  expect(next.packets.slice(1, 8)).toEqual(
    Array.from({ length: 7 }, (_, i) => ({ seq: i + 1, payload: null })),
  );
  expect(next.packets[8]).toMatchObject({ method: "event", payload: { keep: true }, seq: 8 });
  next.fail = true;
  channel.notify("surface_lease_revoke", {});
  await vi.waitFor(() => expect(changed).toHaveBeenLastCalledWith(false, false));
  expect(channel.connected).toBe(false);
  channel.close();
});

const target = { hostId: "device", surfaceId: "browser:default" };
const info = {
  hostId: target.hostId,
  id: target.surfaceId,
  kind: "browser",
  title: "Browser",
  available: true,
  width: 1280,
  height: 720,
} as const;
const picture: SurfaceSnapshotReply = {
  type: "surface_frame",
  hostId: target.hostId,
  geometryEpoch: 0,
  data: "AAAA",
  meta: {
    surfaceId: target.surfaceId,
    width: 640,
    height: 360,
    bytes: 3,
    tier: "server",
    seq: 1,
    timestamp: Date.now(),
    mime: "image/jpeg",
  },
};

it("requires a watch identity without aliasing oversized IDs to an existing request", () => {
  const sessions = new SurfaceSessions<string>();
  const notify = vi.fn();
  const send = vi.fn();
  const key = "a".repeat(256);
  sessions.connect("client", { canWatch: () => false, canControl: () => false }, send, vi.fn());
  const device = sessions.router.connectDevice({
    hostId: target.hostId,
    notify,
    snapshot: vi.fn(),
    close: vi.fn(),
  });
  try {
    device.register(info);
    for (const [requestId, code, echoed] of [
      [undefined, "unavailable", undefined],
      ["", "unavailable", ""],
      [" ", "unavailable", " "],
      ["a".repeat(257), "unavailable", undefined],
      [key, "denied", key],
    ]) {
      sessions.route("client", { type: "surface_watch", ...target, tier: "server", requestId });
      expect(send).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: "surface_error",
          operation: "surface_watch",
          code,
          requestId: echoed,
        }),
      );
    }
    expect(notify).not.toHaveBeenCalled();
  } finally {
    sessions.close();
  }
});

it("keeps snapshots scoped, forwards each watch, and withholds pending and observer credentials", async () => {
  const sessions = new SurfaceSessions<string>();
  const send = vi.fn<(message: SurfaceNodeNotification) => void | Promise<void>>();
  const close = vi.fn();
  const grant = gate();
  const device = sessions.router.connectDevice({
    hostId: info.hostId,
    notify: send,
    grant: () => grant.promise,
    snapshot: () => Promise.resolve(picture),
    close,
  });
  const server = vi.fn();
  const relay = vi.fn();
  const direct = vi.fn();
  const access = { canWatch: () => true, canControl: () => true };
  sessions.connect("server", access, server, vi.fn());
  sessions.connect("relay", access, relay, vi.fn());
  sessions.connect("direct", access, direct, vi.fn());
  try {
    device.register(info, 0);
    sessions.route("server", {
      type: "surface_watch",
      requestId: crypto.randomUUID(),
      ...target,
      tier: "server",
    });
    sessions.route("relay", {
      type: "surface_watch",
      requestId: crypto.randomUUID(),
      ...target,
      tier: "relay",
    });
    sessions.route("direct", {
      type: "surface_watch",
      requestId: crypto.randomUUID(),
      ...target,
      tier: "direct",
    });
    expect(send.mock.calls.map(([event]) => event)).toEqual(
      ["server", "relay", "relay"].map((tier) => ({ type: "surface_watch", ...target, tier })),
    );
    const frame = { ...picture, meta: { ...picture.meta, tier: "relay" } };
    device.receive(frame);
    expect(server).not.toHaveBeenCalledWith(frame);
    expect(relay).toHaveBeenCalledWith(frame);
    expect(direct).toHaveBeenCalledWith(frame);
    sessions.route("server", { type: "surface_snapshot", ...target, requestId: "snapshot ID" });
    await vi.waitFor(() =>
      expect(server).toHaveBeenCalledWith({ ...picture, requestId: "snapshot ID" }),
    );
    expect(relay).not.toHaveBeenCalledWith(expect.objectContaining({ requestId: "snapshot ID" }));

    sessions.route("server", {
      type: "surface_lease_grant",
      ...target,
      holder: "human",
      ttlMs: 10000,
    });
    sessions.route("server", { type: "surface_list", requestId: "before" });
    expect(server).toHaveBeenLastCalledWith({
      type: "surface_list",
      requestId: "before",
      surfaces: [{ ...info, controlMode: "idle", geometryEpoch: 0 }],
    });
    grant.resolve();
    const owner = () => server.mock.lastCall?.[0] as SurfaceStateMessage | undefined;
    await vi.waitFor(() => expect(owner()?.surface?.lease?.holder).toBe("human"));
    sessions.route("relay", { type: "surface_list", requestId: "observer" });
    expect(relay).toHaveBeenLastCalledWith({
      type: "surface_list",
      requestId: "observer",
      surfaces: [
        {
          ...info,
          controlMode: "human",
          geometryEpoch: 0,
          leaseExpiresAt: owner()?.surface.lease?.expiresAt,
        },
      ],
    });

    send.mockRejectedValueOnce(Error("Lost revoke"));
    sessions.route("server", { type: "surface_unwatch", ...target });
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    sessions.route("direct", { type: "surface_list", requestId: "after" });
    expect(direct).toHaveBeenLastCalledWith({
      type: "surface_list",
      requestId: "after",
      surfaces: [],
    });
  } finally {
    sessions.close();
  }
});

it("reports declined Android control only to the requester without leaking the device error", async () => {
  const sessions = new SurfaceSessions<string>();
  const ask = vi.fn();
  const other = vi.fn();
  const access = { canWatch: () => true, canControl: () => true };
  sessions.connect("requester", access, ask, vi.fn());
  sessions.connect("observer", access, other, vi.fn());
  try {
    const device = sessions.router.connectDevice({
      hostId: info.hostId,
      notify: vi.fn(),
      grant: () => Promise.reject(new Error("private rejection")),
      snapshot: () => Promise.resolve(picture),
      close: vi.fn(),
    });
    device.register({ ...info, kind: "android", projection: "active" });
    sessions.route("requester", {
      type: "surface_lease_grant",
      ...target,
      holder: "human",
      ttlMs: 10000,
    });
    await vi.waitFor(() =>
      expect(ask).toHaveBeenLastCalledWith({
        type: "surface_error",
        code: "denied",
        ...target,
        operation: "surface_lease_grant",
      }),
    );
    expect(other).not.toHaveBeenCalledWith(expect.objectContaining({ type: "surface_error" }));
    expect(JSON.stringify(ask.mock.calls)).not.toContain("private rejection");
  } finally {
    sessions.close();
  }
});

it("acknowledges exactly the Android outbox identity after durable insertion", async () => {
  using db = new DatabaseSync(":memory:");
  const store = new NodeMessageStore((sql, ...args) => db.prepare(sql).all(...args));
  const row = {
    msgId: "android-message",
    seq: 9,
    role: "assistant",
    workspaceId: "w",
    text: "Done",
    timestamp: 123,
  };
  const messages = [row];
  const persist = gate();
  const request = vi.fn((method: string, raw: unknown) => {
    const input = raw as { requestId: string; msgId?: string; seq?: number };
    if (method === "node_sync_pull")
      return Promise.resolve({
        type: method,
        requestId: input.requestId,
        result: { messages: [...messages] },
      });
    expect(input).toMatchObject({ msgId: row.msgId, seq: row.seq });
    expect(db.prepare("SELECT host,msg_id,seq FROM node_messages").all()).toEqual([
      { host: "android", msg_id: row.msgId, seq: row.seq },
    ]);
    messages.pop();
    return Promise.resolve({
      type: method,
      requestId: input.requestId,
      result: { acknowledged: true },
    });
  });
  const sync = new NodeSync("android", request, async (host, message) => {
    store.record(host, message);
    store.record(host, message);
    expect(() => store.record(host, { ...message, seq: message.seq + 1 })).toThrow(/identity/);
    await persist.promise;
  });
  try {
    sync.available();
    await vi.waitFor(() => expect(db.prepare("SELECT seq FROM node_messages").get()).toBeDefined());
    expect(request.mock.calls.map(([method]) => method)).toEqual(["node_sync_pull"]);
    persist.resolve();
    await vi.waitFor(() => expect(messages).toEqual([]));
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      "node_sync_pull",
      "node_sync_ack",
      "node_sync_pull",
    ]);
  } finally {
    sync.disconnect();
  }
});
