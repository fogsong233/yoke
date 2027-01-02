import { VIDEO_STALL_MS } from "yoke-wire/kernel/bindings";
import {
  DesktopHandshake,
  readVideoSignal,
  videoBlock,
  desktopSignalOffset,
} from "yoke-wire/transport/desktop-video";
import type { Respond } from "yoke-wire/transport/multiplex";
import { LinkLost } from "yoke-wire/transport/route";

function gathering(pc: RTCPeerConnection) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const config = pc.getConfiguration?.();
    const relay = config?.iceTransportPolicy === "relay";
    const hasServers = (config?.iceServers?.length ?? 0) > 0;
    const candidatePattern = relay
      ? /^a=candidate:.* typ relay\b/m
      : hasServers
        ? /^a=candidate:.* typ srflx\b/m
        : /^a=candidate:.* typ host\b/m;
    const settleMs = relay || hasServers ? 80 : 40;
    // STUN can stay pending after local routes are usable. Settle quickly
    // once the preferred candidate type arrives while the exchange is alive.
    let settle: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => finish(true), relay ? 4000 : 1300);
    function finish(ok: boolean) {
      clearTimeout(timer);
      clearTimeout(settle);
      pc.removeEventListener("icecandidate", check);
      pc.removeEventListener("icegatheringstatechange", check);
      pc.removeEventListener("signalingstatechange", check);
      if (ok) resolve();
      else reject(new LinkLost());
    }
    function check() {
      if (pc.signalingState === "closed") finish(false);
      else if (pc.iceGatheringState === "complete") finish(true);
      else if (!settle && candidatePattern.test(pc.localDescription?.sdp ?? ""))
        settle = setTimeout(() => finish(true), settleMs);
    }
    pc.addEventListener("icecandidate", check);
    pc.addEventListener("icegatheringstatechange", check);
    pc.addEventListener("signalingstatechange", check);
    check();
  });
}

function validatedOfferSdp(pc: RTCPeerConnection) {
  const sdp = pc.localDescription?.sdp;
  if (!sdp || !/^a=candidate:/m.test(sdp)) throw new LinkLost();
  if (
    pc.getConfiguration().iceTransportPolicy === "relay" &&
    !/^a=candidate:.* typ relay\b/m.test(sdp)
  )
    throw new LinkLost();
  return sdp;
}

export async function prepareDesktopOffer(pc: RTCPeerConnection): Promise<string> {
  if (!pc.localDescription) {
    pc.addTransceiver("video", { direction: "recvonly" });
    await pc.setLocalDescription(await pc.createOffer());
  }
  await gathering(pc);
  return validatedOfferSdp(pc);
}

export function desktopReceiver(
  pc: RTCPeerConnection,
  receive: Respond,
  preOffer?: Promise<string>,
): Respond {
  const handshake = new DesktopHandshake();
  return async (block) => {
    if (block.offset !== desktopSignalOffset) return receive(block);
    const message = handshake.accept(readVideoSignal(block));
    if (message.type === "start" && (preOffer || !pc.localDescription)) {
      const sdp = await (preOffer ?? prepareDesktopOffer(pc));
      return videoBlock(handshake.accept({ type: "offer", sdp }));
    }
    if (message.type === "answer" && pc.signalingState === "have-local-offer") {
      await pc.setRemoteDescription({ type: "answer", sdp: message.sdp });
      return videoBlock(handshake.accept({ type: "ready" }));
    }
    throw new LinkLost();
  };
}

type VideoStatus = "failed" | "disconnected" | "connected" | "muted";
export type ObserveVideo = (report: (status: VideoStatus) => void, signal: AbortSignal) => void;

export function observeVideo(pc: RTCPeerConnection): ObserveVideo {
  return (report, signal) => {
    const options = { signal };
    function changed() {
      const state = pc.connectionState;
      if (state === "failed" || state === "closed") report("failed");
      else if (state === "disconnected" || state === "connected") report(state);
    }
    pc.addEventListener("connectionstatechange", changed, options);
    pc.addEventListener(
      "track",
      ({ track }) => {
        track.addEventListener("ended", () => report("failed"), options);
        track.addEventListener("mute", () => report("muted"), options);
      },
      options,
    );
    changed();
  };
}

