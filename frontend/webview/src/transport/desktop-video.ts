import { VIDEO_STALL_MS } from "agent-team-wire/kernel/bindings";
import {
  DesktopHandshake,
  readVideoSignal,
  videoBlock,
  desktopSignalOffset,
} from "agent-team-wire/transport/desktop-video";
import type { Respond } from "agent-team-wire/transport/multiplex";
import { LinkLost } from "agent-team-wire/transport/route";

function gathering(pc: RTCPeerConnection) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    // STUN can stay pending after local routes are usable. Like RtcLink,
    // send the gathered candidates while the control exchange is alive.
    const timer = setTimeout(
      () => finish(true),
      pc.getConfiguration().iceTransportPolicy === "relay" ? 4000 : 1300,
    );
    function finish(ok: boolean) {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", check);
      pc.removeEventListener("signalingstatechange", check);
      if (ok) resolve();
      else reject(new LinkLost());
    }
    function check() {
      if (pc.signalingState === "closed") finish(false);
      else if (pc.iceGatheringState === "complete") finish(true);
    }
    pc.addEventListener("icegatheringstatechange", check);
    pc.addEventListener("signalingstatechange", check);
    check();
  });
}

function localOffer(pc: RTCPeerConnection, handshake: DesktopHandshake) {
  const sdp = pc.localDescription?.sdp;
  if (!sdp || !/^a=candidate:/m.test(sdp)) throw new LinkLost();
  if (
    pc.getConfiguration().iceTransportPolicy === "relay" &&
    !/^a=candidate:.* typ relay\b/m.test(sdp)
  )
    throw new LinkLost();
  return videoBlock(handshake.accept({ type: "offer", sdp }));
}

export function desktopReceiver(pc: RTCPeerConnection, receive: Respond): Respond {
  const handshake = new DesktopHandshake();
  return async (block) => {
    if (block.offset !== desktopSignalOffset) return receive(block);
    const message = handshake.accept(readVideoSignal(block));
    if (message.type === "start" && !pc.localDescription) {
      pc.addTransceiver("video", { direction: "recvonly" });
      await pc.setLocalDescription(await pc.createOffer());
      await gathering(pc);
      return localOffer(pc, handshake);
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
