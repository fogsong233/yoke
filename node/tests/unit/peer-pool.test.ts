import { PeerFailure } from "agent-team-wire/transport/route";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { nodeRtc } from "../../src/transport/rtc";
import { devicePeerPool } from "../../src/transport/device-pool";
import { DevicePool } from "agent-team-wire/transport/device-pool";
import { MultiplexPeer } from "agent-team-wire/transport/multiplex";
import {
  DevicePairs,
  directIdle,
  PeerPool,
  relayIdle,
  type PooledPath,
} from "agent-team-wire/transport/pool";
import { channelClient } from "agent-team-wire/transport/pooled-client";
import { acquireDevicePair } from "agent-team-wire/transport/pooled-center";
import type { PoolCommand } from "agent-team-wire/transport/pool-signal";
import type { DeviceOwner } from "agent-team-wire/transport/peer-owner";
import { parsePeerReply } from "agent-team-wire/transport/peer-reply";
import { encodePeerPacket, receivePeerPacket } from "agent-team-wire/transport/peer-packet";
import { LinkLost, type Route } from "agent-team-wire/transport/route";

afterEach(() => vi.useRealTimers());

it("shares one peer pool per device session and closes only that session on abort", () => {
  const first = new AbortController();
  const second = new AbortController();
  const files = devicePeerPool(first.signal);
  const surfaces = devicePeerPool(first.signal);
  const other = devicePeerPool(second.signal);
  expect(surfaces).toBe(files);
  expect(other).not.toBe(files);
  const closeFirst = vi.spyOn(files, "close");
  const closeSecond = vi.spyOn(other, "close");
  first.abort();
  expect(closeFirst).toHaveBeenCalledOnce();
  expect(closeSecond).not.toHaveBeenCalled();
  second.abort();
  expect(closeSecond).toHaveBeenCalledOnce();
});

it("checks pooled signaling replies before sending them to the browser RTC stack", () => {
  const sdp =
    "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 ab\r\n";
  const server = { urls: ["turns:relay:443"], username: "user", credential: "short" };
  const reply = { op: "description", sdp, servers: [server] };
  expect(parsePeerReply(reply)).toEqual(reply);
  for (const invalid of [
    { op: "ok", extra: true },
    { ...reply, sdp: sdp + "m=audio 7 UDP 9\r\n" },
    { ...reply, sdp: sdp + "a=candidate:1\r\n".repeat(65) },
    { ...reply, servers: Array.from({ length: 9 }, () => server) },
    { ...reply, servers: [{ ...server, urls: ["https://example.org"] }] },
    { ...reply, servers: [{ ...server, extra: "x" }] },
  ])
    expect(() => parsePeerReply(invalid)).toThrow("Invalid peer reply");
});

function path(route: Route) {
  return {
    route,
    available: true,
    close() {
      this.available = false;
    },
  };
}

function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("prewarms once and shares negotiation across concurrent users of a device", async () => {
  vi.useFakeTimers();
  const pool = new PeerPool<string, PooledPath>();
  const dial = vi.fn((route: Route) => Promise.resolve(path(route)));
  const leave = pool.warm("device", dial);
  const first = pool.acquire("device", dial);
  const second = pool.acquire("device", dial);
  const cancelled = first.ready();
  first.close();
  await expect(cancelled).rejects.toThrow(LinkLost);
  const opened = await second.ready();
  expect(dial).toHaveBeenCalledOnce();
  leave();
  await vi.advanceTimersByTimeAsync(directIdle + 1);
  expect(opened.available).toBe(true);
  second.close();
  await vi.advanceTimersByTimeAsync(directIdle + 1);
  expect(opened.available).toBe(false);
  pool.close();
});

it("protects an acquired lease while the first block is being read", async () => {
  vi.useFakeTimers();
  const pool = new PeerPool<string, PooledPath>();
  const dial = (route: Route) => Promise.resolve(path(route));
  const first = pool.acquire("a", dial);
  const opened = await first.ready();
  first.close();
  await vi.advanceTimersByTimeAsync(directIdle - 1);
  const next = pool.acquire("a", dial);
  await vi.advanceTimersByTimeAsync(2);
  expect(await next.ready()).toBe(opened);
  next.close();
  pool.close();
});

