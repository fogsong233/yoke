import { afterEach, expect, it, vi } from "vitest";
import { LinkLost } from "yoke-wire/transport/route";
import { SurfaceSessions } from "../../../server/core/surface/sessions";
import { createSurfaceCenter } from "../src/surface/center";
import {
  createSurfaceTransport,
  type ConnectSurfacePeer,
  type SurfacePeer,
} from "../src/surface/transport";
import type { SurfaceEvent, SurfaceInfo, SurfaceRequest } from "../src/surface/types";

const target = { hostId: "office", surfaceId: "screen" };
const surface: SurfaceInfo = {
  id: target.surfaceId,
  hostId: target.hostId,
  kind: "desktop",
  title: "Desktop",
  stream: "video",
  width: 1280,
  height: 720,
  controlMode: "idle",
  available: true,
};

function path(route: SurfacePeer["route"]) {
  return {
    route,
    close: vi.fn(),
    ref: { page: crypto.randomUUID(), link: crypto.randomUUID(), channel: crypto.randomUUID() },
    media: {
      getTracks: () => [{ kind: "video", readyState: "live", muted: false }],
    } as unknown as MediaStream,
  };
}

function fixture() {
  vi.useFakeTimers();
  const center = createSurfaceCenter();
  const sessions = new SurfaceSessions<string>();
  const device = sessions.router.connectDevice({
    hostId: target.hostId,
    notify: vi.fn(),
    snapshot: vi.fn(),
    close: vi.fn(),
  });
  device.register(surface, 0);
  const sent: SurfaceRequest[] = [];
  const socket = {
    readyState: WebSocket.OPEN,
    send(payload: string) {
      const message = JSON.parse(payload) as SurfaceRequest;
      sent.push(message);
      sessions.route("panel", message);
    },
    close: vi.fn(),
  };
  const errors: Record<string, unknown>[] = [];
  const canWatch = vi.fn(() => true);
  const first = path("direct");
  const second = path("direct");
  const relay = path("relay");
  sessions.connect(
    "panel",
    {
      canWatch,
      canControl: () => false,
      bindPeer(_target, { link, channel }) {
        if (link === first.ref.link) throw new LinkLost();
        return {
          binding: { link, channel, owner: { kind: "browser", id: "a".repeat(64) } },
          close: vi.fn(),
        };
      },
    },
    (raw) => {
      const message = raw as Record<string, unknown>;
      if (message.type === "surface_error") errors.push(message);
      else center.receive(socket, message);
    },
    vi.fn(),
  );
  center.up(socket);
  let establish!: () => void;
  const negotiation = new Promise<SurfacePeer>((resolve) => {
    establish = () => resolve(relay);
  });
  const connectPeer = vi
    .fn<ConnectSurfacePeer>((_target, _receive, _drop, _signal, options) =>
      options?.route === "relay" ? negotiation : Promise.resolve(second),
    )
    .mockResolvedValueOnce(first);
  const transport = createSurfaceTransport({ center, connectPeer, localNode: null });
  const receive = vi.fn<(event: SurfaceEvent) => void>();
  return {
    open: () => transport.watch(target, receive, { surface, onControl: vi.fn() }),
    deliver: () => center.receive(socket, errors.shift()!),
    drop: () => connectPeer.mock.calls[0][2](),
    watches: () => sent.filter((message) => message.type === "surface_watch"),
    close: () => sessions.close(),
    device,
    receive,
    establish,
    connectPeer,
    errors,
    canWatch,
    sent,
    relay,
    second,
  };
}

afterEach(() => vi.useRealTimers());

