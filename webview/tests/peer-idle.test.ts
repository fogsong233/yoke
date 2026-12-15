import { afterEach, expect, it, vi } from "vitest";
import {
  closePeerConnections,
  focusPeer,
  hasReadyPeer,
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
