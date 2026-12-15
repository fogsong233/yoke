import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { nodeRtc } from "../../src/node/rtc";
import { DevicePool } from "../../src/transport/device-pool";
import { MultiplexPeer } from "../../src/transport/multiplex";
import {
  DevicePairs,
  directIdle,
  PeerPool,
  relayIdle,
  type PooledPath,
} from "../../src/transport/pool";
import { channelClient } from "../../src/transport/pooled-client";
import { parsePeerReply } from "../../src/transport/peer-reply";
import { LinkLost, type Route } from "../../src/transport/route";

afterEach(() => vi.useRealTimers());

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

it("cancels and revokes a logical channel independently on a real connection", async () => {
  const factory = await nodeRtc();
  const scope = new AbortController();
  const registry = new DevicePool(() => Promise.resolve(factory), scope.signal);
  const linkId = randomUUID();
  const peer = new MultiplexPeer(factory, "direct", [], () => {});
  try {
    const remote = await registry.create(linkId, "owner", "direct", []);
    await peer.accept(await remote.peer.describe(await peer.describe()));
    await Promise.all([peer.ready(), remote.peer.ready()]);
    remote.connected();
    expect(() => registry.link(linkId, "other")).toThrow(LinkLost);
    registry.drop(linkId, "other");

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
