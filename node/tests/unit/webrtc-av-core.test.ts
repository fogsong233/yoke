import { restrictDirectory } from "../../../server/local/platform/private-files";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserPeers } from "../../../server/core/transport/browser-peers";
import { browserAccess } from "../../../server/core/transport/browser-access";
import { RemoteHost } from "../../../server/core/remote";
import { LiveSurface } from "../../src/surface/live";
import { surfaceRegistration } from "agent-team-wire/protocol/surface";
import { DevicePool } from "agent-team-wire/transport/device-pool";
import {
  BlockChannel,
  peerNotifyOffset,
  type Channel,
  type RtcFactory,
} from "agent-team-wire/transport/peer";
import { decodePeerPacket, encodePeerPacket } from "agent-team-wire/transport/peer-packet";
import { parsePeerReply, validMediaSdp, validSdp } from "agent-team-wire/transport/peer-reply";
import {
  peerRequest,
  poolLinkCommand,
  type PoolLinkCommand,
} from "agent-team-wire/transport/pool-signal";

const appSdp =
  "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 ab\r\na=candidate:1 1 UDP 1 127.0.0.1 9 typ host\r\n";
const avSdp =
  "v=0\r\n" +
  "m=video 9 UDP/TLS/RTP/SAVPF 96 97\r\n" +
  "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" +
  "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n" +
  "a=fingerprint:sha-256 ab\r\n" +
  "a=candidate:1 1 UDP 1 127.0.0.1 9 typ host\r\n";

function mockSession(id = "s1") {
  return browserAccess({ id, allowed: () => true }, randomUUID());
}

