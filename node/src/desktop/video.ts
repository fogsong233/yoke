import type { DeviceLink } from "yoke-wire/transport/device-pool";
import {
  DesktopHandshake,
  readVideoSignal,
  videoBlock,
  type VideoSignal,
} from "yoke-wire/transport/desktop-video";
import type { BlockChannel } from "yoke-wire/transport/peer";
import type { DesktopDriver } from "./driver";

const STREAM_BOUNDS = {
  direct: { maxEdge: 2560, fps: 60 },
  relay: { maxEdge: 1600, fps: 60 },
} as const;

export function fitStreamDimensions(width: number, height: number, maxEdge: number) {
  const longEdge = Math.max(width, height);
  if (longEdge <= maxEdge) {
    return {
      width: Math.max(2, width & ~1),
      height: Math.max(2, height & ~1),
    };
  }
  const scale = maxEdge / longEdge;
  return {
    width: Math.max(2, Math.round((width * scale) / 2) * 2),
    height: Math.max(2, Math.round((height * scale) / 2) * 2),
  };
}

let sequence = 0;
export class DesktopVideo {
  constructor(private readonly getDriver: (signal: AbortSignal) => Promise<DesktopDriver>) {}

  async start(link: DeviceLink, channel: Pick<BlockChannel, "exchange">, signal: AbortSignal) {
    const handshake = new DesktopHandshake();
    const exchange = async (message: VideoSignal) => {
      signal.throwIfAborted();
      const { offset, data } = videoBlock(handshake.accept(message));
      const reply = await channel.exchange(offset, data, true);
      signal.throwIfAborted();
      return handshake.accept(readVideoSignal(reply));
    };
    const offer = await exchange({ type: "start" });
    if (offer.type !== "offer") throw Error("Missing desktop video offer");
    const driver = await this.getDriver(signal);
    const route = link.peer.route;
    const bounds = STREAM_BOUNDS[route];
    const { width, height } = fitStreamDimensions(
      driver.size.width,
      driver.size.height,
      bounds.maxEdge,
    );
    const sdp = await driver.negotiate(
      ++sequence,
      {
        route,
        servers: link.servers,
        sdp: offer.sdp,
        width,
        height,
        fps: bounds.fps,
      },
      signal,
    );
    if ((await exchange({ type: "answer", sdp })).type !== "ready")
      throw Error("Desktop video rejected");
  }
}
