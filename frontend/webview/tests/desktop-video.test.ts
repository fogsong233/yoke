import { afterEach, expect, it, vi } from "vitest";
import { VIDEO_STALL_MS } from "agent-team-wire/kernel/bindings";
import { readVideoSignal, videoBlock } from "agent-team-wire/transport/desktop-video";
import type { Block } from "agent-team-wire/transport/peer";
import { desktopReceiver, monitorVideo, observeVideo } from "../src/transport/desktop-video";

afterEach(() => {
  vi.useRealTimers();
});

function connection() {
  const track = Object.assign(new EventTarget(), { kind: "video", muted: false });
  const sdp =
    "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\na=candidate:1 1 UDP 1 127.0.0.1 5000 typ host\r\n";
  const pc = Object.assign(new EventTarget(), {
    getConfiguration: () => ({ iceTransportPolicy: "all" }),
    connectionState: "new",
    iceGatheringState: "complete",
    signalingState: "stable",
    addTransceiver: vi.fn(),
    getReceivers: () => [{ track }],
    createOffer: () => Promise.resolve({ type: "offer", sdp }),
    localDescription: null as RTCSessionDescriptionInit | null,
    setLocalDescription(desc: RTCSessionDescriptionInit) {
      this.localDescription = desc;
      this.signalingState = "have-local-offer";
      return Promise.resolve();
    },
    setRemoteDescription() {
      this.signalingState = "stable";
      return Promise.resolve();
    },
  });
  return { pc, track, sdp, receiver: pc as unknown as RTCPeerConnection };
}

it("keeps input separate and negotiates exactly one receive-only video track", async () => {
  const { pc, receiver, sdp } = connection();
  const control = vi.fn((block: Block) => Promise.resolve(block));
  const receive = desktopReceiver(receiver, control);
  const packet = { offset: 0, data: new Uint8Array([3]) };
  expect(await receive(packet)).toBe(packet);
  const answer = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\n";
  expect(() => videoBlock({ type: "answer", sdp })).toThrow();
  await expect(receive(videoBlock({ type: "answer", sdp: answer }))).rejects.toThrow();
  const offer = readVideoSignal(await receive(videoBlock({ type: "start" })));
  expect(offer).toEqual({ type: "offer", sdp });
  expect(pc.addTransceiver).toHaveBeenCalledWith("video", { direction: "recvonly" });
  expect(readVideoSignal(await receive(videoBlock({ type: "answer", sdp: answer })))).toEqual({
    type: "ready",
  });
  await expect(receive(videoBlock({ type: "start" }))).rejects.toThrow();
  expect(control).toHaveBeenCalledTimes(1);
});

it("allows a short outage but tears down stalled media exactly once", () => {
  vi.useFakeTimers();
  const { receiver, track, pc } = connection();
  const lost = vi.fn();
  const monitor = monitorVideo(observeVideo(receiver), lost);
  pc.dispatchEvent(Object.assign(new Event("track"), { track }));
  track.dispatchEvent(new Event("mute"));
  vi.advanceTimersByTime(6300);
  track.dispatchEvent(new Event("unmute"));
  monitor.decoded();
  vi.advanceTimersByTime(100000);
  expect(lost).not.toHaveBeenCalled();
  pc.connectionState = "disconnected";
  pc.dispatchEvent(new Event("connectionstatechange"));
  vi.advanceTimersByTime(6600);
  track.dispatchEvent(new Event("ended"));
  expect(lost).toHaveBeenCalledTimes(1);
});

it("reports a persistent layout mismatch once without extending its deadline", () => {
  vi.useFakeTimers();
  const lost = vi.fn();
  const monitor = monitorVideo(undefined, lost);
  monitor.decoded();
  monitor.invalidated();
  vi.advanceTimersByTime(VIDEO_STALL_MS - 1);
  monitor.invalidated();
  expect(lost).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(lost).toHaveBeenCalledWith("mismatch");
  vi.runAllTimers();
  expect(lost).toHaveBeenCalledOnce();
});

it.each(["startup", "muted"] as const)(
  "keeps the %s deadline when a mismatched viewer leaves",
  (phase) => {
    vi.useFakeTimers();
    const { receiver, track, pc } = connection();
    const lost = vi.fn();
    const monitor = monitorVideo(observeVideo(receiver), lost);
    if (phase === "muted") {
      monitor.decoded();
      pc.dispatchEvent(Object.assign(new Event("track"), { track }));
      track.dispatchEvent(new Event("mute"));
    }
    monitor.invalidated();
    monitor.clearMismatch();
    const deadline = phase === "muted" ? VIDEO_STALL_MS : 100_000;
    vi.advanceTimersByTime(deadline - 1);
    expect(lost).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(lost).toHaveBeenCalledWith("media");
    expect(lost).toHaveBeenCalledOnce();
  },
);

it("keeps the first frame deadline through live track, unmute and ICE connected events", () => {
  vi.useFakeTimers();
  const { receiver, track, pc } = connection();
  const lost = vi.fn();
  monitorVideo(observeVideo(receiver), lost);
  pc.dispatchEvent(Object.assign(new Event("track"), { track }));
  track.dispatchEvent(new Event("unmute"));
  pc.connectionState = "connected";
  pc.dispatchEvent(new Event("connectionstatechange"));
  vi.advanceTimersByTime(130_000);
  expect(lost).toHaveBeenCalledTimes(1);
});

it("cancels startup and ignores late callbacks when a viewer leaves", () => {
  vi.useFakeTimers();
  const { receiver, pc } = connection();
  const lost = vi.fn();
  monitorVideo(observeVideo(receiver), lost).stop();
  pc.connectionState = "failed";
  pc.dispatchEvent(new Event("connectionstatechange"));
  vi.runAllTimers();
  expect(lost).not.toHaveBeenCalled();
});

it("can use gathered LAN candidates while a STUN server is still pending", async () => {
  vi.useFakeTimers();
  const { pc, receiver, sdp } = connection();
  pc.iceGatheringState = "gathering";
  const receive = desktopReceiver(receiver, (block) => Promise.resolve(block));
  const offer = receive(videoBlock({ type: "start" }));
  await vi.advanceTimersByTimeAsync(1350);
  expect(readVideoSignal(await offer)).toEqual({ type: "offer", sdp });
});

it("rejects a relay offer with only a host candidate", async () => {
  const { pc, receiver } = connection();
  pc.getConfiguration = () => ({ iceTransportPolicy: "relay" });
  const receive = desktopReceiver(receiver, (block) => Promise.resolve(block));
  await expect(receive(videoBlock({ type: "start" }))).rejects.toThrow();
});
