import { AdaptivePath, LinkLost, type Path, type Route } from "./route";
import {
  signalReply,
  type IceProvider,
  type Negotiation,
  type Negotiated,
  type SignalCommand,
} from "./signal";

export interface Signaler {
  ice: IceProvider;
  command: (q: SignalCommand) => Promise<unknown>;
}

export class RelayDenied extends Error {
  constructor() {
    super("Relay unauthorized");
  }
}

async function send(peer: Signaler, q: SignalCommand, check?: () => void) {
  check?.();
  const reply = await peer.command(q);
  check?.();
  return signalReply.parse(reply);
}

export async function negotiate(
  peer: Signaler,
  q: Negotiation,
  check?: () => void,
): Promise<Negotiated> {
  if (q.op === "accept") {
    if ((await send(peer, q, check)).op !== "ok") throw new LinkLost();
    return { op: "accept" };
  }
  if (q.route === "relay") {
    const grant = await send(peer, { op: "authorizeRelay", id: q.id }, check);
    if (grant.op !== "ok") throw new RelayDenied();
  }
  check?.();
  const servers = await peer.ice(q.route);
  const offer = await send(peer, { ...q, servers }, check);
  if (offer.op !== "description") throw new LinkLost();
  return { op: "offer", sdp: offer.sdp, servers };
}

export function connectPeers(
  source: Signaler,
  target: Signaler,
  sourceId: string,
  targetId: string,
  check: () => void,
) {
  const closing = new Map<Route, Promise<unknown>>();
  return new AdaptivePath<Path>(async (route) => {
    await closing.get(route);
    check();
    const close = () => {
      closing.set(
        route,
        Promise.allSettled([
          source.command({ op: "drop", id: sourceId, route }),
          target.command({ op: "drop", id: targetId, route }),
        ]),
      );
    };
    try {
      const offer = await negotiate(target, { op: "offer", id: targetId, route }, check);
      if (offer.op !== "offer") throw new LinkLost();
      const answer = await send(
        source,
        {
          op: "answer",
          id: sourceId,
          route,
          servers: offer.servers,
          sdp: offer.sdp,
        },
        check,
      );
      if (answer.op !== "description") throw new LinkLost();
      await negotiate(target, { op: "accept", id: targetId, route, sdp: answer.sdp }, check);
      return {
        route,
        close,
        probe: async () => {
          const quality = await send(source, { op: "probe", id: sourceId, route }, check);
          if (quality.op !== "probe") throw new LinkLost();
          return quality;
        },
      };
    } catch (error) {
      close();
      throw error;
    }
  });
}