export function probeVideoFrame(
  stream: MediaStream,
  signal: AbortSignal,
  received: (width: number, height: number) => boolean,
) {
  if (signal.aborted) return;
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  const stop = () => {
    signal.removeEventListener("abort", stop);
    video.removeEventListener("loadeddata", check);
    video.removeEventListener("resize", check);
    video.srcObject = null;
  };
  function check() {
    if (
      video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      received(video.videoWidth, video.videoHeight)
    )
      stop();
  }
  signal.addEventListener("abort", stop, { once: true });
  video.addEventListener("loadeddata", check);
  video.addEventListener("resize", check);
  video.srcObject = stream;
  void video.play().catch(() => {});
}

export function videoStats(pc: RTCPeerConnection, report: (rttMs: number, fps: number) => void) {
  let closed = false;
  let timer: ReturnType<typeof setTimeout>;
  let previous: { count: number; at: number } | undefined;
  async function sample() {
    try {
      const stats = await pc.getStats();
      if (closed) return;
      let rtt: number | undefined;
      let fps: number | undefined;
      stats.forEach((item: RTCStats) => {
        if (item.type === "candidate-pair") {
          const pair = item as RTCIceCandidatePairStats;
          if (pair.nominated && pair.state === "succeeded") rtt = pair.currentRoundTripTime;
        }
        if (item.type !== "inbound-rtp") return;
        const inbound = item as RTCInboundRtpStreamStats;
        if (inbound.kind !== "video" || inbound.framesDecoded === undefined) return;
        const next = { count: inbound.framesDecoded, at: inbound.timestamp };
        if (previous && next.at > previous.at && next.count >= previous.count)
          fps = ((next.count - previous.count) * 1000) / (next.at - previous.at);
        previous = next;
      });
      if (rtt !== undefined && fps !== undefined) report(Math.round(rtt * 1000), Math.round(fps));
    } finally {
      if (!closed) timer = setTimeout(() => void sample().catch(() => {}), 1000);
    }
  }
  void sample().catch(() => {});
  return () => {
    closed = true;
    clearTimeout(timer);
  };
}

export function monitorVideo(
  observe: ObserveVideo | undefined,
  lost: (reason: "media" | "mismatch") => void,
) {
  const listeners = new AbortController();
  // The approved portal picker and encoder startup can precede any track.
  const startup = setTimeout(fail, 100_000);
  let outage: ReturnType<typeof setTimeout> | undefined;
  let muted: ReturnType<typeof setTimeout> | undefined;
  let mismatch: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    clearTimeout(startup);
    clearTimeout(outage);
    clearTimeout(muted);
    clearTimeout(mismatch);
    listeners.abort();
  }
  function fail() {
    if (listeners.signal.aborted) return;
    stop();
    lost(mismatch === undefined ? "media" : "mismatch");
  }
  function decoded() {
    clearTimeout(startup);
    clearTimeout(muted);
    muted = undefined;
    clearMismatch();
  }
  function clearMismatch() {
    clearTimeout(mismatch);
    mismatch = undefined;
  }
  function invalidated() {
    if (!listeners.signal.aborted) mismatch ??= setTimeout(fail, VIDEO_STALL_MS);
  }
  observe?.((status) => {
    switch (status) {
      case "failed":
        fail();
        break;
      case "muted":
        muted ??= setTimeout(fail, VIDEO_STALL_MS);
        break;
      case "disconnected":
        outage ??= setTimeout(fail, VIDEO_STALL_MS);
        break;
      case "connected":
        clearTimeout(outage);
        outage = undefined;
        break;
    }
  }, listeners.signal);
  return { stop, decoded, invalidated, clearMismatch };
}
