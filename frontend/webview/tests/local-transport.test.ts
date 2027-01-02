import { afterEach, expect, it, vi } from "vitest";
import { VIDEO_STALL_MS } from "yoke-wire/kernel/bindings";
import { PeerPool } from "yoke-wire/transport/pool";
import { LinkLost, type Route } from "yoke-wire/transport/route";
import {
  createSurfaceTransport,
  detectLocalNode,
  type ConnectSurfacePeer,
  type LocalNodeBridge,
  type SurfaceCenter,
  type SurfaceWatch,
} from "../src/surface/transport";
import type {
  SurfaceEvent,
  SurfaceFrameMeta,
  SurfaceInfo,
  SurfaceRequest,
} from "../src/surface/types";
import { connectPooledSurface } from "../src/transport/browser-peer-pool";

const anyWatchId: unknown = expect.stringMatching(/^\S{1,256}$/);
const local = { hostId: "phone", surfaceId: "android:screen" };
const remote = { hostId: "desktop", surfaceId: "browser:default" };
const bytes = new Uint8Array([40, 21, 10]).buffer;

function center() {
  let online = true;
  let connectionChanged: ((connected: boolean) => void) | undefined;
  let receive: ((packet: unknown) => void) | undefined;
  const replies = new Map<string, (packet: unknown) => void>();
  const link = {
    connected: () => online,
    send: vi.fn((_request: SurfaceRequest) => online),
    request: vi.fn<SurfaceCenter["request"]>((request, reply) => {
      if (!link.send(request)) return false;
      replies.set(request.type, reply);
      return true;
    }),
    disconnect: vi.fn(() => {
      online = false;
      connectionChanged?.(false);
    }),
    subscribe: vi.fn<SurfaceCenter["subscribe"]>((listener, connected) => {
      receive = listener;
      connectionChanged = connected;
      return () => {
        receive = undefined;
        connectionChanged = undefined;
      };
    }),
  };
  return {
    link,
    packets: () => link.send.mock.calls.map(([packet]) => packet),
    watchId: () =>
      link.send.mock.calls
        .map(([packet]) => packet)
        .filter((p) => p.type === "surface_watch")
        .at(-1)?.requestId,
    receive: (packet: unknown) => receive?.(packet),
    reply(type: string, packet: unknown) {
      const reply = replies.get(type);
      replies.delete(type);
      reply?.(packet);
    },
    connect(value: boolean) {
      online = value;
      connectionChanged?.(value);
    },
  };
}

function installBridge() {
  type Input = Parameters<LocalNodeBridge["postMessage"]>[0];
  const messages = new Set<(payload: Input) => void>();
  const disconnected = new Set<() => void>();
  const node = {
    hostId: local.hostId,
    postMessage: vi.fn<LocalNodeBridge["postMessage"]>(),
    onMessage(handler: (payload: Input) => void) {
      messages.add(handler);
      return () => messages.delete(handler);
    },
    onDisconnect(handler: () => void) {
      disconnected.add(handler);
      return () => disconnected.delete(handler);
    },
  };
  window.__ARTEAM_LOCAL_NODE__ = node;
  return {
    node,
    messages,
    receive: (packet: Input) => messages.forEach((handler) => handler(packet)),
    drop: () => disconnected.forEach((handler) => handler()),
    packets: () =>
      node.postMessage.mock.calls.map(([packet]) => JSON.parse(packet as string) as unknown),
  };
}

function frame(
  target: typeof local,
  tier: SurfaceFrameMeta["tier"],
  seq: number,
  msgId = "frame-" + seq,
) {
  return {
    type: "surface_frame",
    hostId: target.hostId,
    msgId,
    meta: {
      surfaceId: target.surfaceId,
      seq,
      timestamp: 1,
      mime: "image/webp",
      width: 360,
      height: 640,
      tier,
      bytes: bytes.byteLength,
    },
  };
}

function humanState() {
  const grantedAt = Date.now();
  return {
    type: "surface_state",
    surface: {
      id: local.surfaceId,
      hostId: local.hostId,
      title: "Android",
      kind: "android",
      width: 1080,
      height: 1920,
      available: true,
      controlMode: "human",
      lease: { leaseId: "test", holder: "human", grantedAt, expiresAt: grantedAt + 60_000 },
    },
  };
}