function pairDataChannels() {
  const mk = (): Channel => ({
    label: "ch",
    binaryType: "arraybuffer",
    readyState: "open",
    bufferedAmount: 0,
    onmessage: null,
    onclose: null,
    onopen: null,
    onerror: null,
    send() {},
    close() {
      this.readyState = "closed";
      this.onclose?.();
    },
  });
  const a = mk();
  const b = mk();
  a.send = (frame) => b.onmessage?.({ data: frame });
  b.send = (frame) => a.onmessage?.({ data: frame });
  return { a, b };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("protocol and SDP validation", () => {
  it("accepts optional stream and media/surfaceId while staying strict", () => {
    const link = randomUUID();
    expect(
      surfaceRegistration.parse({
        id: "android:screen",
        hostId: "phone",
        kind: "android",
        title: "Android",
        width: 1080,
        height: 1920,
        available: true,
        stream: "av",
      }).stream,
    ).toBe("av");
    expect(
      peerRequest.parse({
        op: "offer",
        link,
        route: "direct",
        media: "av",
        surfaceId: "android:screen",
      }),
    ).toMatchObject({ op: "offer", media: "av", surfaceId: "android:screen" });
    expect(
      peerRequest.safeParse({
        op: "offer",
        link,
        route: "direct",
        media: "audio",
      }).success,
    ).toBe(false);
    expect(
      peerRequest.safeParse({
        op: "offer",
        link,
        route: "direct",
        unknown: true,
      }).success,
    ).toBe(false);
    expect(
      poolLinkCommand.parse({
        op: "offer",
        link,
        route: "relay",
        servers: [],
        media: "video",
        surfaceId: "browser:default",
      }),
    ).toMatchObject({ op: "offer", media: "video", surfaceId: "browser:default" });
  });

  it("keeps validSdp strict for non-media and allows valid A/V bundles in validMediaSdp", () => {
    expect(validSdp(appSdp)).toBe(true);
    expect(validSdp(avSdp)).toBe(false);
    expect(validMediaSdp(appSdp)).toBe(true);
    expect(validMediaSdp(avSdp)).toBe(true);
    expect(validMediaSdp(avSdp.replace("m=audio 9 UDP/TLS/RTP/SAVPF 111", "m=audio 7 UDP 9"))).toBe(
      false,
    );
    expect(validMediaSdp(avSdp + "m=video 9 UDP/TLS/RTP/SAVPF 98\r\n")).toBe(false);
    expect(() => parsePeerReply({ op: "description", sdp: avSdp, servers: [] })).toThrow(
      "Invalid peer reply",
    );
    expect(parsePeerReply({ op: "description", sdp: avSdp, servers: [] }, true)).toEqual({
      op: "description",
      sdp: avSdp,
      servers: [],
    });
  });
});

describe("BrowserPeers backward compatibility and media forwarding", () => {
  it("strips media and surfaceId for legacy nodes without peerMedia", async () => {
    const forwarded: PoolLinkCommand[] = [];
    const device = {};
    const peers = new BrowserPeers(
      () => undefined,
      () => true,
      undefined,
      (hostId) =>
        hostId === "legacy"
          ? {
              device,
              ice: () => Promise.resolve([]),
              pool: (_owner, command) => {
                forwarded.push(command);
                return Promise.resolve(
                  command.op === "offer" ? { op: "description", sdp: appSdp } : { op: "ok" },
                );
              },
            }
          : undefined,
    );
    const access = mockSession();
    const link = randomUUID();
    const offer = await peers.handle(
      new URL("https://center.test/api/peer?surfaceHost=legacy"),
      Buffer.from(
        JSON.stringify({
          op: "offer",
          link,
          route: "direct",
          media: "av",
          surfaceId: "android:screen",
        }),
      ),
      access,
    );
    expect(offer.status).toBe(200);
    expect(forwarded[0]).toEqual({ op: "offer", link, route: "direct", servers: [] });
    expect("media" in forwarded[0]).toBe(false);
    expect("surfaceId" in forwarded[0]).toBe(false);

    const badAccept = await peers.handle(
      new URL("https://center.test/api/peer?surfaceHost=legacy"),
      Buffer.from(JSON.stringify({ op: "accept", link, sdp: avSdp })),
      access,
    );
    expect(badAccept.status).toBe(502);
  });

  it("forwards media and surfaceId when peer declares media: true and rejects them on file transfers", async () => {
    const forwarded: PoolLinkCommand[] = [];
    const device = {};
    const peers = new BrowserPeers(
      () => ({
        cwd: "/work",
        hostId: "phone",
        endpoint: () => Promise.resolve({ op: "cancel" }),
      }),
      () => true,
      undefined,
      (hostId) =>
        hostId === "phone"
          ? {
              device,
              media: true,
              ice: () => Promise.resolve([]),
              pool: (_owner, command) => {
                forwarded.push(command);
                return Promise.resolve(
                  command.op === "offer" ? { op: "description", sdp: avSdp } : { op: "ok" },
                );
              },
            }
          : undefined,
    );
    const access = mockSession();
    const fileAttempt = await peers.handle(
      new URL("https://center.test/api/peer?ws=w1"),
      Buffer.from(
        JSON.stringify({
          op: "offer",
          link: randomUUID(),
          route: "direct",
          media: "av",
          surfaceId: "android:screen",
        }),
      ),
      access,
    );
    expect(fileAttempt.status).toBe(400);

    const link = randomUUID();
    const offer = await peers.handle(
      new URL("https://center.test/api/peer?surfaceHost=phone"),
      Buffer.from(
        JSON.stringify({
          op: "offer",
          link,
          route: "direct",
          media: "av",
          surfaceId: "android:screen",
        }),
      ),
      access,
    );
    expect(offer.status).toBe(200);
    expect(offer.body).toEqual({ op: "description", sdp: avSdp, servers: [] });
    expect(forwarded[0]).toEqual({
      op: "offer",
      link,
      route: "direct",
      servers: [],
      media: "av",
      surfaceId: "android:screen",
    });

    const accept = await peers.handle(
      new URL("https://center.test/api/peer?surfaceHost=phone"),
      Buffer.from(JSON.stringify({ op: "accept", link, sdp: avSdp })),
      access,
    );
    expect(accept.status).toBe(200);
    expect(accept.body).toEqual({ op: "ok" });
  });

  it("exposes peerMedia from RemoteHost settings only when enabled", async () => {
    const host = new RemoteHost("phone", "Phone", undefined, () => {});
    host.ice = () => Promise.resolve([]);
    const socket = Object.assign(new EventEmitter(), {
      send: vi.fn(),
      terminate: vi.fn(),
    });
    const send = vi
      .spyOn(host.channel, "call")
      .mockResolvedValue({ op: "description", sdp: avSdp });
    host.channel.attach(socket as never);
    socket.emit("message", JSON.stringify({ epoch: randomUUID(), received: 0 }));
    socket.emit(
      "message",
      JSON.stringify({
        seq: 1,
        method: "settings",
        payload: {
          peerPool: 1,
          peerMedia: true,
          accounts: [],
          defaultAccount: null,
          projects: {},
          quota: [],
        },
      }),
    );
    await Promise.resolve();
    expect(host.getInfo().peerMedia).toBe(true);
    const endpoint = host.surfacePeer();
    expect(endpoint?.media).toBe(true);
    const reply = await endpoint!.pool(
      { kind: "browser", id: "a".repeat(64) },
      {
        op: "offer",
        link: randomUUID(),
        route: "direct",
        servers: [],
        media: "av",
        surfaceId: "android:screen",
      },
    );
    expect(reply).toEqual({ op: "description", sdp: avSdp });
    expect(send).toHaveBeenCalledOnce();
  });
});

describe("DataChannel notify framing, DevicePool hook, and peer input guard", () => {
  it("round-trips peer packets and delivers one-way notify without blocking exchange", async () => {
    const header = { type: "surface_human_input", hostId: "h", surfaceId: "s" };
    const encoded = encodePeerPacket(header)!;
    expect(decodePeerPacket(encoded)).toEqual({ header, payload: undefined });
    expect(decodePeerPacket(new Uint8Array([0, 0, 0, 99, 1]))).toBeUndefined();

    const { a, b } = pairDataChannels();
    const notifications: Uint8Array[] = [];
    const node = new BlockChannel(
      a,
      () => {},
      undefined,
      (data) => notifications.push(data),
    );
    const browser = new BlockChannel(
      b,
      () => {},
      ({ offset, data }) =>
        Promise.resolve({
          offset,
          data: new Uint8Array([data.length]),
        }),
    );

    const pending = node.exchange(0, new Uint8Array([1, 2, 3]));
    expect(browser.notify(encoded)).toBe(true);
    const reply = await pending;
    expect([...reply.data]).toEqual([3]);
    expect(notifications).toHaveLength(1);
    expect(decodePeerPacket(notifications[0])?.header).toEqual(header);
    expect(browser.notify(new Uint8Array(17_000))).toBe(false);
    browser.close();
    expect(browser.notify(encoded)).toBe(false);
  });

  it("accepts peerNotifyOffset while sending >64KB exchange chunks and rejects invalid notify headers", async () => {
    const header = { type: "surface_human_input", hostId: "h", surfaceId: "s" };
    const encoded = encodePeerPacket(header)!;
    const { a, b } = pairDataChannels();
    const notifications: Uint8Array[] = [];
    const node = new BlockChannel(
      a,
      () => {},
      undefined,
      (data) => notifications.push(data),
    );
    const browser = new BlockChannel(
      b,
      () => {},
      ({ offset, data }) =>
        Promise.resolve({ offset, data: new Uint8Array([data.length > 0 ? 1 : 0]) }),
    );

    const large = new Uint8Array(80 * 1024);
    const pending = node.exchange(0, large);
    // Inject peerNotifyOffset immediately while node.sending === true (multi-burst >64KB).
    const notifyHeader = new ArrayBuffer(8);
    new DataView(notifyHeader).setUint32(0, peerNotifyOffset);
    new DataView(notifyHeader).setUint32(4, encoded.length);
    a.onmessage?.({ data: notifyHeader });
    a.onmessage?.({ data: new Uint8Array(encoded).buffer });

    const reply = await pending;
    expect([...reply.data]).toEqual([1]);
    expect(node.available).toBe(true);
    expect(notifications).toHaveLength(1);
    expect(decodePeerPacket(notifications[0])?.header).toEqual(header);

    for (const [hdrBytes, size] of [
      [8, 0],
      [8, 16 * 1024 + 1],
      [72, 4],
    ] as const) {
      const bad = pairDataChannels();
      const ch = new BlockChannel(
        bad.a,
        () => {},
        undefined,
        () => {},
      );
      const badHeader = new ArrayBuffer(hdrBytes);
      const view = new DataView(badHeader);
      view.setUint32(0, peerNotifyOffset);
      view.setUint32(4, size);
      if (hdrBytes === 72)
        new Uint8Array(badHeader, 8).set(new TextEncoder().encode("a".repeat(64)));
      bad.a.onmessage?.({ data: badHeader });
      expect(ch.available).toBe(false);
      bad.b.close();
    }
    browser.close();
    node.close();
  });

  it("uses peerNotifyOffset on the wire", () => {
    const frames: ArrayBuffer[] = [];
    const dc: Channel = {
      label: "x",
      binaryType: "arraybuffer",
      readyState: "open",
      bufferedAmount: 0,
      onmessage: null,
      onclose: null,
      onopen: null,
      onerror: null,
      send: (frame) => frames.push(frame),
      close: () => {},
    };
    const ch = new BlockChannel(dc, () => {});
    expect(ch.notify(new Uint8Array([1, 2, 3]))).toBe(true);
    expect(new DataView(frames[0]).getUint32(0)).toBe(peerNotifyOffset);
  });

  it("invokes DevicePool onMediaOffer before describe and guards accept SDP", async () => {
    const events: string[] = [];
    const factory: RtcFactory = () => {
      const dc = pairDataChannels().a;
      return {
        localDescription: { type: "offer", sdp: avSdp },
        iceGatheringState: "complete",
        iceConnectionState: "connected",
        onicecandidate: null,
        onicegatheringstatechange: null,
        oniceconnectionstatechange: null,
        ondatachannel: null,
        createDataChannel: () => dc,
        createOffer: () => {
          events.push("createOffer");
          return Promise.resolve({ type: "offer", sdp: avSdp });
        },
        createAnswer: () => Promise.resolve({ type: "answer", sdp: avSdp }),
        setLocalDescription: () => Promise.resolve(),
        setRemoteDescription: () => Promise.resolve(),
        close: () => {},
      };
    };
    const controller = new AbortController();
    const pool = new DevicePool(() => Promise.resolve(factory), controller.signal, {
      onMediaOffer: (_link, offer) => {
        events.push(`media:${offer.media}:${offer.surfaceId}`);
      },
    });
    const id = randomUUID();
    const res = await pool.negotiate(
      { kind: "browser", id: "b".repeat(64) },
      {
        op: "offer",
        link: id,
        route: "direct",
        servers: [],
        media: "av",
        surfaceId: "browser:default",
      },
    );
    expect(res).toEqual({ op: "description", sdp: avSdp });
    expect(events).toEqual(["media:av:browser:default", "createOffer"]);
    controller.abort();
  });

  it("rejects unbound or unauthorized DataChannel surface_human_input packets", () => {
    const controller = new AbortController();
    const surface = new LiveSurface(
      process.cwd(),
      "host-1",
      { enabled: true, mode: "isolated" },
      controller.signal,
      () => {},
      restrictDirectory,
    );
    const fakeMedia = {} as Parameters<LiveSurface["handlePeerInput"]>[1];
    const packet = encodePeerPacket({
      type: "surface_human_input",
      hostId: "host-1",
      surfaceId: "browser:default",
      leaseId: "lease-1",
      input: { type: "click", x: 10, y: 10 },
    })!;
    expect(() => surface.handlePeerInput("missing-channel", fakeMedia, packet)).not.toThrow();
    surface.close();
    controller.abort();
  });
});
