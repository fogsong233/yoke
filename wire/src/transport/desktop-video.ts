import type { Block } from "./peer";
import { LinkLost } from "./route";

// The video handshake is carried by a confirmed surface channel. The peer can
// neither choose the route nor supply its own ICE server configuration.
export const desktopSignalOffset = 1;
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
    const sections = sdp.match(/^m=.*$/gm);
    if (
      sdp.length <= 65536 &&
      sdp.startsWith("v=0") &&
      sections?.length === 1 &&
      /^m=video \d+ UDP\/TLS\/RTP\/SAVPF [\d ]+$/.test(sections[0].trim())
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
  if (block.offset !== desktopSignalOffset || block.tag || block.data.length > 96 * 1024)
    throw new LinkLost();
  return signal(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(block.data)));
}