afterEach(() => {
  delete window.__ARTEAM_LOCAL_NODE__;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("routes a matching native host through its bridge and pairs binary frames on that channel", () => {
  const localNode = installBridge();
  const central = center();
  const connectPeer = vi.fn();
  const seen = vi.fn<(event: SurfaceEvent) => void>();
  const watch = createSurfaceTransport({ center: central.link, connectPeer }).watch(local, seen);
  expect(localNode.packets()).toEqual([
    { type: "surface_watch", requestId: anyWatchId, ...local, tier: "direct" },
  ]);
  expect(central.link.send).not.toHaveBeenCalled();
  expect(central.link.subscribe).not.toHaveBeenCalled();
  expect(connectPeer).not.toHaveBeenCalled();

  const header = frame(local, "direct", 1);
  localNode.receive(JSON.stringify(frame(remote, "direct", 1)));
  localNode.receive(bytes);
  localNode.receive(JSON.stringify(header));
  localNode.receive(new ArrayBuffer(2));
  localNode.receive(JSON.stringify(header));
  localNode.receive(bytes);

  const input = { type: "nav" as const, action: "home" as const };
  watch.takeOver();
  const state = humanState();
  localNode.receive(JSON.stringify(state));
  expect(watch.input("test", input)).toBe(true);
  watch.close();
  watch.close();
  expect(localNode.packets().slice(1)).toEqual([
    { type: "surface_lease_grant", ...local, holder: "human", ttlMs: 60_000 },
    { type: "surface_human_input", inputSeq: 1, ...local, leaseId: "test", input },
    { type: "surface_lease_revoke", ...local, leaseId: "test", reason: "preview-closed" },
    { type: "surface_unwatch", ...local },
  ]);
  expect(seen.mock.calls.flat()).toEqual([
    { type: "route", tier: "direct", local: true },
    { type: "frame", meta: header.meta, bytes },
    { type: "state", surface: state.surface },
  ]);
  expect(localNode.messages.size).toBe(0);
});

it("only confirms a native emergency stop with the response to its own list request", async () => {
  const bridge = installBridge();
  const central = center();
  const transport = createSurfaceTransport({ center: central.link });
  const pending = humanState();
  const idle = { ...pending.surface, controlMode: "idle", lease: undefined };
  const list = { type: "surface_list", surfaces: [idle] };
  const first = transport.watch(local, vi.fn());
  const second = transport.watch(local, vi.fn());
  const input = { type: "nav" as const, action: "home" as const };
  const grants = () =>
    bridge.packets().filter((packet) => (packet as SurfaceRequest).type === "surface_lease_grant");

  bridge.node.postMessage(JSON.stringify({ type: "surface_list", hostId: local.hostId }));
  first.takeOver();
  second.stop();
  await vi.waitFor(() => expect(bridge.packets().at(-1)).toMatchObject({ type: "surface_list" }));
  const query = bridge.packets().at(-1) as { requestId?: string };
  bridge.receive(JSON.stringify(list));
  bridge.receive(JSON.stringify({ ...list, requestId: "ordinary-list" }));
  second.takeOver();
  bridge.receive(JSON.stringify(pending));
  expect(second.input("test", input)).toBe(false);
  expect(grants()).toHaveLength(1);
  expect(query.requestId).toEqual(expect.any(String));

  bridge.receive(JSON.stringify({ type: "surface_state", surface: idle }));
  bridge.receive(JSON.stringify({ ...list, requestId: query.requestId }));
  second.takeOver();
  bridge.receive(
    JSON.stringify({
      ...pending,
      surface: {
        ...pending.surface,
        lease: { ...pending.surface.lease, leaseId: "fresh" },
      },
    }),
  );
  expect(second.input("fresh", input)).toBe(true);
  first.close();
  second.close();
});

it("deduplicates msgId and seq across a native disconnect and Center fallback", () => {
  const localNode = installBridge();
  const central = center();
  const seen = vi.fn<(event: SurfaceEvent) => void>();
  const watch = createSurfaceTransport({ center: central.link }).watch(local, seen);
  const nativeFrame = frame(local, "direct", 300);
  localNode.receive(
    JSON.stringify({
      ...nativeFrame,
      meta: { ...nativeFrame.meta, timestamp: Date.now() + 45_000 },
    }),
  );
  localNode.receive(bytes);
  const overlay = {
    type: "surface_overlay",
    hostId: local.hostId,
    msgId: "click-1",
    overlay: { surfaceId: local.surfaceId, seq: 300, timestamp: 3, action: "tap", label: "Tap" },
  };
  localNode.receive(JSON.stringify(overlay));
  localNode.receive(JSON.stringify({ ...overlay, msgId: "duplicate-seq" }));
  const oldState = { ...humanState(), msgId: "lease-1", seq: 300 };
  watch.takeOver();
  localNode.receive(JSON.stringify(oldState));
  localNode.drop();
  watch.takeOver();
  central.receive(oldState);
  expect(watch.input("test", { type: "nav", action: "home" })).toBe(false);
  central.receive({
    ...oldState,
    msgId: "lease-2",
    seq: 1,
    surface: {
      ...oldState.surface,
      lease: { ...oldState.surface.lease, leaseId: "fresh" },
    },
  });
  expect(watch.input("fresh", { type: "nav", action: "home" })).toBe(true);
  central.receive({ ...overlay, msgId: undefined });
  central.receive({ ...overlay, overlay: { ...overlay.overlay, seq: 301, timestamp: 4 } });
  central.receive({
    ...overlay,
    msgId: undefined,
    overlay: { ...overlay.overlay, seq: 299, timestamp: 2 },
  });
  central.receive({
    ...overlay,
    msgId: "click-2",
    overlay: { ...overlay.overlay, seq: 1, timestamp: 4 },
  });
  central.receive({ ...frame(local, "server", 1), data: "KBUK" });
  expect(central.packets().slice(0, 2)).toEqual([
    { type: "surface_watch", requestId: anyWatchId, ...local, tier: "server" },
    { type: "surface_snapshot", ...local },
  ]);
  expect(seen.mock.calls.flat().map((event) => event.type)).toEqual([
    "route",
    "frame",
    "overlay",
    "state",
    "disconnected",
    "route",
    "state",
    "overlay",
    "frame",
  ]);
  expect(
    seen.mock.calls
      .flat()
      .flatMap((event) => (event.type === "overlay" ? [event.overlay.seq] : [])),
  ).toEqual([300, 1]);
  watch.close();
});

it("does not reclaim an unsequenced native lease echoed during Center fallback", () => {
  const bridge = installBridge();
  const central = center();
  const watch = createSurfaceTransport({ center: central.link }).watch(local, vi.fn());
  const old = humanState();
  const input = { type: "nav" as const, action: "home" as const };
  watch.takeOver();
  bridge.receive(JSON.stringify(old));
  expect(watch.input("test", input)).toBe(true);
  bridge.drop();
  watch.takeOver();
  central.receive(old);
  expect(watch.input("test", input)).toBe(false);
  central.receive({
    ...old,
    surface: { ...old.surface, lease: { ...old.surface.lease, leaseId: "fresh" } },
  });
  expect(watch.input("fresh", input)).toBe(true);
  watch.close();
});

it.each([
  { replay: "unsequenced", envelope: {} },
  { replay: "with a high sequence", envelope: { msgId: "delayed", seq: 300 } },
])("rejects a retired native lease $replay after reopening on the same Center", ({ envelope }) => {
  const bridge = installBridge();
  const central = center();
  const old = humanState();
  const input = { type: "nav" as const, action: "home" as const };
  const first = createSurfaceTransport({ center: central.link }).watch(local, vi.fn());
  first.takeOver();
  bridge.receive(JSON.stringify(old));
  expect(first.input("test", input)).toBe(true);
  bridge.drop();
  first.close();

  const next = createSurfaceTransport({ center: central.link, localNode: null }).watch(
    local,
    vi.fn(),
  );
  next.takeOver();
  central.receive({ ...old, ...envelope });
  expect(next.input("test", input)).toBe(false);
  central.receive({
    ...old,
    seq: 1,
    surface: { ...old.surface, lease: { ...old.surface.lease, leaseId: "fresh" } },
  });
  expect(next.input("fresh", input)).toBe(true);
  next.close();
});

it("rejects an unclaimed grant discarded during a native emergency stop after Center fallback", async () => {
  const bridge = installBridge();
  const central = center();
  const watch = createSurfaceTransport({ center: central.link }).watch(local, vi.fn());
  const old = humanState();
  const input = { type: "nav" as const, action: "home" as const };
  watch.takeOver();
  watch.stop();
  bridge.receive(JSON.stringify(old));
  expect(watch.input("test", input)).toBe(false);
  await vi.waitFor(() => expect(bridge.packets().at(-1)).toMatchObject({ type: "surface_list" }));
  const { requestId } = bridge.packets().at(-1) as { requestId: string };
  bridge.receive(
    JSON.stringify({
      type: "surface_list",
      requestId,
      surfaces: [{ ...old.surface, controlMode: "idle", lease: undefined }],
    }),
  );
  bridge.drop();
  watch.takeOver();
  central.receive({ ...old, msgId: "delayed", seq: 300 });
  expect(watch.input("test", input)).toBe(false);
  central.receive({
    ...old,
    seq: 1,
    surface: { ...old.surface, lease: { ...old.surface.lease, leaseId: "fresh" } },
  });
  expect(watch.input("fresh", input)).toBe(true);
  watch.close();
});

it("unwatches a local bridge that throws during an input before starting the fallback", () => {
  const localNode = installBridge();
  const central = center();
  const watch = createSurfaceTransport({ center: central.link }).watch(local, vi.fn());
  watch.takeOver();
  localNode.receive(JSON.stringify(humanState()));
  localNode.node.postMessage.mockImplementation((payload) => {
    if (
      typeof payload === "string" &&
      (JSON.parse(payload) as { type?: string }).type === "surface_human_input"
    )
      throw new Error("Native bridge rejected the payload");
  });
  expect(watch.input("test", { type: "text", text: "discarded" })).toBe(false);
  expect(localNode.packets().at(-1)).toEqual({ type: "surface_unwatch", ...local });
  expect(central.packets()).toEqual([
    { type: "surface_watch", requestId: anyWatchId, ...local, tier: "server" },
    { type: "surface_snapshot", ...local },
  ]);
  watch.close();
});

it("receives through an injected MessagePort and releases listeners when viewing ends", () => {
  const port = Object.assign(new EventTarget(), { start: vi.fn(), postMessage: vi.fn() });
  window.__ARTEAM_LOCAL_NODE__ = { hostId: local.hostId, port: port as unknown as MessagePort };
  const central = center();
  const seen = vi.fn<(event: SurfaceEvent) => void>();
  const watch = createSurfaceTransport({ center: central.link }).watch(local, seen);
  const header = frame(local, "direct", 1);
  port.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(header) }));
  port.dispatchEvent(new MessageEvent("message", { data: bytes }));
  expect(seen).toHaveBeenLastCalledWith({ type: "frame", meta: header.meta, bytes });
  expect(port.start).toHaveBeenCalledOnce();
  watch.close();
  port.dispatchEvent(new Event("close"));
  expect(seen).toHaveBeenCalledTimes(2);
  expect(central.link.send).not.toHaveBeenCalled();
});