it("retries direct after loss and releases an idle relay even while focused", async () => {
  vi.useFakeTimers();
  const pool = new PeerPool<string, PooledPath>();
  const direct = path("direct");
  const relay = path("relay");
  const dial = vi.fn<(route: Route) => Promise<PooledPath>>().mockResolvedValue(direct);
  const leave = pool.warm("device", dial);
  const first = pool.acquire("device", dial);
  expect(await first.ready()).toBe(direct);
  direct.close();
  dial.mockRejectedValueOnce(new LinkLost()).mockResolvedValueOnce(relay);
  expect(await first.ready()).toBe(relay);
  expect(dial.mock.calls.map(([route]) => route)).toEqual(["direct", "direct", "relay"]);
  first.close();
  await vi.advanceTimersByTimeAsync(relayIdle + 1);
  expect(relay.available).toBe(false);
  leave();
  pool.close();
});

it("tries direct after the relay cooldown only between active users", async () => {
  vi.useFakeTimers();
  const pool = new PeerPool<string, PooledPath>();
  const direct = path("direct");
  const relay = path("relay");
  const dial = vi.fn<(route: Route) => Promise<PooledPath>>().mockResolvedValue(direct);
  dial.mockRejectedValueOnce(new LinkLost()).mockResolvedValueOnce(relay);
  const first = pool.acquire("device", dial);
  expect(await first.ready()).toBe(relay);
  await vi.advanceTimersByTimeAsync(30001);
  const other = pool.acquire("device", dial);
  expect(await other.ready()).toBe(relay);
  first.close();
  other.close();
  const next = pool.acquire("device", dial);
  expect(await next.ready()).toBe(direct);
  expect(relay.available).toBe(false);
  next.close();
  pool.close();
});

it("races a new TURN connection if the standby dies during a direct retry", async () => {
  vi.useFakeTimers();
  const pool = new PeerPool<string, PooledPath>();
  const standby = path("relay"),
    replacement = path("relay");
  const late = gate<PooledPath>();
  const dial = vi
    .fn<(route: Route, signal: AbortSignal, checking: () => void) => Promise<PooledPath>>()
    .mockRejectedValueOnce(new LinkLost())
    .mockResolvedValueOnce(standby)
    .mockImplementationOnce((_route, _signal, checking) => {
      checking();
      return late.promise;
    })
    .mockResolvedValueOnce(replacement);
  const first = pool.acquire("a", dial);
  expect(await first.ready()).toBe(standby);
  await vi.advanceTimersByTimeAsync(31000);
  first.close();
  const next = pool.acquire("a", dial);
  const status = vi.fn();
  const pending = next.ready(status);
  await vi.advanceTimersByTimeAsync(100);
  standby.close();
  await vi.advanceTimersByTimeAsync(250);
  expect(status).toHaveBeenLastCalledWith("connecting");
  await vi.advanceTimersByTimeAsync(850);
  expect(dial).toHaveBeenCalledTimes(4);
  expect(await pending).toBe(replacement);
  late.resolve(path("direct"));
  next.close();
  pool.close();
});

it("keeps devices independent and does not relay after an authorization error", async () => {
  const pool = new PeerPool<string, PooledPath>();
  const dial = vi.fn((route: Route) => Promise.resolve(path(route)));
  const first = pool.acquire("first", dial);
  await first.ready();
  dial.mockRejectedValueOnce(Error("Access revoked"));
  const second = pool.acquire("second", dial);
  await expect(second.ready()).rejects.toThrow("Access revoked");
  expect((await first.ready()).available).toBe(true);
  expect(dial.mock.calls.map(([route]) => route)).toEqual(["direct", "direct"]);
  first.close();
  second.close();
  pool.close();
});

