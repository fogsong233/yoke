import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VIDEO_STALL_MS } from "yoke-wire/kernel/bindings";
import { LinkLost } from "yoke-wire/transport/route";
import {
  closePeerConnections,
  connectSurfacePeer,
  pooledTransfer,
  syncPeerWorkspaces,
} from "../src/transport/browser-peer-pool";
import { LiveViewport } from "../src/surface/LiveViewport";
import {
  createSurfaceTransport,
  type ConnectSurfacePeer,
  type SurfaceCenter,
} from "../src/surface/transport";
import type { SurfaceInfo, SurfaceLease, SurfaceRequest } from "../src/surface/types";

const avSdp =
  "v=0\r\n" +
  "m=video 9 UDP/TLS/RTP/SAVPF 96\r\n" +
  "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" +
  "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n" +
  "a=fingerprint:sha-256 ab\r\n";
const appSdp =
  "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 ab\r\n";

class FakeTrack extends EventTarget {
  readyState: "live" | "ended" = "live";
  muted = false;
  constructor(
    public id: string,
    public kind: "video" | "audio",
  ) {
    super();
  }
  stop() {
    this.readyState = "ended";
    this.dispatchEvent(new Event("ended"));
  }
}

class FakeMediaStream {
  private tracks: FakeTrack[] = [];
  addTrack(track: FakeTrack) {
    if (!this.tracks.includes(track)) this.tracks.push(track);
  }
  removeTrack(track: FakeTrack) {
    this.tracks = this.tracks.filter((t) => t !== track);
  }
  getTracks() {
    return [...this.tracks];
  }
}

function makeLease(holder: "human" | "ai" = "human", leaseId = "lease-1"): SurfaceLease {
  const now = Date.now();
  return { leaseId, holder, workspaceId: "ws-1", grantedAt: now, expiresAt: now + 60_000 };
}

const phone: SurfaceInfo = {
  id: "android:screen",
  hostId: "phone",
  kind: "android",
  title: "Android",
  width: 1080,
  height: 1920,
  available: true,
  stream: "av",
  controlMode: "idle",
};

beforeEach(() => {
  vi.stubGlobal("MediaStream", FakeMediaStream);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = vi.fn(() => "blob:frame");
      static revokeObjectURL = vi.fn();
    },
  );
  Object.defineProperty(HTMLMediaElement.prototype, "play", {
    configurable: true,
    value: vi.fn(() => Promise.resolve()),
  });
});