it("authenticates an optional loopback through its WebSocket protocol and falls back on close", () => {
  class Socket {
    static last: Socket;
    protocol = "arteam-surface";
    send = vi.fn();
    close = vi.fn();
    onopen?: () => void;
    onclose?: () => void;
    constructor(
      readonly url: string,
      readonly protocols: string[],
    ) {
      Socket.last = this;
    }
  }
  vi.stubGlobal("WebSocket", Socket);
  window.__ARTEAM_LOCAL_NODE__ = {
    hostId: local.hostId,
    baseUrl: "http://127.0.0.1:7777/surface",
    token: "test-local-token",
  };
  const central = center();
  const watch = createSurfaceTransport({ center: central.link }).watch(local, vi.fn());
  expect(Socket.last.url).toBe("ws://127.0.0.1:7777/surface");
  expect(Socket.last.protocols).toEqual(["arteam-surface", "bearer.test-local-token"]);
  Socket.last.onopen?.();
  expect(Socket.last.send).toHaveBeenCalledOnce();
  expect(JSON.parse(Socket.last.send.mock.calls[0][0] as string)).toEqual({
    type: "surface_watch",
    ...local,
    tier: "direct",
    requestId: anyWatchId,
  });
  expect(central.link.send).not.toHaveBeenCalled();
  Socket.last.onclose?.();
  expect(Socket.last.close).toHaveBeenCalledOnce();
  expect(central.packets()[0]).toEqual({
    type: "surface_watch",
    requestId: anyWatchId,
    ...local,
    tier: "server",
  });
  watch.close();
  window.__ARTEAM_LOCAL_NODE__.baseUrl = "https://example.com/socket";
  expect(detectLocalNode()).toBeUndefined();
});

