import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MultiplexPeer } from "yoke-wire/transport/multiplex";
import { receivePeerPacket } from "yoke-wire/transport/peer-packet";
import { LiveSurface } from "../../src/surface/live";
import { DesktopDriver } from "../../src/desktop/driver";
import { fitStreamDimensions } from "../../src/desktop/video";
import type { NativeDesktop, NativeRequest } from "../../src/desktop/native";
import { nodeRtc } from "../../src/transport/rtc";
import { SurfaceRouter } from "../../../server/core/surface/router";
import { encodePeerPacket } from "yoke-wire/transport/peer-packet";
import { SurfaceMedia } from "../../src/surface/media";

import {
  desktopSignalOffset,
  readVideoSignal,
  videoBlock,
} from "yoke-wire/transport/desktop-video";
const offerSdp = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\n";
const answerSdp = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\n";

const lifetime = new Set<() => void>();
afterEach(() => {
  for (const close of lifetime) close();
  lifetime.clear();
  vi.restoreAllMocks();
});

const target = { hostId: "host-desktop", surfaceId: "desktop:primary" };
const owner = { kind: "browser", id: "d".repeat(64) } as const;
const jpeg = Buffer.from([0xff, 0xd8, 42, 1, 0xff, 0xd9]);

function surfaceFixture(snapshotAvailable = true, publish?: (event: object) => void) {
  const events: object[] = [];
  const operations: NativeRequest[] = [];
  const controller = new AbortController();
  const stop = vi.fn();
  let emergency!: () => void;
  const closed = vi.fn();
  {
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
            if (command.op === "video")
              return Promise.resolve({ header: { sdp: answerSdp }, data: Buffer.alloc(0) });
            if (command.op === "capture")
              return snapshotAvailable
                ? Promise.resolve({ header: { width: 320, height: 240 }, data: jpeg })
                : Promise.reject(Error("Snapshot capture unavailable"));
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
    (event) => {
      events.push(event);
      publish?.(event);
    },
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
  const signals: string[] = [];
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
  const peer = new MultiplexPeer(rtc, "direct", [], () => {});
  lifetime.add(() => peer.close());
  const answer = await peer.describe(offer.sdp);
  const accepted = await surface.signal(owner, { op: "accept", link, sdp: answer });
  expect(accepted.op).toBe("ok");
  await peer.ready();
  const receive = receivePeerPacket((packet) => packets.push(packet));
  const remote = peer.open(
    channel,
    () => {},
    async (block) => {
      if (block.offset !== desktopSignalOffset) return receive(block);
      const signal = readVideoSignal(block);
      signals.push(signal.type);
      if (signal.type === "start") return videoBlock({ type: "offer", sdp: offerSdp });
      if (signal.type !== "answer" || signal.sdp !== answerSdp)
        throw Error("Unexpected video signal");
      return videoBlock({ type: "ready" });
    },
  );
  await remote.ready();
  return { signals, packets, binding: { owner, link, channel } };
}

describe("desktop video authorization and transport", () => {
  it("keeps the browser surface registered when an active desktop retires", () => {
    const router = new SurfaceRouter();
    lifetime.add(() => router.close());
    const disconnected = vi.fn();
    const f = surfaceFixture(true, (event) => device.receive(event));
    const device = router.connectDevice({
      hostId: target.hostId,
      notify: (message) => {
        void f.surface.handle(message);
      },
      close: disconnected,
      snapshot: () => Promise.reject(Error("Snapshot unavailable")),
    });
    f.surface.announce();
    device.receive({
      type: "surface_register",
      surface: {
        hostId: target.hostId,
        id: "browser:default",
        kind: "browser",
        title: "Browser",
        width: 800,
        height: 600,
        available: true,
      },
    });
    const viewer = router.connectClient({
      canWatch: () => true,
      canControl: () => true,
      state: vi.fn(),
    });
    void viewer.handle({ ...target, type: "surface_watch", tier: "server", requestId: "display" });
    void viewer.handle({ ...target, type: "surface_lease_grant", holder: "human", ttlMs: 10000 });
    f.surface.disable();
    expect(disconnected).not.toHaveBeenCalled();
    expect(viewer.handle({ type: "surface_list" })).toMatchObject({
      surfaces: [
        { id: target.surfaceId, available: false },
        { id: "browser:default", available: true },
      ],
    });
  });
  it("publishes native geometry for the first video frame even when snapshot capture fails", async () => {
    const f = surfaceFixture(false);
    f.surface.announce();
    expect(f.events.at(-1)).toMatchObject({ surface: { width: 1280, height: 720 } });
    await f.surface.handle({ ...target, type: "surface_watch", tier: "server" });
    await expect(f.surface.handle({ ...target, type: "surface_snapshot" })).rejects.toThrow(
      "Snapshot capture unavailable",
    );
    const active = await viewer(f.surface, true);
    await f.surface.handle({
      ...target,
      type: "surface_watch",
      tier: "direct",
      peers: [active.binding],
    });
    await vi.waitFor(() => expect(active.signals).toEqual(["start", "answer"]));
    expect(f.events.at(-1)).toMatchObject({
      type: "surface_register",
      geometryEpoch: 1,
      surface: { width: 640, height: 480, stream: "video" },
    });
  });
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

  it("dismisses pending desktop consent when the last viewer leaves", async () => {
    const { surface, events } = surfaceFixture();
    const aborted = vi.fn();
    const open = vi.spyOn(DesktopDriver, "open").mockImplementationOnce(
      (options) =>
        new Promise((_, reject) => {
          options?.signal?.addEventListener(
            "abort",
            () => {
              aborted();
              reject(Error("Cancelled"));
            },
            { once: true },
          );
        }),
    );
    await surface.handle({ ...target, type: "surface_watch", tier: "direct" });
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    await surface.handle({ ...target, type: "surface_unwatch" });
    await vi.waitFor(() => expect(aborted).toHaveBeenCalledOnce());
    expect(events.filter((event) => "surface" in event)).toEqual([]);
  });

  it("does not prompt again when the OS declines desktop access", async () => {
    const { surface, events } = surfaceFixture();
    const open = vi.spyOn(DesktopDriver, "open").mockRejectedValueOnce(Error("Denied"));
    await surface.handle({ ...target, type: "surface_watch", tier: "direct" });
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ surface: { available: false } }));
    expect(open).toHaveBeenCalledOnce();
  });

  it("negotiates on two authorized control channels only, and releases each producer on unwatch", async () => {
    const f = surfaceFixture();
    const first = await viewer(f.surface, true);
    const second = await viewer(f.surface, true);
    const idle = await viewer(f.surface, true);
    const still = await viewer(f.surface, false);
    expect(f.operations).toEqual([]);
    const watch = (peers: Array<typeof first.binding>) =>
      f.surface.handle({ ...target, type: "surface_watch", tier: "direct", peers });
    await watch([first.binding, second.binding, still.binding]);
    await vi.waitFor(
      () => {
        expect(first.signals).toEqual(["start", "answer"]);
        expect(second.signals).toEqual(["start", "answer"]);
        expect(
          still.packets.some(
            (packet) => typeof packet !== "string" && Buffer.from(packet).equals(jpeg),
          ),
        ).toBe(true);
      },
      { timeout: 6000 },
    );
    expect(still.signals).toEqual([]);
    expect(idle.signals).toEqual([]);
    const videos = f.operations.filter((item) => item.op === "video");
    expect(videos).toHaveLength(2);
    expect(videos[0].offer).toEqual({
      route: "direct",
      servers: [],
      sdp: offerSdp,
      width: 640,
      height: 480,
      fps: 60,
    });
    await watch([second.binding]);
    await vi.waitFor(() =>
      expect(f.operations.filter((item) => item.op === "unwatch")).toHaveLength(1),
    );
    await f.surface.handle({ ...target, type: "surface_unwatch" });
    await vi.waitFor(() => expect(f.closed).toHaveBeenCalled());
    expect(
      f.operations
        .filter((item) => item.op === "unwatch")
        .map((item) => item.viewer)
        .sort(),
    ).toEqual(videos.map((item) => item.viewer).sort());
    expect(idle.signals).toEqual([]);
  }, 25000);

  it("scales 4K direct to 1440p60 and relay to 1600x900@60", () => {
    expect(fitStreamDimensions(3840, 2160, 2560)).toEqual({ width: 2560, height: 1440 });
    expect(fitStreamDimensions(3840, 2160, 1600)).toEqual({ width: 1600, height: 900 });
    expect(fitStreamDimensions(1920, 1080, 2560)).toEqual({ width: 1920, height: 1080 });
  });

  it("returns coalesced input receipts on the peer channel and skips poster capture for video-only watches", async () => {
    const f = surfaceFixture();
    const active = await viewer(f.surface, true);
    await f.surface.handle({
      ...target,
      type: "surface_watch",
      tier: "direct",
      peers: [active.binding],
    });
    await vi.waitFor(() => expect(active.signals).toEqual(["start", "answer"]));
    expect(f.operations.filter((item) => item.op === "capture")).toEqual([]);

    const leaseId = "lease-dc";
    const grantedAt = Date.now();
    await f.surface.handle({
      ...target,
      type: "surface_lease_grant",
      holder: "human",
      ttlMs: 30_000,
      lease: { leaseId, grantedAt, expiresAt: grantedAt + 30_000, holder: "human" },
    });
    const packet = encodePeerPacket({
      type: "surface_human_input",
      inputSeq: 1,
      ...target,
      leaseId,
      input: { type: "move", x: 10, y: 20 },
    })!;
    const media = (f.surface as unknown as { media: Map<string, SurfaceMedia> }).media.get(
      active.binding.channel,
    )!;
    (
      f.surface as unknown as {
        handlePeerInput: (channel: string, sender: SurfaceMedia, packet: Uint8Array) => void;
      }
    ).handlePeerInput(active.binding.channel, media, packet);
    await vi.waitFor(() =>
      expect(
        active.packets.some(
          (item) => typeof item === "string" && item.includes('"surface_input_receipt"'),
        ),
      ).toBe(true),
    );
    const receipt = active.packets
      .filter((item): item is string => typeof item === "string")
      .map((item) => JSON.parse(item) as Record<string, unknown>)
      .find((item) => item.type === "surface_input_receipt");
    expect(receipt).toMatchObject({ ...target, leaseId, inputSeq: 1, status: "applied" });
  });

  it("coalesces consecutive applied receipts per lease on SurfaceMedia", async () => {
    const sent: number[] = [];
    let release!: () => void;
    const first = new Promise<void>((resolve) => {
      release = resolve;
    });
    const channel = {
      exchange: (_offset: number, data: Uint8Array) => {
        const len = new DataView(data.buffer, data.byteOffset, 4).getUint32(0);
        const header = JSON.parse(new TextDecoder().decode(data.subarray(4, 4 + len))) as {
          inputSeq: number;
        };
        sent.push(header.inputSeq);
        const wait = sent.length === 1 ? first : Promise.resolve();
        return wait.then(() => ({ offset: 0, data: new Uint8Array() }));
      },
    };
    const stream = { ready: Promise.resolve(channel), close: vi.fn() };
    const media = new SurfaceMedia(stream as never, {
      owner,
      link: randomUUID(),
      channel: randomUUID(),
    });
    media.pushReceipt(
      encodePeerPacket({ type: "surface_input_receipt", inputSeq: 1, status: "applied" })!,
      "lease-1",
    );
    await vi.waitFor(() => expect(sent).toEqual([1]));
    for (const inputSeq of [2, 3, 4]) {
      media.pushReceipt(
        encodePeerPacket({ type: "surface_input_receipt", inputSeq, status: "applied" })!,
        "lease-1",
      );
    }
    release();
    await vi.waitFor(() => expect(sent).toEqual([1, 4]));
    media.close();
  });

  it("rejects negotiation with a data or audio section in the video-only description", () => {
    expect(() =>
      videoBlock({
        type: "offer",
        sdp: offerSdp + "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n",
      }),
    ).toThrow();
    expect(() =>
      videoBlock({ type: "answer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 96\r\n" }),
    ).toThrow();
  });
});