afterEach(() => {
  cleanup();
  closePeerConnections();
  syncPeerWorkspaces([], [], false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("creates an isolated RTCPeerConnection for media surfaces with ontrack aggregation", async () => {
  const created: {
    pc: FakePc;
    closed: boolean;
  }[] = [];
  const offers: { url: string; body: Record<string, unknown> }[] = [];

  class FakeDc {
    label = "peer-pool-v1";
    binaryType = "arraybuffer";
    readyState = "open";
    bufferedAmount = 0;
    onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
    onclose: (() => void) | null = null;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    sent: ArrayBuffer[] = [];
    send(frame: ArrayBuffer) {
      this.sent.push(frame);
    }
    close() {
      this.readyState = "closed";
      this.onclose?.();
    }
  }

  class FakePc {
    iceConnectionState = "connected";
    iceGatheringState = "complete";
    localDescription: { type: "answer"; sdp: string } | null = null;
    ontrack: ((event: { track: FakeTrack; streams: FakeMediaStream[] }) => void) | null = null;
    onicecandidate: (() => void) | null = null;
    onicegatheringstatechange: (() => void) | null = null;
    oniceconnectionstatechange: (() => void) | null = null;
    ondatachannel: ((event: { channel: FakeDc }) => void) | null = null;
    record: { pc: FakePc; closed: boolean };
    constructor() {
      this.record = { pc: this, closed: false };
      created.push(this.record);
    }
    createDataChannel() {
      return new FakeDc();
    }
    setRemoteDescription() {
      return Promise.resolve();
    }
    createAnswer() {
      return Promise.resolve({
        type: "answer" as const,
        sdp: avSdp + "a=candidate:1 1 UDP 1 127.0.0.1 9 typ host\r\n",
      });
    }
    setLocalDescription(desc: { type: "answer"; sdp: string }) {
      this.localDescription = desc;
      return Promise.resolve();
    }
    close() {
      this.record.closed = true;
      this.iceConnectionState = "closed";
    }
  }

  vi.stubGlobal("RTCPeerConnection", FakePc);
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    if (typeof init.body !== "string") throw Error("Expected JSON body");
    const body = JSON.parse(init.body) as Record<string, unknown>;
    if (body.op === "offer") {
      offers.push({ url, body });
      const isMedia = Boolean(body.media);
      const sdp = (isMedia ? avSdp : appSdp) + "a=candidate:1 1 UDP 1 127.0.0.1 9 typ host\r\n";
      return Promise.resolve(Response.json({ op: "description", sdp, servers: [] }));
    }
    return Promise.resolve(Response.json({ op: "ok" }));
  });

  syncPeerWorkspaces(
    [{ id: "w1", hostId: "phone" }],
    [{ id: "phone", connected: true, peerMedia: true }],
    true,
  );

  const fileTransfer = pooledTransfer(
    "w1",
    "phone",
    "file-1",
    new AbortController().signal,
    () => {},
    () => {
      throw Error("Unexpected legacy fallback");
    },
  );
  const surfacePeer = await connectSurfacePeer(
    { hostId: "phone", surfaceId: "android:screen" },
    () => {},
    () => {},
    new AbortController().signal,
    { kind: "android" },
  );

  expect(offers).toHaveLength(1);
  expect(offers[0].url).toBe("api/peer?surfaceHost=phone");
  expect(offers[0].body).toMatchObject({ op: "offer", media: "av", surfaceId: "android:screen" });
  expect(created).toHaveLength(1);

  const mediaEvents: { hasVideo: boolean; hasAudio: boolean }[] = [];
  surfacePeer.onMedia?.((stream) => {
    const tracks = stream?.getTracks() ?? [];
    mediaEvents.push({
      hasVideo: tracks.some((t) => t.kind === "video" && t.readyState !== "ended"),
      hasAudio: tracks.some((t) => t.kind === "audio" && t.readyState !== "ended"),
    });
  });

  const video = new FakeTrack("v1", "video");
  const audio = new FakeTrack("a1", "audio");
  created[0].pc.ontrack?.({ track: video, streams: [] });
  created[0].pc.ontrack?.({ track: audio, streams: [] });
  expect(mediaEvents.at(-1)).toEqual({ hasVideo: true, hasAudio: true });

  expect(
    surfacePeer.sendInput?.({
      type: "surface_human_input",
      inputSeq: 1,
      hostId: "phone",
      surfaceId: "android:screen",
      leaseId: "lease-1",
      input: { type: "click", x: 10, y: 20 },
    }),
  ).toBe(true);

  video.stop();
  expect(mediaEvents.at(-1)).toEqual({ hasVideo: false, hasAudio: true });

  surfacePeer.close();
  expect(created[0].closed).toBe(true);
  expect(mediaEvents.at(-1)).toEqual({ hasVideo: false, hasAudio: false });
  fileTransfer.close();
});

function tap(element: HTMLElement, clientX: number, clientY: number, pointerId: number) {
  for (const type of ["pointerdown", "pointerup"]) {
    const event = new MouseEvent(type, {
      clientX,
      clientY,
      button: 0,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "pointerId", { value: pointerId });
    Object.defineProperty(event, "isPrimary", { value: true });
    fireEvent(element, event);
  }
}

it("prefers native video, keeps audio muted by default, and gates clicks across rotation", async () => {
  let onMedia: ((stream: MediaStream | null) => void) | undefined;
  let receiveCenter: ((packet: unknown) => void) | undefined;
  const wsSent: SurfaceRequest[] = [];
  const peerInputs: SurfaceRequest[] = [];
  let peerAccepts = true;

  const center: SurfaceCenter = {
    connected: () => true,
    disconnect: vi.fn(),
    send(packet) {
      wsSent.push(packet);
      return true;
    },
    request(packet, reply) {
      wsSent.push(packet);
      if (packet.type === "surface_list")
        reply({ type: "surface_list", surfaces: [{ ...phone, geometryEpoch: 1 }] });
      return true;
    },
    subscribe(listener) {
      receiveCenter = listener;
      return () => {
        receiveCenter = undefined;
      };
    },
  };

  const connectPeer: ConnectSurfacePeer = (_target, _receive, _lost, _signal, options) => {
    expect(options).toMatchObject({ kind: "android", stream: "av" });
    if (options?.route === "relay") return Promise.reject(new LinkLost());
    expect(options?.route).toBe("direct");
    return Promise.resolve({
      route: "direct",
      onMedia(listener) {
        onMedia = listener;
        return () => {
          onMedia = undefined;
        };
      },
      sendInput(packet) {
        if (!peerAccepts) return false;
        peerInputs.push(packet);
        return true;
      },
      close() {},
    });
  };

  const transport = createSurfaceTransport({ center, connectPeer, localNode: null });
  const getUserMedia = vi.fn();
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });

  const view = render(
    <LiveViewport
      surface={phone}
      transport={transport}
      workspaceId="ws-1"
      canControl
      defaultOpen
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });

  const stream = new FakeMediaStream();
  const track = new FakeTrack("v1", "video");
  stream.addTrack(track);
  stream.addTrack(new FakeTrack("a1", "audio"));
  act(() => {
    onMedia?.(stream as unknown as MediaStream);
  });

  const video = view.container.querySelector("video")!;
  expect(video).toBeTruthy();
  expect(video.muted).toBe(true);
  expect(view.container.querySelector("img")).toBeNull();
  expect(getUserMedia).not.toHaveBeenCalled();

  const srcObjectWrites: unknown[] = [];
  let currentSrcObject: unknown = stream;
  Object.defineProperty(video, "srcObject", {
    configurable: true,
    get: () => currentSrcObject,
    set: (value: unknown) => {
      srcObjectWrites.push(value);
      currentSrcObject = value;
    },
  });

  const audioBtn = screen.getByRole("button", { name: "Unmute" });
  expect(audioBtn.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(audioBtn);
  expect(video.muted).toBe(false);
  expect(screen.getByRole("button", { name: "Mute" }).getAttribute("aria-pressed")).toBe("true");
  expect(srcObjectWrites).toEqual([]);

  const stage = screen.getByRole("group", { name: "Android screen" });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 270,
    bottom: 480,
    width: 270,
    height: 480,
    toJSON: () => ({}),
  });

  // Before video dimensions are confirmed, positional clicks are blocked.
  fireEvent.click(screen.getByRole("button", { name: "Take control" }));
  expect(wsSent.some((p) => p.type === "surface_lease_grant")).toBe(false);
  tap(stage, 100, 100, 1);
  expect(peerInputs).toHaveLength(0);

  // Confirm matching portrait dimensions.
  Object.defineProperty(video, "readyState", { configurable: true, value: 2 });
  Object.defineProperty(video, "videoWidth", { configurable: true, value: 540 });
  Object.defineProperty(video, "videoHeight", { configurable: true, value: 960 });
  fireEvent.loadedData(video);

  fireEvent.click(screen.getByRole("button", { name: "Take control" }));
  expect(wsSent.some((p) => p.type === "surface_lease_grant")).toBe(true);
  act(() => {
    receiveCenter?.({
      type: "surface_state",
      geometryEpoch: 1,
      surface: { ...phone, geometryEpoch: 1, controlMode: "human", lease: makeLease() },
    });
  });

  // Valid click goes over P2P DataChannel with geometryEpoch: 1.
  tap(stage, 135, 240, 2);
  expect(peerInputs).toHaveLength(1);
  expect(peerInputs[0]).toMatchObject({
    type: "surface_human_input",
    inputSeq: 1,
    geometryEpoch: 1,
    input: { type: "click" },
  });

  fireEvent.paste(stage, { clipboardData: { getData: () => "Pasted text" } });
  expect(peerInputs).toHaveLength(1);
  expect(wsSent.at(-1)).toMatchObject({
    type: "surface_human_input",
    inputSeq: 2,
    input: { type: "text", text: "Pasted text" },
  });
  const beforeFallback = wsSent.length;
  // When DataChannel returns false, input seamlessly falls back to Center WS.
  peerAccepts = false;
  tap(stage, 135, 240, 3);
  expect(wsSent.slice(beforeFallback).some((p) => p.type === "surface_human_input")).toBe(true);

  // Rotate to landscape: clicks immediately re-gate until fresh video resize matches!
  peerAccepts = true;
  act(() => {
    receiveCenter?.({
      type: "surface_state",
      geometryEpoch: 2,
      surface: {
        ...phone,
        width: 1920,
        height: 1080,
        geometryEpoch: 2,
        controlMode: "human",
        lease: makeLease(),
      },
    });
  });
  tap(stage, 135, 240, 4);
  expect(peerInputs).toHaveLength(1);

  Object.defineProperty(video, "videoWidth", { configurable: true, value: 960 });
  Object.defineProperty(video, "videoHeight", { configurable: true, value: 540 });
  fireEvent.resize(video);
  tap(stage, 135, 240, 5);
  expect(peerInputs).toHaveLength(2);
  expect(peerInputs[1]).toMatchObject({ geometryEpoch: 2 });

  // A stopped desktop sender falls back to image packets on the same channel.
  track.muted = true;
  act(() => onMedia?.(stream as unknown as MediaStream));
  expect(view.container.querySelector("video")).toBeNull();
  expect(view.container.querySelector("audio")).toBeTruthy();
  track.muted = false;
  act(() => onMedia?.(stream as unknown as MediaStream));
  expect(view.container.querySelector("video")).toBeTruthy();

  // Collapse resets audio mute state to true.
  fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
  fireEvent.click(screen.getByRole("button", { name: "View screen" }));
  await act(async () => {
    await Promise.resolve();
  });
  act(() => {
    onMedia?.(stream as unknown as MediaStream);
  });
  expect(view.container.querySelector("video")!.muted).toBe(true);
});

