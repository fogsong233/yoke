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

export function monitorVideo(pc: RTCPeerConnection, lost: () => void) {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let deadline: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    clearTimeout(deadline);
    listeners.abort();
  }
  function fail() {
    stop();
    lost();
  }
  function pending() {
    clearTimeout(deadline);
    deadline = setTimeout(fail, VIDEO_STALL_MS);
  }
  pc.addEventListener(
    "connectionstatechange",
    () => {
      if (pc.connectionState === "failed") fail();
      else if (pc.connectionState === "disconnected") pending();
      else if (
        pc.connectionState === "connected" &&
        pc.getReceivers().some((r) => r.track.kind === "video" && !r.track.muted)
      )
        clearTimeout(deadline);
    },
    options,
  );
  pc.addEventListener(
    "track",
    ({ track }) => {
      track.addEventListener("ended", fail, options);
      track.addEventListener("mute", pending, options);
      track.addEventListener("unmute", () => clearTimeout(deadline), options);
      if (!track.muted) clearTimeout(deadline);
    },
    options,
  );
  // ICE gathering, the approved portal picker and native encoder start-up
  // precede the first track. Reconnection has a much shorter grace period.
  deadline = setTimeout(fail, 100_000);
  return stop;
}
