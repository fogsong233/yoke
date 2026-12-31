import { afterEach, expect, it, vi } from "vitest";
import { decodePeerPacket } from "yoke-wire/transport/peer-packet";
import { LinkLost } from "yoke-wire/transport/route";
import { createSurfaceTransport, type SurfaceCenter } from "../src/surface/transport";
import {
  closePeerConnections,
  connectSurfacePeer,
  focusPeer,
  hasReadyPeer,
  pooledTransfer,
  syncPeerWorkspaces,
} from "../src/transport/browser-peer-pool";

const model = vi.hoisted(() => ({
  notify: vi.fn<(data: Uint8Array) => boolean>(() => true),
  ready: undefined as (() => void) | undefined,
  readyByRoute: new Map<string, () => void>(),
  closed: vi.fn<(route: string) => void>(),
  disconnect: undefined as (() => void) | undefined,
  openChannel: vi.fn<() => Promise<void>>(() => Promise.resolve()),
}));

vi.mock("yoke-wire/transport/multiplex", () => ({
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
    open(_id: string, _closed: unknown, _respond: unknown, _notify: unknown, priority?: string) {
      expect(priority).toBe("high");
      return {
        available: true,
        ready: model.openChannel,
        notify: model.notify,
        close() {
          this.available = false;
        },
      };
    }
    ready() {
      return new Promise<void>((resolve) => {
        model.ready = () => {
          this.connection.iceConnectionState = "connected";
          resolve();
        };
        model.readyByRoute.set(this.route, model.ready);
      });
    }
    close() {
      if (!this.available) return;
      this.available = false;
      this.connection.iceConnectionState = "closed";
      model.closed(this.route);
      this.ended();
    }
  },
}));

afterEach(() => {
  closePeerConnections();
  model.readyByRoute.clear();
  model.closed.mockClear();
  syncPeerWorkspaces([], [], false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("uses the pooled input channel for a browser on a device that also has a video screen", async () => {
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      iceConnectionState = "checking";
    },
  );
  const offers: object[] = [];
  const sdp =
    "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 f\r\n";
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    if (typeof init.body !== "string") throw Error("Missing offer");
    const q = JSON.parse(init.body) as { op: string };
    if (q.op === "offer") offers.push(q);
    return Promise.resolve(
      Response.json(q.op === "offer" ? { op: "description", sdp, servers: [] } : { op: "ok" }),
    );
  });
  syncPeerWorkspaces([], [{ id: "desktop", connected: true, peerMedia: true }], true);
  const target = { hostId: "desktop", surfaceId: "browser:default" };
  model.ready = undefined;
  const connecting = connectSurfacePeer(target, vi.fn(), vi.fn(), new AbortController().signal);
  await vi.waitFor(() => expect(model.ready).toBeDefined());
  (model.ready as (() => void) | undefined)?.();
  const peer = await connecting;
  const input = {
    ...target,
    type: "surface_human_input",
    inputSeq: 1,
    leaseId: "human-1",
    geometryEpoch: 7,
    input: { type: "click", x: 7, y: 8 },
  } as const;
  expect(offers).toHaveLength(1);
  expect(offers[0]).not.toHaveProperty("media");
  expect(peer.sendInput?.(input)).toBe(true);
  expect(decodePeerPacket(model.notify.mock.calls[0][0])?.header).toEqual(input);
  model.notify.mockReturnValueOnce(false);
  expect(peer.sendInput?.(input)).toBe(false);
  peer.close();
  expect(peer.sendInput?.(input)).toBe(false);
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
        return Promise.resolve(
          Response.json({ code: "link_lost", error: "Any localized reason" }, { status: 502 }),
        );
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

it.each([401, 403])(
  "never offers TURN for an authorization failure, even with stale link text (%s)",
  async (status) => {
    const routes: unknown[] = [];
    vi.stubGlobal("RTCPeerConnection", class {});
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      if (typeof init.body !== "string") throw Error("Expected a signaling request");
      const q = JSON.parse(init.body) as { op: string; route?: string };
      if (q.op === "offer") routes.push(q.route);
      return Promise.resolve(
        Response.json({ error: "WebRTC connection lost", code: "denied" }, { status }),
      );
    });
    syncPeerWorkspaces([], [{ id: "desktop", connected: true, peerMedia: true }], true);
    await expect(
      connectSurfacePeer(
        { hostId: "desktop", surfaceId: "screen" },
        vi.fn(),
        vi.fn(),
        new AbortController().signal,
        { kind: "desktop", stream: "video" },
      ),
    ).rejects.toMatchObject({ code: "denied" });
    expect(routes).toEqual(["direct"]);
  },
);

it("keeps the TURN candidate when direct loses its surface channel before the first frame", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "RTCPeerConnection",
    class extends EventTarget {
      iceConnectionState = "checking";
      close() {}
    },
  );
  const target = { hostId: "desktop", surfaceId: "display" };
  const send = vi.fn<SurfaceCenter["send"]>(() => true);
  const center: SurfaceCenter = {
    connected: () => true,
    send,
    request: () => false,
    subscribe: () => () => {},
    disconnect: vi.fn(),
  };
  const sdp =
    "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 f\r\n";
  const offers: string[] = [];
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    if (typeof init.body !== "string") throw Error("Expected signaling request");
    const q = JSON.parse(init.body) as { op: string; route: string };
    if (q.op === "offer") offers.push(q.route);
    return Promise.resolve(
      Response.json(q.op === "offer" ? { op: "description", sdp, servers: [] } : { op: "ok" }),
    );
  });
  model.openChannel.mockRejectedValueOnce(new LinkLost());
  const transport = createSurfaceTransport({ center, connectPeer: connectSurfacePeer });
  const watch = transport.watch(target, vi.fn(), {
    surface: {
      hostId: target.hostId,
      id: target.surfaceId,
      kind: "desktop",
      stream: "video",
      title: "Desktop",
      width: 1920,
      height: 1080,
      controlMode: "idle",
      available: true,
    },
    onControl: vi.fn(),
  });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(offers).toEqual(["direct", "relay"]);
    model.readyByRoute.get("direct")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(model.closed.mock.calls).toEqual([["direct"]]);
    expect(send).not.toHaveBeenCalled();
    model.readyByRoute.get("relay")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: "surface_watch", tier: "relay", candidate: true }),
    );
    expect(model.closed.mock.calls).toEqual([["direct"]]);
  } finally {
    watch.close();
  }
  expect(model.closed.mock.calls).toEqual([["direct"], ["relay"]]);
});