it("keeps a working relay available during a stalled direct retry", async () => {
  vi.useFakeTimers();
  const pool = new PeerPool<string, PooledPath>();
  const relay = path("relay");
  const attempt = gate<PooledPath>();
  const dial = vi
    .fn<(route: Route) => Promise<PooledPath>>()
    .mockRejectedValueOnce(new LinkLost())
    .mockResolvedValueOnce(relay)
    .mockReturnValueOnce(attempt.promise);
  const first = pool.acquire("a", dial);
  expect(await first.ready()).toBe(relay);
  await vi.advanceTimersByTimeAsync(31000);
  first.close();
  const next = pool.acquire("a", dial);
  const ready = next.ready();
  expect(pool.readyPath("a")).toBe(relay);
  await vi.advanceTimersByTimeAsync(350);
  expect(await ready).toBe(relay);
  const late = path("direct");
  attempt.resolve(late);
  await vi.advanceTimersByTimeAsync(0);
  expect(late.available).toBe(false);
  expect(relay.available).toBe(true);
  next.close();
  pool.close();
});

it("races a single relay only when a user needs a stalled ICE check and drops a late direct link", async () => {
  vi.useFakeTimers();
  const pool = new PeerPool<string, PooledPath>();
  const direct = gate<PooledPath>();
  const relay = path("relay");
  const dial = vi.fn((route: Route, _signal: AbortSignal, checking: () => void) => {
    if (route === "relay") return Promise.resolve(relay);
    checking();
    return direct.promise;
  });
  const leave = pool.warm("a", dial);
  await vi.advanceTimersByTimeAsync(1500);
  expect(dial).toHaveBeenCalledOnce();
  const a = pool.acquire("a", dial);
  const b = pool.acquire("a", dial);
  const opened = Promise.all([a.ready(), b.ready()]);
  await vi.advanceTimersByTimeAsync(0);
  expect(dial.mock.calls.map(([route]) => route)).toEqual(["direct", "relay"]);
  expect(await opened).toEqual([relay, relay]);
  expect(dial.mock.calls[0][1].aborted).toBe(true);
  const late = path("direct");
  direct.resolve(late);
  await vi.advanceTimersByTimeAsync(0);
  expect(late.available).toBe(false);
  expect(pool.readyPath("a")).toBe(relay);
  a.close();
  b.close();
  leave();
  pool.close();
});

it("leaves the direct check running if the speculative relay is unavailable", async () => {
  vi.useFakeTimers();
  const pool = new PeerPool<string, PooledPath>();
  const ready = gate<PooledPath>();
  const dial = vi.fn((route: Route, _signal: AbortSignal, checking: () => void) => {
    if (route === "relay") return Promise.reject(Error("No TURN"));
    checking();
    return ready.promise;
  });
  const lease = pool.acquire("a", dial);
  const status = vi.fn();
  const result = lease.ready(status);
  await vi.advanceTimersByTimeAsync(300);
  expect(dial).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1000);
  expect(dial).toHaveBeenCalledTimes(2);
  expect(status).toHaveBeenLastCalledWith("connecting");
  const direct = path("direct");
  ready.resolve(direct);
  expect(await result).toBe(direct);
  lease.close();
  pool.close();
});

it.each(["capacity", "denied"] as const)(
  "handles a speculative relay rejection after direct releases its slot (%s)",
  async (message) => {
    vi.useFakeTimers();
    const pool = new PeerPool<string, PooledPath>();
    const direct = gate<PooledPath>();
    const relay = path("relay");
    const dial = vi
      .fn<(route: Route, signal: AbortSignal, checking: () => void) => Promise<PooledPath>>()
      .mockImplementationOnce((_route, _signal, checking) => {
        checking();
        return direct.promise;
      })
      .mockRejectedValueOnce(new PeerFailure(message, "Identical failure display text"))
      .mockResolvedValueOnce(relay);
    const lease = pool.acquire("a", dial);
    const result = lease.ready().catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(1200);
    expect(dial).toHaveBeenCalledTimes(2);
    const lost = path("direct");
    lost.close();
    direct.resolve(lost);
    if (message === "denied") {
      expect(await result).toBe("Identical failure display text");
      expect(dial).toHaveBeenCalledTimes(2);
    } else {
      expect(await result).toBe(relay);
      expect(dial).toHaveBeenCalledTimes(3);
    }
    lease.close();
    pool.close();
  },
);

