import type { RtcFactory } from "agent-team-wire/transport/peer";

export async function nodeRtc(): Promise<RtcFactory> {
  const { RTCPeerConnection } = (await import("@roamhq/wrtc")).default as unknown as {
    RTCPeerConnection: new (config: Parameters<RtcFactory>[0]) => ReturnType<RtcFactory>;
  };
  if (typeof RTCPeerConnection !== "function") throw Error("WebRTC unavailable");
  return (options) => new RTCPeerConnection(options);
}