it("re-validates already-playing video dimensions when WS surface_state arrives after P2P resize", async () => {
  let onMedia: ((stream: MediaStream | null) => void) | undefined;
  let receiveCenter: ((packet: unknown) => void) | undefined;
  const peerInputs: SurfaceRequest[] = [];

  const center: SurfaceCenter = {
    connected: () => true,
    disconnect: vi.fn(),
    send: () => true,
    request(packet, reply) {
      if (packet.type === "surface_list")
        reply({ type: "surface_list", surfaces: [{ ...phone, geometryEpoch: 1 }] });
      return true;
    },
    subscribe(listener) {
      receiveCenter = listener;
      return () => {
        receiveCenter = undefined;
      };
    },
  };

  const connectPeer: ConnectSurfacePeer = () =>
    Promise.resolve({
      route: "direct",
      onMedia(listener) {
        onMedia = listener;
        return () => {
          onMedia = undefined;
        };
      },
      sendInput(packet) {
        peerInputs.push(packet);
        return true;
      },
      close() {},
    });

  const transport = createSurfaceTransport({ center, connectPeer, localNode: null });
  const view = render(
    <LiveViewport
      surface={phone}
      transport={transport}
      workspaceId="ws-1"
      canControl
      defaultOpen
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });

  const stream = new FakeMediaStream();
  stream.addTrack(new FakeTrack("v1", "video"));
  act(() => {
    onMedia?.(stream as unknown as MediaStream);
  });

  const video = view.container.querySelector("video")!;
  Object.defineProperty(video, "readyState", { configurable: true, value: 4 });
  Object.defineProperty(video, "videoWidth", { configurable: true, value: 540 });
  Object.defineProperty(video, "videoHeight", { configurable: true, value: 960 });
  fireEvent.loadedData(video);

  fireEvent.click(screen.getByRole("button", { name: "Take control" }));
  act(() => {
    receiveCenter?.({
      type: "surface_state",
      geometryEpoch: 1,
      surface: { ...phone, geometryEpoch: 1, controlMode: "human", lease: makeLease() },
    });
  });

  const stage = screen.getByRole("group", { name: "Android screen" });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 480,
    bottom: 270,
    width: 480,
    height: 270,
    toJSON: () => ({}),
  });

  // Fast P2P video resizes to landscape BEFORE slow Center WS sends surface_state.
  Object.defineProperty(video, "videoWidth", { configurable: true, value: 960 });
  Object.defineProperty(video, "videoHeight", { configurable: true, value: 540 });
  fireEvent.resize(video);
  expect(stage.getAttribute("data-empty")).toBe("true");
  tap(stage, 240, 135, 1);
  expect(peerInputs).toHaveLength(0);

  // Slow WS surface_state arrives without any further video event.
  act(() => {
    receiveCenter?.({
      type: "surface_state",
      geometryEpoch: 2,
      surface: {
        ...phone,
        width: 1920,
        height: 1080,
        geometryEpoch: 2,
        controlMode: "human",
        lease: makeLease(),
      },
    });
  });

  expect(stage.getAttribute("data-empty")).toBeNull();
  expect(stage.getAttribute("data-interactive")).toBe("true");
  tap(stage, 240, 135, 2);
  expect(peerInputs).toHaveLength(1);
  expect(peerInputs[0]).toMatchObject({ geometryEpoch: 2, input: { type: "click" } });
});