it("does not request TURN while waiting for a server grant, and cancels both routes on revocation", async () => {
  vi.useFakeTimers();
  const pool = new PeerPool<string, PooledPath>();
  const check = gate<void>();
  const dial = vi.fn(async (route: Route, signal: AbortSignal, checking: () => void) => {
    await check.promise;
    if (route === "direct") checking();
    return new Promise<PooledPath>((_, reject) =>
      signal.addEventListener("abort", () => reject(new LinkLost())),
    );
  });
  const lease = pool.acquire("a", dial);
  const result = expect(lease.ready()).rejects.toThrow(LinkLost);
  await vi.advanceTimersByTimeAsync(5000);
  expect(dial).toHaveBeenCalledOnce();
  check.resolve();
  await vi.advanceTimersByTimeAsync(1300);
  expect(dial).toHaveBeenCalledTimes(2);
  pool.drop("a");
  await result;
  expect(dial.mock.calls.every(([, signal]) => signal.aborted)).toBe(true);
  expect(pool.readyPath("a")).toBeUndefined();
  lease.close();
});

it("reuses the same physical connection when the device roles reverse", async () => {
  const pool = new DevicePairs<PooledPath>();
  const dial = vi.fn((route: Route) => Promise.resolve(path(route)));
  const sender = {};
  const recipient = {};
  const a = pool.acquire(sender, recipient, dial);
  const b = pool.acquire(recipient, sender, dial);
  expect(await a.ready()).toBe(await b.ready());
  expect(dial).toHaveBeenCalledOnce();
  a.close();
  b.close();
  pool.close();
});

it("drops the stalled link on both Nodes and reuses the winning relay in reverse", async () => {
  vi.useFakeTimers();
  const sdp =
    "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 01\r\n";
  const delayed = gate<{ op: "lost" }>();
  const offers: string[] = [];
  const drops: string[] = [];
  const side = {
    device: {},
    ice: () => Promise.resolve([]),
    pool: (_owner: DeviceOwner, q: PoolCommand) => {
      if (q.op === "offer") offers.push(q.link);
      if (q.op === "drop") drops.push(q.link);
      if (q.op === "accept" && q.link === offers[0]) return delayed.promise;
      return Promise.resolve(
        q.op === "offer" || q.op === "answer" ? { op: "description", sdp } : { op: "ok" },
      );
    },
  };
  const other = { ...side, device: {} };
  const lease = acquireDevicePair(side, other);
  const pending = lease.ready();
  await vi.advanceTimersByTimeAsync(1200);
  expect(offers).toHaveLength(2);
  const path = await pending;
  expect(path.link).toBe(offers[1]);
  delayed.resolve({ op: "lost" });
  const second = acquireDevicePair(other, side);
  expect(await second.ready()).toBe(path);
  expect(drops).toEqual([offers[0], offers[0]]);
  lease.close();
  second.close();
  await vi.advanceTimersByTimeAsync(relayIdle + 1);
  expect(drops.slice(2)).toEqual([offers[1], offers[1]]);
});

it.each(["offer", "answer"])("drops a losing relay before its %s RPC completes", async (op) => {
  vi.useFakeTimers();
  const sdp =
    "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 01\r\n";
  const direct = gate<{ op: "ok" }>(),
    relay = gate<{ op: "lost" }>();
  const drops: string[] = [];
  let stalled: string | undefined;
  const side = {
    device: {},
    ice: () => Promise.resolve([]),
    pool: (_owner: DeviceOwner, q: PoolCommand) => {
      if (q.op === "drop") drops.push(q.link);
      if (q.op === "accept") return direct.promise;
      if ((q.op === "offer" || q.op === "answer") && q.route === "relay" && q.op === op) {
        stalled = q.link;
        return relay.promise;
      }
      return Promise.resolve({ op: "description", sdp });
    },
  };
  const lease = acquireDevicePair(side, { ...side, device: {} });
  const pending = lease.ready();
  await vi.advanceTimersByTimeAsync(950);
  expect(stalled).toBeTruthy();
  direct.resolve({ op: "ok" });
  const winner = await pending;
  expect(winner.route).toBe("direct");
  expect(drops).toEqual([stalled, stalled]);
  relay.resolve({ op: "lost" });
  await vi.advanceTimersByTimeAsync(0);
  expect(drops).toHaveLength(2);
  lease.close();
  await vi.advanceTimersByTimeAsync(directIdle + 1);
});

