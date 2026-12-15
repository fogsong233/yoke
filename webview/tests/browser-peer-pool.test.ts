import { afterEach, expect, it, vi } from "vitest";
import {
  closePeerConnections,
  focusPeer,
  hasReadyPeer,
  pooledTransfer,
  syncPeerWorkspaces,
} from "../src/panels/browser-peer-pool";

const model = vi.hoisted(() => ({
  ready: undefined as (() => void) | undefined,
  disconnect: undefined as (() => void) | undefined,
}));

vi.mock("../../service/src/transport/multiplex", () => ({
  MultiplexPeer: class {
    available = true;
    connection: { iceConnectionState: string };
    constructor(
      factory: (config: object) => { iceConnectionState: string },
      readonly route: string,
      _servers: unknown,
      private ended: () => void,
    ) {
      this.connection = factory({});
      model.disconnect = () => this.close();
    }
    describe() {
      return Promise.resolve("answer");
    }
    ready() {
      return new Promise<void>((resolve) => {
        model.ready = () => {
          this.connection.iceConnectionState = "connected";
          resolve();
        };
      });
    }
    close() {
      if (!this.available) return;
      this.available = false;
      this.connection.iceConnectionState = "closed";
      this.ended();
    }
  },
}));

afterEach(() => {
  closePeerConnections();
  syncPeerWorkspaces([], [], false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each([200, 401, 403])(
  "uses legacy negotiation only on explicit lack of pool support (%s)",
  async (status) => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        Response.json(
          status === 200 ? { op: "unsupported" } : { error: "Transfer access revoked" },
          { status },
        ),
      ),
    );
    const receipt = { offset: 0, data: Uint8Array.of(7), sha256: undefined };
    const legacy = vi.fn(() => ({
      close: () => {},
      roundTrip: () => Promise.resolve(undefined),
      read: () => Promise.resolve(receipt),
      write: () => Promise.resolve({ offset: 1 }),
    }));
    const client = pooledTransfer(
      "first",
      "a",
      "file",
      new AbortController().signal,
      () => {},
      legacy,
    );
    try {
      if (status === 200) {
        expect(await client.read(0, 1)).toEqual(receipt);
        expect(legacy).toHaveBeenCalledOnce();
      } else {
        await expect(client.read(0, 1)).rejects.toThrow("Transfer access revoked");
        expect(legacy).not.toHaveBeenCalled();
      }
    } finally {
      client.close();
    }
  },
);

it("reports only a live path on the authorized device, and leaves an idle relay closed", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      iceConnectionState = "checking";
    },
  );
  const offers: string[] = [];
  const sdp =
    "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 f\r\n";
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    if (typeof init.body !== "string") throw Error("Expected JSON");
    const q = JSON.parse(init.body) as { op: string; route: string };
    if (q.op === "offer") {
      offers.push(q.route);
      if (q.route === "direct")
        return Promise.resolve(Response.json({ error: "WebRTC connection lost" }, { status: 502 }));
      return Promise.resolve(Response.json({ op: "description", sdp, servers: [] }));
    }
    return Promise.resolve(Response.json({ op: "ok" }));
  });
  const workspaces = [
    { id: "first", hostId: "a" },
    { id: "second", hostId: "a" },
    { id: "elsewhere", hostId: "b" },
  ];
  const hosts = [
    { id: "a", connected: true },
    { id: "b", connected: true },
  ];
  syncPeerWorkspaces(workspaces, hosts, true);
  const leave = focusPeer("first", "a");
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(hasReadyPeer("first")).toBe(false);
    expect(offers).toEqual(["direct", "relay"]);
    model.ready!();
    await vi.advanceTimersByTimeAsync(0);
    expect(hasReadyPeer("first", "a")).toBe(true);
    expect(hasReadyPeer("second")).toBe(true);
    expect(hasReadyPeer("first", "b")).toBe(false);
    expect(hasReadyPeer("elsewhere")).toBe(false);
    syncPeerWorkspaces(workspaces.slice(1), hosts, true);
    expect(hasReadyPeer("first")).toBe(false);
    expect(hasReadyPeer("second")).toBe(true);
    model.disconnect!();
    await vi.advanceTimersByTimeAsync(26000);
    expect(hasReadyPeer("second")).toBe(false);
    expect(offers).toEqual(["direct", "relay"]);
  } finally {
    leave?.();
  }
});
