import { Peer, type RtcFactory } from "./peer";
import { AdaptivePath, LinkLost, type Route } from "./route";
import type { Negotiation, Negotiated } from "./signal";

export function connectClient(
  factory: RtcFactory,
  id: string,
  signal: AbortSignal,
  request: (message: Negotiation) => Promise<Negotiated>,
  changed?: (route: Route) => void,
  dialing?: (route: Route) => void,
) {
  const pending = new Set<Peer>();
  let closed = false;
  let connected = false;
  function check() {
    signal.throwIfAborted();
    if (closed) throw new LinkLost();
  }
  const path = new AdaptivePath(
    async (route) => {
      check();
      if (!connected) dialing?.(route);
      const offer = await request({ op: "offer", route, id });
      check();
      if (offer.op !== "offer") throw Error("Invalid peer offer");
      const peer = new Peer(factory, route, offer.servers);
      pending.add(peer);
      try {
        const sdp = await peer.describe(offer.sdp);
        check();
        const reply = await request({ op: "accept", route, id, sdp });
        if (reply.op !== "accept") throw Error("Invalid peer answer");
        await peer.ready();
        return peer;
      } catch (error) {
        peer.close();
        throw error;
      } finally {
        pending.delete(peer);
      }
    },
    (route) => {
      connected = true;
      changed?.(route);
    },
  );
  function close() {
    closed = true;
    signal.removeEventListener("abort", close);
    path.close();
    for (const peer of pending) peer.close();
    pending.clear();
  }
  signal.addEventListener("abort", close, { once: true });
  return {
    close,
    exchange(offset: number, data?: Uint8Array, expectedBytes = data?.length ?? 0) {
      return path.run(expectedBytes, (p) => p.exchange(offset, data));
    },
  };
}