it("polls server snapshots serially without overlap, speeds up after input, and stops when hidden", async () => {
  vi.useFakeTimers();
  let visibility: DocumentVisibilityState = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);

  let receiveCenter: ((packet: unknown) => void) | undefined;
  let pendingReply: ((packet: unknown) => void) | undefined;
  let snapshots = 0;
  let seq = 0;
  const activePhone: SurfaceInfo = { ...phone, projection: "active", geometryEpoch: 1 };

  const center: SurfaceCenter = {
    connected: () => true,
    disconnect: vi.fn(),
    send: () => true,
    request(packet, reply) {
      if (packet.type === "surface_list") {
        reply({ type: "surface_list", surfaces: [activePhone] });
        return true;
      }
      if (packet.type === "surface_snapshot") {
        expect(pendingReply).toBeUndefined();
        snapshots++;
        pendingReply = reply;
        return true;
      }
      return false;
    },
    subscribe(listener) {
      receiveCenter = listener;
      return () => {
        receiveCenter = undefined;
      };
    },
  };

  const deliverFrame = () => {
    const reply = pendingReply;
    pendingReply = undefined;
    seq++;
    act(() => {
      reply?.({
        type: "surface_frame",
        hostId: activePhone.hostId,
        geometryEpoch: 1,
        data: btoa("x"),
        meta: {
          surfaceId: activePhone.id,
          seq,
          timestamp: Date.now(),
          mime: "image/jpeg",
          width: 360,
          height: 640,
          tier: "server",
          bytes: 1,
        },
      });
    });
  };

  const transport = createSurfaceTransport({ center, localNode: null });
  render(
    <LiveViewport
      surface={activePhone}
      transport={transport}
      workspaceId="ws-1"
      canControl
      defaultOpen
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });

  // Initial snapshot comes from transport.advertise("server").
  expect(snapshots).toBe(1);
  act(() => {
    vi.advanceTimersByTime(400);
  });
  expect(snapshots).toBe(1);
  deliverFrame();

  // The initial estimate of 250ms and measured 400ms give a 295ms estimate.
  act(() => {
    vi.advanceTimersByTime(146);
  });
  expect(snapshots).toBe(1);
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(snapshots).toBe(2);

  // A slower snapshot still has only one request in flight.
  act(() => {
    vi.advanceTimersByTime(1600);
  });
  expect(snapshots).toBe(2);

  deliverFrame();

  // A human input asks for the next snapshot immediately.
  fireEvent.click(screen.getByRole("button", { name: "Take control" }));
  act(() => {
    receiveCenter?.({
      type: "surface_state",
      geometryEpoch: 1,
      surface: { ...activePhone, controlMode: "human", lease: makeLease() },
    });
  });
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  act(() => {
    vi.advanceTimersByTime(0);
  });
  expect(snapshots).toBe(3);
  act(() => {
    vi.advanceTimersByTime(100);
  });
  deliverFrame();
  act(() => {
    vi.advanceTimersByTime(126);
  });
  expect(snapshots).toBe(3);
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(snapshots).toBe(4);

  // Hiding the page stops polling immediately.
  visibility = "hidden";
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  deliverFrame();
  act(() => {
    vi.advanceTimersByTime(10_000);
  });
  expect(snapshots).toBe(4);
});

