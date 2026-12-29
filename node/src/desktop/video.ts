import type { DeviceLink } from "agent-team-wire/transport/device-pool";
import {
  DesktopHandshake,
  readVideoSignal,
  videoBlock,
  type VideoSignal,
} from "agent-team-wire/transport/desktop-video";
import type { BlockChannel } from "agent-team-wire/transport/peer";
import type { DesktopDriver } from "./driver";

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
    const { width, height } = driver.size;
    const sdp = await driver.negotiate(
      ++sequence,
      {
        route,
        servers: link.servers,
        sdp: offer.sdp,
        width,
        height,
        fps: route === "relay" ? 15 : 30,
      },
      signal,
    );
    if ((await exchange({ type: "answer", sdp })).type !== "ready")
      throw Error("Desktop video rejected");
  }
}
