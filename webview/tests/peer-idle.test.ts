import { afterEach, expect, it, vi } from "vitest";
import {
  closePeerConnections,
  focusPeer,
  hasReadyPeer,
  pooledTransfer,
  syncPeerWorkspaces,
} from "../src/panels/browser-peer-pool";
import type { PeerRequest } from "../../service/src/transport/pool-signal";

const paths = vi.hoisted(() => [] as { close(): void }[]);
vi.mock("../../service/src/transport/multiplex", () => ({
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
        exchange: (offset: number) => Promise.resolve({ data: Uint8Array.of(offset) }),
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(["connection", "channel"])("replaces only the lost %s on a rejected bind", async (lost) => {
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
      if (binds.length === 1 || (lost === "connection" && request.link === binds[0]))
        return Promise.resolve(
          Response.json({ error: "WebRTC " + lost + " lost" }, { status: 502 }),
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
    expect(binds).toHaveLength(2);
    expect(binds[0] === binds[1]).toBe(lost === "channel");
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