async function desktopViewport(state: "metadata" | "mismatch" | "decoded") {
  vi.useFakeTimers();
  const surface: SurfaceInfo = { ...phone, kind: "desktop", title: "Screen", stream: "video" };
  const send = vi.fn<SurfaceCenter["send"]>(() => true);
  let notify!: Parameters<SurfaceCenter["subscribe"]>[0];
  const center: SurfaceCenter = {
    connected: () => true,
    disconnect: vi.fn(),
    send,
    subscribe(listener) {
      notify = listener;
      return () => {};
    },
    request: (packet) => packet.type === "surface_snapshot" && send(packet),
  };
  const close = vi.fn();
  const closeRelay = vi.fn();
  const connectPeer = vi.fn<ConnectSurfacePeer>((_target, _receive, _lost, _signal, options) => {
    if (options?.route === "relay") return Promise.resolve({ route: "relay", close: closeRelay });
    const stream = new FakeMediaStream();
    stream.addTrack(new FakeTrack("v1", "video"));
    return Promise.resolve({
      route: "direct",
      media: stream as unknown as MediaStream,
      close,
    });
  });
  const transport = createSurfaceTransport({ center, connectPeer, localNode: null });
  const view = render(
    <LiveViewport surface={surface} transport={transport} defaultOpen canControl />,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  const video = view.container.querySelector("video")!;
  Object.defineProperties(video, {
    readyState: { value: state === "metadata" ? 1 : 2 },
    videoWidth: { configurable: true, value: state === "mismatch" ? 960 : 540 },
    videoHeight: { value: 960 },
  });
  fireEvent.loadedMetadata(video);
  if (state !== "metadata") fireEvent.loadedData(video);
  return { surface, notify, video, send, close, closeRelay, connectPeer };
}

it.each(["rotation", "resize"])(
  "recovers when desktop %s leaves the old video incompatible",
  async (state) => {
    const { surface, notify, video, send, close, connectPeer } = await desktopViewport("decoded");
    if (state === "rotation") {
      act(() =>
        notify({
          type: "surface_state",
          surface: { ...surface, width: 1920, height: 1080, geometryEpoch: 1 },
          geometryEpoch: 1,
        }),
      );
    } else {
      Object.defineProperty(video, "videoWidth", { value: 960 });
      fireEvent.resize(video);
    }
    expect(screen.getByText("Waiting for a frame")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(VIDEO_STALL_MS - 1));
    expect(close).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(close).toHaveBeenCalledOnce();
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: "surface_snapshot" }));
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(connectPeer.mock.calls.map((call) => call[4]?.route)).toEqual([
      "direct",
      "relay",
      "direct",
      "relay",
    ]);
  },
);

