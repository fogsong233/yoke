import { afterEach, expect, it, vi } from "vitest";
import {
  closePeerConnections,
  focusPeer,
  hasReadyPeer,
  pooledTransfer,
  syncPeerWorkspaces,
} from "../src/transport/browser-peer-pool";
import type { PeerRequest } from "agent-team-wire/transport/pool-signal";
import { blockSize, type Block } from "agent-team-wire/transport/peer";

const paths = vi.hoisted(() => [] as { close(): void }[]);
const exchanges = vi.hoisted(() => [] as number[][]);
vi.mock("agent-team-wire/transport/multiplex", () => ({
  MultiplexPeer: class {
    available = true;
    constructor(
      create: (options: RTCConfiguration) => unknown,
      route: string,
      _servers: unknown,
      private ended: () => void,
    ) {
      create({ iceTransportPolicy: route === "relay" ? "relay" : "all" });
      paths.push(this);
    }
    describe() {
      return Promise.resolve("answer");
    }
    ready() {
      return Promise.resolve();
    }
    open() {
      return {
        available: true,
        close() {},
        exchangeWindow: (blocks: readonly Block[]) => {
          exchanges.push(blocks.map(({ offset }) => offset));
          return Promise.resolve(
            blocks.map(({ offset }, index) => ({
              offset,
              data: new Uint8Array(index === blocks.length - 1 ? 1 : blockSize).fill(
                offset + index,
              ),
            })),
          );
        },
      };
    }
    close() {
      if (!this.available) return;
      this.available = false;
      this.ended();
    }
  },
}));

afterEach(() => {
  closePeerConnections();
  paths.length = 0;
  exchanges.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("binds only the winning link and shuts down a stalled direct accept", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      iceConnectionState = "connected";
    },
  );
  const offers: string[] = [];
  const binds: string[] = [];
  const closed: string[] = [];
  vi.stubGlobal("fetch", (_url: string, init: { body: string; signal: AbortSignal }) => {
    const q = JSON.parse(init.body) as PeerRequest;
    if (q.op === "offer") {
      offers.push(q.link);
      const sdp =
        "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 01\r\n";
      return Promise.resolve(Response.json({ op: "description", sdp, servers: [] }));
    }
    if (q.op === "accept" && q.link === offers[0])
      return new Promise<Response>((_, reject) =>
        init.signal.addEventListener("abort", () => reject(new Error("cancelled"))),
      );
    if (q.op === "close") closed.push(q.link);
    if (q.op === "bind") binds.push(q.link);
    return Promise.resolve(Response.json({ op: "ok" }));
  });
  const file = pooledTransfer(
    "w",
    "h",
    "file",
    new AbortController().signal,
    () => {},
    () => {
      throw Error("legacy");
    },
  );
  try {
    const read = file.read(42, 1);
    await vi.advanceTimersByTimeAsync(1200);
    expect(offers).toHaveLength(2);
    expect((await read).data).toEqual(Uint8Array.of(42));
    expect((await file.read(43, 1)).data).toEqual(Uint8Array.of(43));
    const next = await file.read(44, blockSize + 1);
    expect(next.data[blockSize - 1]).toBe(44);
    expect(next.data[blockSize]).toBe(45);
    expect(exchanges).toEqual([[42], [43], [44, 44 + blockSize]]);
    expect(binds).toEqual([offers[1]]);
    expect(closed).toEqual([offers[0]]);
  } finally {
    file.close();
  }
});

it.each(["connection", "channel", "gateway"])("scopes a failed bind to the %s", async (lost) => {
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      iceConnectionState = "connected";
    },
  );
  const binds: string[] = [];
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    const request = JSON.parse(init.body) as PeerRequest;
    if (request.op === "offer") {
      const sdp =
        "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 01\r\n";
      return Promise.resolve(Response.json({ op: "description", sdp, servers: [] }));
    }
    if (request.op === "bind") {
      binds.push(request.link);
      if (lost === "gateway" && binds.length === 1)
        return Promise.resolve(new Response(null, { status: 503 }));
      if (binds.length === 1 || (lost === "connection" && request.link === binds[0]))
        return Promise.resolve(
          Response.json(
            { code: lost === "connection" ? "link_lost" : "channel_lost", error: "Unavailable" },
            { status: 502 },
          ),
        );
    }
    return Promise.resolve(Response.json({ op: "ok" }));
  });
  const file = pooledTransfer(
    "w",
    "h",
    "file",
    new AbortController().signal,
    () => {},
    () => {
      throw Error("legacy");
    },
  );
  try {
    expect((await file.read(42, 1)).data).toEqual(Uint8Array.of(42));
    expect(exchanges).toEqual([[42]]);
    expect(binds).toHaveLength(2);
    expect(binds[0] === binds[1]).toBe(lost !== "connection");
  } finally {
    file.close();
  }
});

it.each(["direct", "relay"])(
  "handles a remote %s close before the browser idle timer",
  async (route) => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "RTCPeerConnection",
      class {
        iceConnectionState = "connected";
      },
    );
    const offers: string[] = [];
    vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
      const request = JSON.parse(init.body) as PeerRequest;
      if (request.op !== "offer") return Promise.resolve(Response.json({ op: "ok" }));
      offers.push(request.route);
      if (route !== request.route) return Promise.resolve(Response.json({ op: "lost" }));
      const sdp =
        "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 01\r\n";
      return Promise.resolve(Response.json({ op: "description", sdp, servers: [] }));
    });
    syncPeerWorkspaces([{ id: "w", hostId: "h" }], [{ id: "h", connected: true }], true);
    const leave = focusPeer("w", "h");
    if (!leave) throw Error("Peer warm-up did not start");
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(hasReadyPeer("w", "h")).toBe(true);
      await vi.advanceTimersByTimeAsync(24_000);
      paths[0].close();
      await vi.advanceTimersByTimeAsync(2000);
      expect(offers).toEqual(route === "direct" ? ["direct", "direct"] : ["direct", "relay"]);
      expect(hasReadyPeer("w", "h")).toBe(route === "direct");
    } finally {
      leave();
    }
  },
);
