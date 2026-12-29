import { VideoHandshake } from "../kernel/machines";
import * as K from "../kernel/bindings";
import { kernel } from "../kernel/runtime";
import type { Block } from "./peer";
import { LinkLost } from "./route";

// The video handshake is carried by a confirmed surface channel. The peer can
// neither choose the route nor supply its own ICE server configuration.
export const desktopSignalOffset = K.VIDEO_SIGNAL_OFFSET;
const signalEvent = {
  start: K.VIDEO_START,
  offer: K.VIDEO_OFFER,
  answer: K.VIDEO_ANSWER,
  ready: K.VIDEO_READY,
};
export class DesktopHandshake {
  private readonly state = new VideoHandshake();

  accept(signal: VideoSignal) {
    if (this.state.step(signalEvent[signal.type]) === K.VIDEO_INVALID) throw new LinkLost();
    return signal;
  }
}

export type VideoSignal = { type: "start" | "ready" } | { type: "offer" | "answer"; sdp: string };

function signal(raw: unknown): VideoSignal {
  if (!raw || typeof raw !== "object" || !("type" in raw)) throw new LinkLost();
  const { type } = raw;
  if ((type === "start" || type === "ready") && Object.keys(raw).length === 1) return { type };
  if (
    (type === "offer" || type === "answer") &&
    Object.keys(raw).length === 2 &&
    "sdp" in raw &&
    typeof raw.sdp === "string"
  ) {
    const { sdp } = raw;
    const lines = sdp.split(/\r\n|\r|\n/);
    const sections = lines.filter((line) => line.startsWith("m="));
    if (
      kernel().desktopDescription(
        Number(type === "answer"),
        sdp.length,
        Number(lines[0] === "v=0"),
        sections.length,
        Number(/^m=video [1-9]\d* UDP\/TLS\/RTP\/SAVPF [\d ]+$/.test(sections[0] ?? "")),
        lines.filter((line) => line === "a=recvonly").length,
        lines.filter((line) => line === "a=sendonly").length,
      ) === 1
    )
      return { type, sdp };
  }
  throw new LinkLost();
}

export function videoBlock(value: VideoSignal): Block {
  return {
    offset: desktopSignalOffset,
    data: new TextEncoder().encode(JSON.stringify(signal(value))),
  };
}
export function readVideoSignal(block: Block) {
  if (block.offset !== desktopSignalOffset || block.tag || block.data.length > K.VIDEO_SIGNAL_LIMIT)
    throw new LinkLost();
  return signal(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(block.data)));
}
