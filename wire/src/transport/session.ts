import { Peer, type Block, type RtcFactory } from "./peer";
import { LinkLost, type Route } from "./route";
import type { SignalCommand, SignalReply } from "./signal";
import { setupTime } from "./pool";
import { LEGACY_RELAY_GRANTS } from "../kernel/bindings";

export class PeerSession {
  private paths = new Map<Route, Peer>();
  private offers = 0;
  private grants = 0;
  private sender = false;
  private closed = false;

  constructor(
    private readonly factory: () => Promise<RtcFactory>,
    private readonly respond: (msg: Block) => Promise<Block>,
  ) {}

  close() {
    this.closed = true;
    for (const peer of this.paths.values()) peer.close();
    this.paths.clear();
  }

  exchange(route: Route, offset: number, data: Uint8Array) {
    const peer = this.paths.get(route);
    if (!peer || !this.sender) throw new LinkLost();
    return peer.exchange(offset, data);
  }

  async command(q: SignalCommand): Promise<SignalReply> {
    if (this.closed) return { op: "lost" };
    if (q.op === "authorizeRelay") {
      if (++this.grants > LEGACY_RELAY_GRANTS || this.sender)
        throw Error("Too many peer negotiations");
      return { op: "ok" };
    }
    let peer = this.paths.get(q.route);
    if (q.op === "drop") {
      peer?.close();
      this.paths.delete(q.route);
      return { op: "ok" };
    }
    if (q.op === "offer" || q.op === "answer") {
      const sender = q.op === "answer";
      if ((this.offers && this.sender !== sender) || ++this.offers > 6)
        throw Error("Invalid peer negotiation");
      this.sender = sender;
      const factory = await this.factory();
      if (this.closed || this.paths.get(q.route) !== peer) return { op: "lost" };
      peer?.close();
      peer = new Peer(factory, q.route, q.servers, sender ? undefined : this.respond);
      this.paths.set(q.route, peer);
      try {
        const sdp = await peer.describe(q.op === "answer" ? q.sdp : undefined);
        if (this.paths.get(q.route) !== peer) return { op: "lost" };
        const opening = peer;
        void opening.ready(setupTime).catch(() => {
          if (this.paths.get(q.route) === opening) this.paths.delete(q.route);
          opening.close();
        });
        return { op: "description", sdp };
      } catch {
        peer.close();
        if (this.paths.get(q.route) === peer) this.paths.delete(q.route);
        return { op: "lost" };
      }
    }
    if (!peer) return { op: "lost" };
    try {
      if (q.op === "accept" && !this.sender) {
        await peer.accept(q.sdp);
        return { op: "ok" };
      }
      if (q.op === "probe" && this.sender) return { op: "probe", ...(await peer.probe()) };
      throw Error("Unexpected peer command");
    } catch (error) {
      if (error instanceof LinkLost) return { op: "lost" };
      throw error;
    }
  }
}