it("cancels and revokes a logical channel independently on a real connection", async () => {
  const factory = await nodeRtc();
  const scope = new AbortController();
  const registry = new DevicePool(() => Promise.resolve(factory), scope.signal);
  const linkId = randomUUID();
  const peer = new MultiplexPeer(factory, "direct", [], () => {});
  try {
    const owner: DeviceOwner = { kind: "device", id: "a".repeat(64) };
    const remote = await registry.create(linkId, owner, "direct", []);
    await peer.accept(await remote.peer.describe(await peer.describe()));
    await Promise.all([peer.ready(), remote.peer.ready()]);
    remote.connected();
    expect(registry.link(linkId, { ...owner })).toBe(remote);
    expect(() => registry.link(linkId, { kind: "browser", id: owner.id })).toThrow(LinkLost);
    expect(() => registry.link(linkId, { kind: "device", id: "b".repeat(64) })).toThrow(LinkLost);
    registry.drop(linkId, { kind: "browser", id: owner.id });

    const first = randomUUID();
    const second = randomUUID();
    const reversed = randomUUID();
    const one = new AbortController();
    const two = new AbortController();
    const echo = ({ offset, data }: { offset: number; data: Uint8Array }) =>
      Promise.resolve({ offset, data });
    const source = peer.open(first);
    const firstBinding = remote.bind(first, one, one.signal, echo);
    const secondBinding = remote.bind(second, two, two.signal, echo);
    const reverseBinding = peer.listen(reversed, echo);
    const reverse = remote.bind(reversed, two, two.signal);
    const other = peer.open(second);
    await Promise.all([firstBinding.ready(), secondBinding.ready(), reverseBinding.ready]);
    const unknown = peer.open(randomUUID());
    await expect(unknown.exchange(0)).rejects.toThrow(LinkLost);
    await expect(
      Promise.all([
        source.exchange(1, new Uint8Array(256 * 1024).fill(7)),
        other.exchange(2, Uint8Array.of(1, 2)),
        reverse.send(3, Uint8Array.of(9)),
      ]),
    ).resolves.toMatchObject([{ offset: 1 }, { offset: 2 }, { offset: 3 }]);

    const received: (string | ArrayBuffer)[] = [];
    const label = randomUUID();
    const surface = peer.open(
      label,
      undefined,
      receivePeerPacket((packet) => received.push(packet)),
    );
    const stream = remote.stream(label, () => {});
    const media = await stream.ready;
    const screenshot = new Uint8Array(70_000).fill(9);
    const frame = { type: "surface_frame", geometryEpoch: 3 };
    await Promise.all([
      media.exchange(0, encodePeerPacket(frame, screenshot)),
      other.exchange(4, Uint8Array.of(5)),
    ]);
    expect(received).toEqual([JSON.stringify(frame), screenshot.buffer]);
    stream.close();
    surface.close();

    one.abort();
    expect(() => remote.channel(first, one)).toThrow(LinkLost);
    expect(() => remote.bind(first, two, two.signal, echo)).toThrow("Channel already used");
    expect(() => remote.channel(second, one)).toThrow(LinkLost);
    expect((await other.exchange(4, Uint8Array.of(5))).data).toEqual(Uint8Array.of(5));
    expect(peer.available).toBe(true);

    const reuse = new PeerPool<object, MultiplexPeer>();
    const lease = reuse.acquire({}, () => Promise.resolve(peer));
    const connect = vi.fn(async (_path: MultiplexPeer, label: string, signal: AbortSignal) => {
      await remote.bind(label, two, signal, echo).ready();
    });
    const client = channelClient(lease, connect, two.signal);
    try {
      expect((await client.exchange(5, Uint8Array.of(99))).data).toEqual(Uint8Array.of(99));
      expect((await client.exchange(6, Uint8Array.of(98))).data).toEqual(Uint8Array.of(98));
      expect(connect).toHaveBeenCalledOnce();
    } finally {
      client.close();
      reuse.close();
    }
  } finally {
    scope.abort();
    peer.close();
  }
}, 15000);