it.each(["recovered", "denied"])("cancels desktop mismatch recovery when %s", async (state) => {
  const { surface, notify, video, send, close, connectPeer } = await desktopViewport("decoded");
  Object.defineProperty(video, "videoWidth", { value: 960 });
  fireEvent.resize(video);
  expect(screen.getByText("Waiting for a frame")).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(VIDEO_STALL_MS - 1));
  if (state === "recovered") {
    Object.defineProperty(video, "videoWidth", { value: 540 });
    fireEvent.resize(video);
    expect(screen.queryByText("Waiting for a frame")).toBeNull();
  } else {
    act(() =>
      notify({
        type: "surface_error",
        operation: "surface_watch",
        requestId: send.mock.calls
          .map(([packet]) => packet)
          .find((packet) => packet.type === "surface_watch")?.requestId,
        code: "denied",
        hostId: surface.hostId,
        surfaceId: surface.id,
      }),
    );
  }
  await act(() => vi.advanceTimersByTimeAsync(130_000));
  expect(connectPeer.mock.calls.map((call) => call[4]?.route)).toEqual(["direct", "relay"]);
  expect(close).toHaveBeenCalledTimes(state === "denied" ? 1 : 0);
  expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "surface_snapshot" }));
});

it("does not poll viewport snapshots while live WebRTC video is playing", async () => {
  const { send } = await desktopViewport("decoded");
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "surface_snapshot" }));
});