it("uses a peer-pool TURN path on another host and downgrades to a snapshot if its channel is lost", async () => {
  const localNode = installBridge();
  const central = center();
  const pool = new PeerPool<string, { route: Route; available: boolean; close(): void }>();
  const dial = vi.fn(async (route: Route) => {
    await Promise.resolve();
    if (route === "direct") throw new LinkLost();
    return { route, available: true, close: vi.fn() };
  });
  let packet: ((packet: unknown) => void) | undefined;
  let drop: (() => void) | undefined;
  const detach = vi.fn();
  const connectPeer = connectPooledSurface(
    (hostId) => pool.acquire(hostId, dial),
    (_path, target, receive, disconnected) => {
      expect(target).toEqual(remote);
      packet = receive;
      drop = disconnected;
      return Promise.resolve(detach);
    },
  );
  const seen = vi.fn<(event: SurfaceEvent) => void>();
  const watch = createSurfaceTransport({ center: central.link, connectPeer }).watch(remote, seen);
  try {
    await vi.waitFor(() =>
      expect(central.packets()).toEqual([
        { type: "surface_watch", requestId: anyWatchId, ...remote, tier: "relay" },
      ]),
    );
    const header = frame(remote, "relay", 1);
    packet?.(header);
    packet?.(bytes);
    expect(seen).toHaveBeenLastCalledWith({ type: "frame", meta: header.meta, bytes });
    drop?.();
    expect(central.packets().slice(1)).toEqual([
      { type: "surface_unwatch", ...remote },
      { type: "surface_watch", requestId: anyWatchId, ...remote, tier: "server" },
      { type: "surface_snapshot", ...remote },
    ]);
    expect(seen.mock.calls.flat().slice(-2)).toEqual([
      { type: "disconnected" },
      { type: "route", tier: "server" },
    ]);
    expect(detach).toHaveBeenCalledOnce();
    expect(localNode.node.postMessage).not.toHaveBeenCalled();
  } finally {
    watch.close();
    pool.close();
  }
});

const desktop: SurfaceInfo = {
  id: "shared-monitor",
  hostId: "workstation",
  title: "Desktop",
  kind: "desktop",
  stream: "video",
  width: 1080,
  height: 1920,
  controlMode: "idle",
  available: true,
};
const monitor = { hostId: desktop.hostId, surfaceId: desktop.id };
const desktopMedia = {
  getTracks: () => [{ kind: "video", readyState: "live", muted: false }],
} as unknown as MediaStream;

