import type { DeviceLink } from "agent-team-wire/transport/device-pool";
import {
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
    const exchange = async (message: VideoSignal) => {
      signal.throwIfAborted();
      const { offset, data } = videoBlock(message);
      const reply = await channel.exchange(offset, data, true);
      signal.throwIfAborted();
      return readVideoSignal(reply);
    };
    const offer = await exchange({ type: "start" });
    if (offer.type !== "offer") throw Error("Missing desktop video offer");
    const driver = await this.getDriver(signal);
    const route = link.peer.route;
    const { width: w, height: h } = driver.size;
    const relay = route === "relay";
    const scale = Math.min(
      1,
      (relay ? 960 : 1920) / Math.max(w, h),
      (relay ? 540 : 1080) / Math.min(w, h),
    );
    const even = (n: number) => Math.max(2, Math.floor(n * scale) & ~1);
    const sdp = await driver.negotiate(
      ++sequence,
      {
        route,
        servers: link.servers,
        sdp: offer.sdp,
        width: even(w),
        height: even(h),
        fps: relay ? 15 : 30,
      },
      signal,
    );
    if ((await exchange({ type: "answer", sdp })).type !== "ready")
      throw Error("Desktop video rejected");
  }
}
