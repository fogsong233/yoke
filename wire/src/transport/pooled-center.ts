import { DevicePairs, type PooledPath } from "./pool";
import { peerId } from "./pooled-client";
import type { PoolCommand } from "./pool-signal";
import type { DeviceOwner } from "./peer-owner";
import { LinkLost } from "./route";
import { type IceProvider, peerLoss, signalReply } from "./signal";

type Side = {
  device: object;
  ice: IceProvider;
  pool: (owner: DeviceOwner, q: PoolCommand) => Promise<unknown>;
};
type Path = PooledPath & { link: string; owner: DeviceOwner };
const pairs = new DevicePairs<Path>();

export function hasReadyDevicePair(source: object, target: object) {
  return Boolean(pairs.readyPath(source, target)?.available);
}

export function acquireDevicePair(source: Side, target: Side) {
  return pairs.acquire(source.device, target.device, async (route, signal, checking) => {
    const link = peerId();
    const owner: DeviceOwner = { kind: "device", id: (peerId() + peerId()).replaceAll("-", "") };
    let available = true;
    async function send(peer: Side, q: PoolCommand) {
      signal.throwIfAborted();
      const result = signalReply.parse(await peer.pool(owner, q));
      signal.throwIfAborted();
      if (result.op === "lost") throw peerLoss(result);
      return result;
    }
    function close() {
      if (!available) return;
      available = false;
      const command = { op: "drop", link } as const;
      void Promise.allSettled([source.pool(owner, command), target.pool(owner, command)]);
    }
    try {
      const servers = await target.ice(route);
      signal.addEventListener("abort", close, { once: true });
      const offer = await send(target, { op: "offer", link, route, servers });
      if (offer.op !== "description") throw new LinkLost();
      const answer = await send(source, { op: "answer", link, route, servers, sdp: offer.sdp });
      if (answer.op !== "description") throw new LinkLost();
      checking();
      if ((await send(target, { op: "accept", link, sdp: answer.sdp })).op !== "ok")
        throw new LinkLost();
      return {
        link,
        owner,
        route,
        close,
        get available() {
          return available;
        },
      };
    } catch (error) {
      close();
      throw error;
    } finally {
      signal.removeEventListener("abort", close);
    }
  });
}