it("shares the initial and subsequent full snapshots across two views of the same desktop", () => {
  vi.useFakeTimers();
  const replies: Array<(packet: unknown) => void> = [];
  const transport = createSurfaceTransport({
    localNode: null,
    center: {
      connected: () => true,
      disconnect: vi.fn(),
      send: () => true,
      request: (request, reply) => {
        if (request.type === "surface_snapshot") replies.push(reply);
        return true;
      },
      subscribe: () => () => {},
    },
  });
  const first = transport.watch(target, vi.fn(), { surface, onControl: vi.fn() });
  const second = transport.watch(target, vi.fn(), { surface, onControl: vi.fn() });
  expect(replies).toHaveLength(1);
  const settled = vi.fn();
  for (let seq = 1; seq <= 4; seq++) {
    expect(first.snapshot(undefined, settled)).toBe(true);
    expect(second.snapshot(undefined, settled)).toBe(true);
    expect(replies).toHaveLength(1);
    replies.shift()!({
      type: "surface_frame",
      hostId: target.hostId,
      meta: {
        surfaceId: target.surfaceId,
        width: 1280,
        height: 720,
        seq,
        timestamp: Date.now(),
        mime: "image/jpeg",
        tier: "server",
        bytes: 1,
      },
      data: "AA==",
    });
  }
  expect(settled).toHaveBeenCalledTimes(4);
  first.close();
  second.close();
});

it.each(["first", "during TURN", "after TURN"])(
  "keeps the relay when the direct watch error arrives %s",
  async (order) => {
    const f = fixture();
    const watch = f.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.errors[0]).toMatchObject({ operation: "surface_watch", code: "media" });
    const directId = f.errors[0].requestId;
    if (order === "first") f.deliver();
    f.drop();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.connectPeer.mock.calls[1][4]?.route).toBe("relay");
    if (order === "during TURN") f.deliver();
    expect(f.connectPeer.mock.calls[1][3].aborted).toBe(false);
    f.establish();
    await vi.advanceTimersByTimeAsync(0);
    if (order === "after TURN") f.deliver();
    watch.videoFrame!(f.relay.media, "compatible");
    await vi.advanceTimersByTimeAsync(130_000);
    expect(f.watches().map((watch) => [watch.tier, watch.candidate])).toEqual([
      ["direct", true],
      ["relay", true],
      ["relay", undefined],
    ]);
    expect(f.sent.some((message) => message.type === "surface_snapshot")).toBe(false);
    expect(f.relay.close).not.toHaveBeenCalled();
    expect(directId).toBeTypeOf("string");
    expect(f.watches()[0].requestId).toBe(directId);
    expect(f.watches()[1].requestId).not.toBe(directId);
    watch.close();
    f.close();
  },
);

it("discards a previous watch failure after reopening the same screen", async () => {
  const f = fixture();
  const previous = f.open();
  await vi.advanceTimersByTimeAsync(0);
  previous.close();
  const current = f.open();
  await vi.advanceTimersByTimeAsync(0);
  f.deliver();
  current.videoFrame!(f.second.media, "compatible");
  await vi.advanceTimersByTimeAsync(130_000);
  expect(f.connectPeer).toHaveBeenCalledTimes(4);
  expect(f.second.close).not.toHaveBeenCalled();
  expect(f.watches()[0].requestId).not.toBe(f.watches()[1].requestId);
  current.close();
  f.close();
});

it("stops on a current access denial even if the previous media error is delayed", async () => {
  const f = fixture();
  const watch = f.open();
  await vi.advanceTimersByTimeAsync(0);
  f.drop();
  f.canWatch.mockReturnValue(false);
  f.establish();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.errors.map((message) => message.code)).toEqual(["media", "denied"]);
  f.deliver();
  expect(f.relay.close).not.toHaveBeenCalled();
  f.deliver();
  expect(f.relay.close).toHaveBeenCalledOnce();
  expect(f.receive).toHaveBeenLastCalledWith({
    type: "error",
    operation: "surface_watch",
    code: "denied",
  });
  await vi.advanceTimersByTimeAsync(130_000);
  expect(f.connectPeer).toHaveBeenCalledTimes(2);
  expect(f.sent.some((message) => message.type === "surface_snapshot")).toBe(false);
  watch.close();
  f.close();
});

it("stops immediately if the device revokes the screen during TURN negotiation", async () => {
  const f = fixture();
  const watch = f.open();
  await vi.advanceTimersByTimeAsync(0);
  f.drop();
  await vi.advanceTimersByTimeAsync(0);
  f.device.register({ ...surface, available: false }, 0);
  expect(f.connectPeer.mock.calls[1][3].aborted).toBe(true);
  f.deliver();
  f.establish();
  await vi.advanceTimersByTimeAsync(130_000);
  expect(f.relay.close).toHaveBeenCalledOnce();
  expect(f.watches()).toHaveLength(1);
  watch.close();
  f.close();
});