it.each(["metadata", "mismatch", "decoded"] as const)(
  "gates desktop recovery on a displayable frame, including 130s of %s",
  async (state) => {
    const { close, closeRelay, send, connectPeer } = await desktopViewport(state);
    expect(connectPeer.mock.calls.map((call) => call[4]?.route)).toEqual(["direct", "relay"]);
    if (state !== "decoded") expect(send).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(130_000));
    if (state === "decoded") {
      expect(close).not.toHaveBeenCalled();
      expect(closeRelay).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: "surface_watch", tier: "direct" }),
      );
      act(() => connectPeer.mock.calls[0][2]());
    } else {
      expect(close).toHaveBeenCalledTimes(1);
      expect(closeRelay).toHaveBeenCalledOnce();
      expect(connectPeer).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "surface_watch", tier: "server" }),
      );
    }
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: "surface_snapshot" }));
  },
);

it("accepts H.264 16px macroblock-aligned WebRTC video frames for Take control while still rejecting rotations", async () => {
  let receiveCenter: ((packet: unknown) => void) | undefined;
  let onMedia: ((stream: MediaStream | null) => void) | undefined;
  const peerInputs: object[] = [];
  const tallPhone: SurfaceInfo = { ...phone, width: 1080, height: 2340, geometryEpoch: 1 };

  const center: SurfaceCenter = {
    connected: () => true,
    disconnect: vi.fn(),
    send: () => true,
    request(packet, reply) {
      if (packet.type === "surface_list") {
        reply({ type: "surface_list", surfaces: [tallPhone] });
        return true;
      }
      return false;
    },
    subscribe(listener) {
      receiveCenter = listener;
      return () => {
        receiveCenter = undefined;
      };
    },
  };

  const connectPeer: ConnectSurfacePeer = () =>
    Promise.resolve({
      route: "relay",
      onMedia(listener) {
        onMedia = listener;
        return () => {
          onMedia = undefined;
        };
      },
      sendInput(packet) {
        peerInputs.push(packet);
        return true;
      },
      close() {},
    });

  const transport = createSurfaceTransport({ center, connectPeer, localNode: null });
  const view = render(
    <LiveViewport
      surface={tallPhone}
      transport={transport}
      workspaceId="ws-1"
      canControl
      defaultOpen
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });

  const stream = new FakeMediaStream();
  stream.addTrack(new FakeTrack("v1", "video"));
  act(() => {
    onMedia?.(stream as unknown as MediaStream);
  });

  // 1080x2340 scaled to 1280 long side is 590x1280; hardware H.264 aligns width to 576x1280.
  const video = view.container.querySelector("video")!;
  Object.defineProperty(video, "readyState", { configurable: true, value: 4 });
  Object.defineProperty(video, "videoWidth", { configurable: true, value: 576 });
  Object.defineProperty(video, "videoHeight", { configurable: true, value: 1280 });
  fireEvent.loadedMetadata(video);

  fireEvent.click(screen.getByRole("button", { name: "Take control" }));
  act(() => {
    receiveCenter?.({
      type: "surface_state",
      geometryEpoch: 1,
      surface: { ...tallPhone, controlMode: "human", lease: makeLease() },
    });
  });

  const stage = screen.getByRole("group", { name: "Android screen" });
  expect(stage.getAttribute("data-interactive")).toBe("true");
  expect(screen.queryByText("Waiting for layout confirmation")).toBeNull();
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 288,
    bottom: 640,
    width: 288,
    height: 640,
    toJSON: () => ({}),
  });
  tap(stage, 144, 320, 1);
  expect(peerInputs).toHaveLength(1);
  expect(peerInputs[0]).toMatchObject({ input: { type: "click", x: 540, y: 1170 } });

  // An actual rotation mismatch (landscape 1280x576 vs portrait 1080x2340) is still blocked.
  Object.defineProperty(video, "videoWidth", { configurable: true, value: 1280 });
  Object.defineProperty(video, "videoHeight", { configurable: true, value: 576 });
  fireEvent.resize(video);
  expect(stage.getAttribute("data-interactive")).toBeNull();
  tap(stage, 144, 320, 2);
  expect(peerInputs).toHaveLength(1);
});