it.each(["mismatch leaves", "compatible stays", "compatible leaves", "pending stays"] as const)(
  "isolates layout reports on a shared desktop when %s",
  async (caseName) => {
    vi.useFakeTimers();
    const central = center();
    const close = vi.fn();
    const closeRelay = vi.fn();
    const connectPeer = vi
      .fn<ConnectSurfacePeer>()
      .mockResolvedValueOnce({ route: "direct", close, media: desktopMedia })
      .mockResolvedValueOnce({ route: "relay", close: closeRelay });
    const transport = createSurfaceTransport({ center: central.link, connectPeer });
    const open = () => transport.watch(monitor, vi.fn(), { surface: desktop, onControl: vi.fn() });
    const first = open();
    const second = open();
    await vi.advanceTimersByTimeAsync(0);
    first.videoFrame!(desktopMedia, "compatible");
    expect(closeRelay).toHaveBeenCalledOnce();
    if (caseName !== "pending stays") second.videoFrame!(desktopMedia, "compatible");
    first.videoFrame!(desktopMedia, "mismatch");
    if (caseName === "mismatch leaves" || caseName === "pending stays") first.close();
    await vi.advanceTimersByTimeAsync(VIDEO_STALL_MS + 1);
    expect(close).not.toHaveBeenCalled();
    expect(central.packets().map((packet) => packet.type)).toEqual(["surface_watch"]);
    if (caseName === "compatible leaves") {
      second.close();
      await vi.advanceTimersByTimeAsync(VIDEO_STALL_MS - 1);
      expect(close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(close).toHaveBeenCalledOnce();
      expect(central.packets().at(-1)?.type).toBe("surface_snapshot");
    }
    first.close();
    second.close();
  },
);

it("redials a lost desktop without replacing its snapshot watch on failed attempts", async () => {
  vi.useFakeTimers();
  const central = center();
  const seen = vi.fn<(event: SurfaceEvent) => void>();
  const first = { route: "direct" as const, close: vi.fn(), media: desktopMedia };
  const firstRelay = { route: "relay" as const, close: vi.fn() };
  const turnMedia = { getTracks: () => desktopMedia.getTracks() } as unknown as MediaStream;
  const second = { route: "relay" as const, close: vi.fn(), media: turnMedia };
  const connectPeer = vi
    .fn<ConnectSurfacePeer>()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(firstRelay)
    .mockRejectedValueOnce(new LinkLost())
    .mockRejectedValueOnce(new LinkLost())
    .mockRejectedValueOnce(new LinkLost())
    .mockResolvedValueOnce(second);
  const watch = createSurfaceTransport({ center: central.link, connectPeer }).watch(monitor, seen, {
    surface: desktop,
    onControl: vi.fn(),
  });
  await vi.advanceTimersByTimeAsync(0);
  const [, , lost, signal, options] = connectPeer.mock.calls[0];
  expect(options).toMatchObject({ kind: "desktop", stream: "video", route: "direct" });
  expect(connectPeer.mock.calls[1][4]?.route).toBe("relay");
  expect(connectPeer.mock.calls[1][3].aborted).toBe(false);
  watch.videoFrame!(desktopMedia, "compatible");
  expect(firstRelay.close).toHaveBeenCalledOnce();
  expect(connectPeer.mock.calls[1][3].aborted).toBe(true);
  const requestId = central.watchId();
  lost();
  expect(signal.aborted).toBe(true);
  expect(first.close).toHaveBeenCalledOnce();
  expect(central.packets()).toEqual([
    { type: "surface_watch", requestId: anyWatchId, ...monitor, tier: "direct" },
    { type: "surface_unwatch", ...monitor },
    { type: "surface_watch", requestId: anyWatchId, ...monitor, tier: "server" },
    { type: "surface_snapshot", ...monitor },
  ]);
  central.receive({
    type: "surface_error",
    operation: "surface_watch",
    ...monitor,
    requestId,
    code: "media",
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(connectPeer).toHaveBeenCalledTimes(4);
  expect(central.packets()).toHaveLength(4);
  expect(watch.snapshot()).toBe(true);
  await vi.advanceTimersByTimeAsync(3000);
  expect(central.packets().at(-1)?.type).toBe("surface_snapshot");
  watch.videoFrame!(turnMedia, "compatible");
  expect(central.packets().at(-1)).toEqual({
    type: "surface_watch",
    requestId: anyWatchId,
    ...monitor,
    tier: "relay",
  });
  central.reply("surface_snapshot", { ...frame(monitor, "server", 1), data: "KBUK" });
  const events = seen.mock.calls.length;
  lost();
  expect(seen.mock.calls).toHaveLength(events);
  expect(seen).toHaveBeenCalledWith({ type: "route", tier: "relay" });
  expect(watch.snapshot()).toBe(false);
  connectPeer.mock.calls[5][2]();
  watch.close();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(connectPeer.mock.calls.map((call) => call[4]?.route)).toEqual([
    "direct",
    "relay",
    "direct",
    "relay",
    "direct",
    "relay",
  ]);
  expect(second.close).toHaveBeenCalledOnce();
});

it.each(["media", "denied"] as const)(
  "scopes %s from the snapshot route during a background redial",
  async (code) => {
    vi.useFakeTimers();
    const central = center();
    const first = { route: "direct" as const, media: desktopMedia, close: vi.fn() };
    const second = { route: "direct" as const, media: desktopMedia, close: vi.fn() };
    let connect!: (peer: typeof second) => void;
    const pending = new Promise<typeof second>((resolve) => {
      connect = resolve;
    });
    const connectPeer = vi
      .fn<ConnectSurfacePeer>()
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new LinkLost())
      .mockReturnValueOnce(pending)
      .mockRejectedValue(new LinkLost());
    const watch = createSurfaceTransport({ center: central.link, connectPeer }).watch(
      monitor,
      vi.fn(),
      { surface: desktop, onControl: vi.fn() },
    );
    await vi.advanceTimersByTimeAsync(0);
    watch.videoFrame!(desktopMedia, "compatible");
    connectPeer.mock.calls[0][2]();
    await vi.advanceTimersByTimeAsync(1000);
    const signal = connectPeer.mock.calls[2][3];
    expect(signal.aborted).toBe(false);
    central.receive({
      type: "surface_error",
      operation: "surface_watch",
      ...monitor,
      requestId: central.watchId(),
      code,
    });
    expect(signal.aborted).toBe(code === "denied");
    connect(second);
    await vi.advanceTimersByTimeAsync(0);
    watch.videoFrame!(desktopMedia, "compatible");
    expect(second.close).toHaveBeenCalledTimes(code === "denied" ? 1 : 0);
    expect(central.packets().at(-1)?.type).toBe(
      code === "denied" ? "surface_unwatch" : "surface_watch",
    );
    watch.close();
  },
);

it.each(["offline", "unavailable", "denied", "never started", "exhausted"])(
  "stops desktop retries when %s",
  async (reason) => {
    vi.useFakeTimers();
    const central = center();
    const connectPeer = vi
      .fn<ConnectSurfacePeer>()
      .mockResolvedValueOnce({
        route: "direct",
        close: vi.fn(),
        media: reason === "never started" ? undefined : desktopMedia,
      })
      .mockRejectedValue(new LinkLost());
    const transport = createSurfaceTransport({ center: central.link, connectPeer });
    const watch = transport.watch(monitor, vi.fn(), { surface: desktop, onControl: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);
    if (reason !== "never started") watch.videoFrame!(desktopMedia, "compatible");
    if (reason === "denied")
      central.receive({
        type: "surface_error",
        operation: "surface_watch",
        requestId: central.watchId(),
        code: "denied",
        ...monitor,
      });
    else connectPeer.mock.calls[0][2]();
    if (reason === "offline") central.connect(false);
    if (reason === "unavailable")
      central.receive({ type: "surface_state", surface: { ...desktop, available: false } });
    await vi.advanceTimersByTimeAsync(60_000);
    const race = ["direct", "relay"];
    expect(connectPeer.mock.calls.map((call) => call[4]?.route)).toEqual(
      reason === "exhausted" ? [...race, ...race, ...race, ...race] : race,
    );
    expect(central.packets().filter(({ type }) => type === "surface_snapshot")).toHaveLength(
      reason === "denied" ? 0 : 1,
    );
    watch.close();
  },
);

it("cancels peer negotiation when folded and ignores a late peer connection", async () => {
  const central = center();
  const close = vi.fn();
  let finish: (() => void) | undefined;
  let active: AbortSignal | undefined;
  const watch = createSurfaceTransport({
    center: central.link,
    connectPeer: (_target, _receive, _lost, signal) =>
      new Promise((resolve) => {
        active = signal;
        finish = () => resolve({ route: "direct", close });
      }),
  }).watch(remote, vi.fn());
  await Promise.resolve();
  watch.close();
  expect(active?.aborted).toBe(true);
  finish?.();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(central.link.send).not.toHaveBeenCalled();
});

it("shares one watch among views of the same surface and stops it after the final view closes", () => {
  const central = center();
  const transport = createSurfaceTransport({ center: central.link });
  const first = transport.watch(remote, vi.fn());
  const seen = vi.fn<(event: SurfaceEvent) => void>();
  const header = frame(remote, "server", 1);
  central.receive({ ...header, data: "KBUK" });
  const second = transport.watch(remote, seen);
  expect(seen).toHaveBeenLastCalledWith({ type: "frame", meta: header.meta, bytes });
  expect(central.link.subscribe).toHaveBeenCalledOnce();
  first.close();
  expect(first.snapshot()).toBe(false);
  expect(central.packets().map(({ type }) => type)).toEqual(["surface_watch", "surface_snapshot"]);
  second.close();
  expect(central.packets().at(-1)).toEqual({ type: "surface_unwatch", ...remote });
});

it("resubscribes after an execution node reconnect without reusing its frame watermark", () => {
  const central = center();
  const seen = vi.fn<(event: SurfaceEvent) => void>();
  const transport = createSurfaceTransport({ center: central.link });
  const watch = transport.watch(remote, seen);
  const surface = {
    id: remote.surfaceId,
    hostId: remote.hostId,
    title: "Browser",
    kind: "browser",
    width: 1080,
    height: 1920,
    controlMode: "idle",
  };
  central.receive({ ...frame(remote, "server", 42), data: "KBUK" });
  central.receive({ type: "surface_state", surface: { ...surface, available: false } });
  central.receive({ type: "surface_state", surface: { ...surface, available: true } });
  const restarted = frame(remote, "server", 1);
  central.receive({ ...restarted, data: "KBUK" });
  expect(central.packets().map(({ type }) => type)).toEqual([
    "surface_watch",
    "surface_snapshot",
    "surface_watch",
    "surface_snapshot",
  ]);
  expect(seen).toHaveBeenLastCalledWith({ type: "frame", meta: restarted.meta, bytes });
  watch.close();
});

it("shows Direct for its own peer path when the node encodes for a concurrent TURN viewer", async () => {
  const central = center();
  const seen = vi.fn<(event: SurfaceEvent) => void>();
  let packet: ((value: unknown) => void) | undefined;
  const watch = createSurfaceTransport({
    center: central.link,
    connectPeer: (_target, receive) => {
      packet = receive;
      return Promise.resolve({ route: "direct", close: vi.fn() });
    },
  }).watch(remote, seen);
  await vi.waitFor(() => expect(seen).toHaveBeenLastCalledWith({ type: "route", tier: "direct" }));
  const header = frame(remote, "relay", 1);
  packet?.(header);
  packet?.(bytes);
  expect(seen).toHaveBeenLastCalledWith({ type: "frame", meta: header.meta, bytes });
  expect(central.packets()).toEqual([
    { type: "surface_watch", requestId: anyWatchId, ...remote, tier: "direct" },
  ]);
  watch.close();
});

it("disconnects the Center control link when its unwatch cannot be delivered", () => {
  const central = center();
  const watch = createSurfaceTransport({ center: central.link }).watch(remote, vi.fn());
  central.link.send.mockReturnValueOnce(false);
  watch.close();
  expect(central.packets().at(-1)).toEqual({ type: "surface_unwatch", ...remote });
  expect(central.link.disconnect).toHaveBeenCalledOnce();
});

it("rejects a surface state whose explicit sequence is negative or fractional", () => {
  const central = center();
  const seen = vi.fn<(event: SurfaceEvent) => void>();
  const watch = createSurfaceTransport({ center: central.link }).watch(remote, seen);
  const surface = {
    id: remote.surfaceId,
    hostId: remote.hostId,
    title: "Browser",
    kind: "browser",
    width: 640,
    height: 480,
    controlMode: "idle",
    available: true,
  };
  central.receive({ type: "surface_state", surface, seq: 5 });
  central.receive({
    type: "surface_state",
    surface: { ...surface, controlMode: "human" },
    seq: -1,
  });
  central.receive({
    type: "surface_state",
    surface: { ...surface, controlMode: "human" },
    seq: 5.5,
  });
  expect(seen.mock.calls.flat().filter((event) => event.type === "state")).toEqual([
    { type: "state", surface },
  ]);
  watch.close();
});

it("rejects implausible timestamps and resets the frame and control watermarks after Center reconnects", () => {
  const central = center();
  const seen = vi.fn<(event: SurfaceEvent) => void>();
  const watch = createSurfaceTransport({ center: central.link }).watch(remote, seen);
  const header = frame(remote, "server", 9, "previous-connection");
  const initial = { ...header.meta, timestamp: 500 };
  const surface = { ...humanState().surface, id: remote.surfaceId, hostId: remote.hostId };
  const state = { type: "surface_state", surface, seq: 9, timestamp: 500, msgId: "state" };
  central.receive(state);
  central.receive({ ...header, meta: initial, data: "KBUK" });
  central.receive({
    ...header,
    msgId: "poison",
    meta: { ...initial, seq: 10, timestamp: 1e30 },
    data: "KBUK",
  });
  central.connect(false);
  central.connect(true);
  const fresh = { ...initial, seq: 1, timestamp: 100 };
  central.receive({ ...header, meta: fresh, data: "KBUK" });
  central.receive({ ...state, msgId: "old-lease-echo", seq: 300, timestamp: 100 });
  const freshSurface = { ...surface, lease: { ...surface.lease, leaseId: "fresh" } };
  central.receive({ ...state, surface: freshSurface, seq: 1, timestamp: 100 });
  expect(seen.mock.calls.flat().filter((event) => event.type === "frame")).toEqual([
    { type: "frame", meta: initial, bytes },
    { type: "frame", meta: fresh, bytes },
  ]);
  expect(seen.mock.calls.flat().filter((event) => event.type === "state")).toEqual([
    { type: "state", surface },
    { type: "state", surface: freshSurface },
  ]);
  watch.close();
});

it.each([false, true])(
  "retains Center watermarks across a closed viewport until the socket reconnects (%s)",
  (reconnect) => {
    const central = center();
    const transport = createSurfaceTransport({ center: central.link });
    const old = { ...humanState(), seq: 10 };
    const input = { type: "nav" as const, action: "home" as const };
    const first = transport.watch(local, vi.fn());
    first.takeOver();
    central.receive(old);
    expect(first.input("test", input)).toBe(true);
    central.receive({
      ...old,
      seq: 11,
      surface: { ...old.surface, controlMode: "idle", lease: undefined },
    });
    first.close();
    const sent = central.packets().length;
    if (reconnect) {
      central.connect(false);
      central.connect(true);
    }
    expect(central.packets()).toHaveLength(sent);

    const next = transport.watch(local, vi.fn());
    next.takeOver();
    if (!reconnect) {
      central.receive(old);
      expect(next.input("test", input)).toBe(false);
    }
    central.receive({
      ...old,
      seq: reconnect ? 1 : 12,
      surface: { ...old.surface, lease: { ...old.surface.lease, leaseId: "fresh" } },
    });
    expect(next.input("fresh", input)).toBe(true);
    next.close();
  },
);

it.each(["active", "standby", "later"])(
  "restores a browser that was unavailable before reconnect (%s)",
  (recoveredOffline) => {
    const central = center();
    const seen = vi.fn<(event: SurfaceEvent) => void>();
    const watch = createSurfaceTransport({ center: central.link }).watch(remote, seen);
    const surface = {
      id: remote.surfaceId,
      hostId: remote.hostId,
      title: "Browser",
      kind: "browser",
      width: 1080,
      height: 1920,
      controlMode: "idle",
      available: true,
    };
    central.receive({ type: "surface_state", surface: { ...surface, available: false } });
    central.connect(false);
    central.connect(true);
    expect(central.packets().at(-1)).toEqual({
      type: "surface_list",
      hostId: remote.hostId,
      includeStandby: true,
    });
    expect(central.packets().filter((packet) => packet.type === "surface_watch")).toHaveLength(1);
    central.reply("surface_list", {
      type: "surface_list",
      surfaces:
        recoveredOffline === "later"
          ? []
          : [
              recoveredOffline === "standby"
                ? { ...surface, available: false, standby: true }
                : surface,
            ],
    });
    if (recoveredOffline === "later") {
      expect(central.packets().filter((packet) => packet.type === "surface_watch")).toHaveLength(1);
      central.receive({ type: "surface_state", surface });
    }
    expect(central.packets().slice(-2)).toEqual([
      { type: "surface_watch", requestId: anyWatchId, ...remote, tier: "server" },
      { type: "surface_snapshot", ...remote },
    ]);
    const header = frame(remote, "server", 1);
    central.receive({ ...header, data: "KBUK" });
    expect(seen).toHaveBeenLastCalledWith({ type: "frame", meta: header.meta, bytes });
    watch.close();
  },
);

it.each([
  ["handoff", "workspace"],
  ["release", undefined],
] as const)(
  "releases the owner when it closes synchronously during its %s notification",
  (pending, workspaceId) => {
    const central = center();
    const transport = createSurfaceTransport({ center: central.link, localNode: null });
    const granted = humanState();
    const initial: SurfaceInfo = {
      ...granted.surface,
      kind: "android",
      controlMode: "idle",
      lease: undefined,
    };
    const owner: SurfaceWatch = transport.watch(local, vi.fn(), {
      surface: initial,
      workspaceId,
      onControl(control) {
        if (control.pending === pending) owner.close();
      },
    });
    const observer = transport.watch(local, vi.fn());
    owner.takeOver();
    central.receive({
      ...granted,
      surface: { ...granted.surface, lease: { ...granted.surface.lease, workspaceId } },
    });
    owner.handBack();
    expect(central.packets().at(-1)).toEqual({
      type: "surface_lease_revoke",
      ...local,
      leaseId: "test",
      reason: "preview-closed",
    });
    expect(central.packets().filter((packet) => packet.type === "surface_unwatch")).toEqual([]);
    observer.close();
  },
);

it.each(["media", "denied"] as const)(
  "handles a direct candidate failure while the TURN candidate is starting (%s)",
  async (code) => {
    vi.useFakeTimers();
    const central = center();
    const page = crypto.randomUUID();
    const ref = () => ({ page, link: crypto.randomUUID(), channel: crypto.randomUUID() });
    const direct = { route: "direct" as const, close: vi.fn(), ref: ref() };
    const relay = { route: "relay" as const, media: desktopMedia, close: vi.fn(), ref: ref() };
    const connectPeer = vi
      .fn<ConnectSurfacePeer>()
      .mockResolvedValueOnce(direct)
      .mockResolvedValueOnce(relay);
    const watch = createSurfaceTransport({ center: central.link, connectPeer }).watch(
      monitor,
      vi.fn(),
      { surface: desktop, onControl: vi.fn() },
    );
    await vi.advanceTimersByTimeAsync(0);
    const candidates = central.packets().filter((packet) => packet.type === "surface_watch");
    expect(candidates).toEqual([
      {
        ...monitor,
        type: "surface_watch",
        requestId: anyWatchId,
        peer: direct.ref,
        tier: "direct",
        candidate: true,
      },
      {
        ...monitor,
        type: "surface_watch",
        requestId: anyWatchId,
        peer: relay.ref,
        tier: "relay",
        candidate: true,
      },
    ]);
    central.receive({
      type: "surface_error",
      operation: "surface_watch",
      requestId: candidates[0].requestId,
      ...monitor,
      code,
      message: "Same display text",
    });
    expect(direct.close).toHaveBeenCalledOnce();
    expect(connectPeer.mock.calls[0][3].aborted).toBe(true);
    if (code === "denied") {
      expect(relay.close).toHaveBeenCalledOnce();
      expect(connectPeer.mock.calls[1][3].aborted).toBe(true);
      expect(central.packets().at(-1)).toEqual({ type: "surface_unwatch", ...monitor });
    } else {
      expect(relay.close).not.toHaveBeenCalled();
      watch.videoFrame!(desktopMedia, "compatible");
      expect(central.packets().at(-1)).toEqual({
        ...monitor,
        type: "surface_watch",
        requestId: anyWatchId,
        peer: relay.ref,
        tier: "relay",
      });
      central.receive({
        ...monitor,
        type: "surface_error",
        operation: "surface_watch",
        requestId: candidates[1].requestId,
        code,
      });
      expect(relay.close).not.toHaveBeenCalled();
    }
    expect(central.packets().some((p) => p.type === "surface_snapshot")).toBe(false);
    watch.close();
  },
);

it("gives direct a short grace window before promoting an earlier relay video frame", async () => {
  vi.useFakeTimers();
  const central = center();
  const directMedia = { getTracks: () => desktopMedia.getTracks() } as unknown as MediaStream;
  const relayMedia = { getTracks: () => desktopMedia.getTracks() } as unknown as MediaStream;
  const direct = { route: "direct" as const, close: vi.fn(), media: directMedia };
  const relay = { route: "relay" as const, close: vi.fn(), media: relayMedia };
  const connectPeer = vi
    .fn<ConnectSurfacePeer>()
    .mockResolvedValueOnce(direct)
    .mockResolvedValueOnce(relay);
  const watch = createSurfaceTransport({ center: central.link, connectPeer }).watch(
    monitor,
    vi.fn(),
    { surface: desktop, onControl: vi.fn() },
  );
  await vi.advanceTimersByTimeAsync(0);
  watch.videoFrame!(relayMedia, "compatible");
  expect(central.packets()).toEqual([]);
  expect(direct.close).not.toHaveBeenCalled();
  watch.videoFrame!(directMedia, "compatible");
  expect(relay.close).toHaveBeenCalledOnce();
  expect(central.packets()).toEqual([
    { type: "surface_watch", requestId: anyWatchId, ...monitor, tier: "direct" },
  ]);
  watch.close();
});

it("promotes a deferred relay video frame once the direct grace window expires", async () => {
  vi.useFakeTimers();
  const central = center();
  const relayMedia = { getTracks: () => desktopMedia.getTracks() } as unknown as MediaStream;
  const direct = { route: "direct" as const, close: vi.fn() };
  const relay = { route: "relay" as const, close: vi.fn(), media: relayMedia };
  const connectPeer = vi
    .fn<ConnectSurfacePeer>()
    .mockResolvedValueOnce(direct)
    .mockResolvedValueOnce(relay);
  const watch = createSurfaceTransport({ center: central.link, connectPeer }).watch(
    monitor,
    vi.fn(),
    { surface: desktop, onControl: vi.fn() },
  );
  await vi.advanceTimersByTimeAsync(0);
  watch.videoFrame!(relayMedia, "compatible");
  await vi.advanceTimersByTimeAsync(699);
  expect(central.packets()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(direct.close).toHaveBeenCalledOnce();
  expect(central.packets()).toEqual([
    { type: "surface_watch", requestId: anyWatchId, ...monitor, tier: "relay" },
  ]);
  watch.close();
});
