import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MultiplexPeer } from "agent-team-wire/transport/multiplex";
import { receivePeerPacket } from "agent-team-wire/transport/peer-packet";
import { LiveSurface } from "../../src/surface/live";
import { DesktopDriver, type PixelFrame } from "../../src/desktop/driver";
import type { NativeDesktop, NativeRequest } from "../../src/desktop/native";
import { nodeRtc } from "../../src/transport/rtc";

// For the optional Windows smoke test, exercise the real process, binary pipe,
// GDI+ scaler and libyuv without capturing any private desktop pixels.
vi.mock("../../src/desktop/windows", async (original) => {
  const { windowsHelper } = await original<typeof import("../../src/desktop/windows")>();
  const source = windowsHelper.replace(/g\.CopyFromScreen\([^\n]+;/, "g.Clear(Color.Red);");
  if (source === windowsHelper || source.includes("CopyFromScreen"))
    throw Error("Unexpected screen capture path");
  return { windowsHelper: source };
});

const lifetime = new Set<() => void>();
afterEach(() => {
  for (const close of lifetime) close();
  lifetime.clear();
  vi.restoreAllMocks();
});

const target = { hostId: "host-desktop", surfaceId: "desktop:primary" };
const owner = "browser:" + "d".repeat(64);
const jpeg = Buffer.from([0xff, 0xd8, 42, 1, 0xff, 0xd9]);

function surfaceFixture(native = false) {
  const events: object[] = [];
  const operations: NativeRequest[] = [];
  const controller = new AbortController();
  const stop = vi.fn();
  let emergency!: () => void;
  const closed = vi.fn();
  if (!native) {
    const open = DesktopDriver.open.bind(DesktopDriver);
    vi.spyOn(DesktopDriver, "open").mockImplementation((options) =>
      open(options, (disconnect): NativeDesktop => {
        emergency = () => disconnect(true);
        return {
          exchange(command) {
            operations.push(command);
            if (command.op === "size")
              return Promise.resolve({
                header: { width: 640, height: 480 },
                data: Buffer.alloc(0),
              });
            if (command.op === "rgba") {
              const { width, height } = command;
              return Promise.resolve({
                header: { width, height },
                data: Buffer.alloc(width * height * 4, Buffer.from([255, 0, 0, 255])),
              });
            }
            if (command.op === "capture")
              return Promise.resolve({ header: { width: 320, height: 240 }, data: jpeg });
            return Promise.resolve({ header: {}, data: Buffer.alloc(0) });
          },
          close() {
            closed();
            disconnect(false);
            return Promise.resolve();
          },
        };
      }),
    );
  }
  const surface: LiveSurface = new LiveSurface(
    process.cwd(),
    target.hostId,
    { enabled: false, mode: "isolated", desktop: true },
    controller.signal,
    (event) => events.push(event),
    () => {},
    {
      id: target.surfaceId,
      title: "Desktop",
      onEmergencyStop: () => {
        stop();
        surface.disable();
      },
    },
  );
  lifetime.add(() => {
    surface.close();
    controller.abort();
  });
  return { surface, events, operations, stop, closed, emergency: () => emergency() };
}

async function viewer(surface: LiveSurface, video: boolean) {
  const link = randomUUID(),
    channel = randomUUID();
  const frames: { width: number; height: number; u: number; v: number }[] = [];
  const packets: (string | ArrayBuffer)[] = [];
  const offer = await surface.signal(owner, {
    op: "offer",
    link,
    route: "direct",
    servers: [],
    ...(video && { media: "video", surfaceId: target.surfaceId }),
  });
  if (offer.op !== "description") throw Error("Expected SDP offer");
  const rtc = await nodeRtc();
  const { nonstandard } = (await import("@roamhq/wrtc")).default as unknown as {
    nonstandard: {
      RTCVideoSink: new (track: MediaStreamTrack) => {
        onframe: (event: { frame: PixelFrame }) => void;
        stop(): void;
      };
    };
  };
  const peer = new MultiplexPeer(
    (config) => {
      const connection = rtc(config);
      const pc = connection as unknown as RTCPeerConnection;
      pc.ontrack = ({ track }) => {
        const sink = new nonstandard.RTCVideoSink(track);
        lifetime.add(() => sink.stop());
        sink.onframe = ({ frame: { width, height, data } }) => {
          const pixels = width * height;
          frames.push({
            width,
            height,
            u: data[pixels + pixels / 8],
            v: data[pixels + (pixels * 3) / 8],
          });
        };
      };
      return connection;
    },
    "direct",
    [],
    () => {},
  );
  lifetime.add(() => peer.close());
  const answer = await peer.describe(offer.sdp);
  const accepted = await surface.signal(owner, { op: "accept", link, sdp: answer });
  expect(accepted.op).toBe("ok");
  await peer.ready();
  const remote = peer.open(
    channel,
    () => {},
    receivePeerPacket((packet) => packets.push(packet)),
  );
  await remote.ready();
  return { frames, packets, binding: { owner, link, channel } };
}

describe("desktop video authorization and transport", () => {
  it("publishes source geometry on the first agent observation with no viewer and rejects stale input", async () => {
    const f = surfaceFixture();
    const leaseId = "first",
      grantedAt = Date.now();
    const lease = { leaseId, grantedAt, expiresAt: grantedAt + 30_000, holder: "ai" };
    await f.surface.handle({
      ...target,
      type: "surface_lease_grant",
      holder: "ai",
      ttlMs: 30_000,
      lease,
    });
    const command = { ...target, type: "surface_agent", leaseId };
    const observation = await f.surface.handle({ ...command, operation: { type: "observe" } });
    expect(observation).toMatchObject({
      sourceSize: { width: 640, height: 480 },
      width: 320,
      height: 240,
    });
    expect(f.events.at(-1)).toMatchObject({
      type: "surface_register",
      geometryEpoch: 1,
      surface: { kind: "desktop", stream: "video", width: 640, height: 480 },
    });
    const action = { type: "input", input: { type: "click", x: 20, y: 30 } };
    await expect(
      f.surface.handle({ ...command, geometryEpoch: 0, operation: action }),
    ).rejects.toThrow("geometry");
    expect(f.operations.map((item) => item.op)).toEqual(["size", "capture"]);
    f.emergency();
    expect(f.stop).toHaveBeenCalledOnce();
    expect(f.events.at(-1)).toMatchObject({
      type: "surface_register",
      surface: { available: false },
    });
    await expect(
      f.surface.handle({ ...command, geometryEpoch: 1, operation: action }),
    ).rejects.toThrow();
    expect(f.operations.map((item) => item.op)).toEqual(["size", "capture"]);
  });

  it("negotiates real WebRTC video, feeds only the bound peer, keeps JPEG peers and stops on unwatch", async () => {
    const f = surfaceFixture();
    const watched = await viewer(f.surface, true);
    const idle = await viewer(f.surface, true);
    const legacy = await viewer(f.surface, false);
    expect(f.operations).toEqual([]);
    await f.surface.handle({
      ...target,
      type: "surface_watch",
      tier: "direct",
      peers: [watched.binding, legacy.binding],
    });
    await vi.waitFor(
      () => {
        expect(watched.frames.length).toBeGreaterThan(1);
        expect(
          legacy.packets.some(
            (packet) => typeof packet !== "string" && Buffer.from(packet).equals(jpeg),
          ),
        ).toBe(true);
      },
      { timeout: 6000 },
    );
    expect(watched.frames.at(-1)?.v).toBeGreaterThan(200);
    expect(watched.frames.at(-1)?.u).toBeLessThan(110);
    expect(idle.frames).toEqual([]);
    await f.surface.handle({
      ...target,
      type: "surface_watch",
      tier: "direct",
      peers: [legacy.binding],
    });
    await delay(250);
    const count = f.operations.filter((item) => item.op === "rgba").length;
    const before = f.operations.filter((item) => item.op === "capture").length;
    await delay(450);
    expect(f.operations.filter((item) => item.op === "rgba")).toHaveLength(count);
    expect(f.operations.filter((item) => item.op === "capture").length).toBeGreaterThan(before);
    expect(idle.frames).toEqual([]);
    await f.surface.handle({ ...target, type: "surface_unwatch" });
    await vi.waitFor(() => expect(f.closed).toHaveBeenCalled());
  }, 25000);

  it.runIf(process.platform === "win32" && process.env.YOKE_TEST_DESKTOP_WINDOWS === "1")(
    "streams a generated GDI image through the Windows helper into a real remote RTCVideoSink",
    async () => {
      const f = surfaceFixture(true);
      const live = await viewer(f.surface, true);
      await f.surface.handle({
        ...target,
        type: "surface_watch",
        tier: "direct",
        peers: [live.binding],
      });
      await vi.waitFor(() => expect(live.frames.length).toBeGreaterThan(2), { timeout: 10000 });
      const frame = live.frames.at(-1)!;
      expect(frame.v).toBeGreaterThan(200);
      expect(frame.u).toBeLessThan(110);
      expect(frame.width).toBeGreaterThan(0);
      await f.surface.handle({ ...target, type: "surface_unwatch" });
      await delay(300);
      const count = live.frames.length;
      await delay(450);
      expect(live.frames.length).toBe(count);
    },
    20000,
  );
});
