import { PeerFailure } from "./route";
import { MultiplexPeer, type Respond } from "./multiplex";
import type { Block, BlockChannel, RtcFactory } from "./peer";
import { directIdle, peerTimer, relayIdle, setupTime } from "./pool";
import { LinkLost, type IceServer, type Route } from "./route";
import { validMediaSdp, validSdp } from "./peer-reply";
import type { PoolLinkCommand } from "./pool-signal";
import { sameOwner, type PeerOwner } from "./peer-owner";
import type { RtcResponse } from "../protocol/transfer";

export const leaseTime = 20_000;

export class ChannelLease {
  private timer?: ReturnType<typeof peerTimer>;
  private deadline = 0;
  private closed = false;
  private stop?: () => void;
  private readonly abort = () => this.close();
  private sender?: BlockChannel;
  private opening?: Promise<BlockChannel>;

  constructor(
    private ended: () => void,
    private signal: AbortSignal,
  ) {}

  attach(peer: MultiplexPeer, label: string, receive?: Respond) {
    this.signal.throwIfAborted();
    if (receive) {
      const bound = peer.listen(label, (request) => this.respond(request, receive), this.abort);
      this.stop = bound.close;
      this.opening = bound.ready;
    } else {
      this.sender = peer.open(label, this.abort);
      this.stop = () => this.sender?.close();
    }
    this.signal.addEventListener("abort", this.abort, { once: true });
    this.renew();
  }

  async ready() {
    await this.opening;
    this.check();
  }

  private async respond(block: Block, receive: Respond) {
    this.check();
    const response = await receive(block);
    this.check();
    return response;
  }

  private check() {
    this.signal.throwIfAborted();
    if (this.closed || Date.now() >= this.deadline) throw new LinkLost();
  }

  async send(offset: number, data: Uint8Array) {
    this.check();
    if (!this.sender) throw new LinkLost();
    const response = await this.sender.exchange(offset, data);
    this.check();
    return response;
  }

  async sendWindow(blocks: readonly Block[]) {
    this.check();
    if (!this.sender) throw new LinkLost();
    const replies = await this.sender.exchangeWindow(blocks);
    this.check();
    return replies;
  }

  renew() {
    this.signal.throwIfAborted();
    if (this.closed || (this.deadline && Date.now() >= this.deadline)) throw new LinkLost();
    clearTimeout(this.timer);
    this.deadline = Date.now() + leaseTime;
    this.timer = peerTimer(this.abort, leaseTime);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.signal.removeEventListener("abort", this.abort);
    this.stop?.();
    this.ended();
  }
}

export class DeviceLink {
  readonly peer: MultiplexPeer;
  media?: "av" | "video";
  videoSurface?: string;
  private readonly channels = new Map<string, { owner: object; lease: ChannelLease }>();
  private readonly streams = new Map<string, ReturnType<MultiplexPeer["listen"]>>();
  private timer?: ReturnType<typeof peerTimer>;

  constructor(
    factory: RtcFactory,
    route: Route,
    readonly servers: IceServer[],
    readonly owner: PeerOwner,
    ended: () => void,
  ) {
    this.peer = new MultiplexPeer(factory, route, servers, () => {
      clearTimeout(this.timer);
      for (const { lease } of this.channels.values()) lease.close();
      for (const stream of this.streams.values()) stream.close();
      ended();
    });
    this.timer = peerTimer(() => this.close(), setupTime);
  }

  connected() {
    this.idle();
  }

  close() {
    this.peer.close();
  }

  private idle() {
    clearTimeout(this.timer);
    if (!this.channels.size && !this.streams.size && this.peer.available)
      this.timer = peerTimer(
        () => this.close(),
        this.peer.route === "relay" ? relayIdle : directIdle,
      );
  }

  stream(id: string, ended: () => void, onNotify?: (data: Uint8Array) => void) {
    const stream = this.peer.listen(
      id,
      undefined,
      () => {
        this.streams.delete(id);
        this.idle();
        ended();
      },
      onNotify,
    );
    this.streams.set(id, stream);
    this.idle();
    return stream;
  }

  bind(id: string, owner: object, signal: AbortSignal, receive?: Respond) {
    if (this.channels.has(id)) throw new PeerFailure("channel_used", "Channel already used");
    const lease = new ChannelLease(() => {
      this.channels.delete(id);
      this.idle();
    }, signal);
    lease.attach(this.peer, id, receive);
    this.channels.set(id, { owner, lease });
    this.idle();
    return lease;
  }

  channel(id: string, owner: object) {
    const record = this.channels.get(id);
    if (!record || record.owner !== owner) throw new LinkLost();
    return record.lease;
  }
}

export type MediaOfferRequest = { media: "av" | "video"; surfaceId?: string };

export class DevicePool {
  private readonly links = new Map<string, { owner: PeerOwner } | DeviceLink>();

  constructor(
    private readonly factory: () => Promise<RtcFactory>,
    private readonly signal: AbortSignal,
    private readonly options?: {
      onMediaOffer?: (link: DeviceLink, offer: MediaOfferRequest) => void | Promise<void>;
    },
  ) {
    signal.addEventListener("abort", () => this.close(), { once: true });
  }

  async negotiate(owner: PeerOwner, q: PoolLinkCommand): Promise<RtcResponse> {
    if (q.op === "drop") {
      this.drop(q.link, owner);
      return { op: "ok" };
    }
    if (q.op === "accept") {
      const link = this.link(q.link, owner);
      try {
        if (!(link.media ? validMediaSdp(q.sdp) : validSdp(q.sdp))) throw new LinkLost();
        await link.peer.accept(q.sdp);
        await link.peer.ready();
        link.connected();
        return { op: "ok" };
      } catch (error) {
        link.close();
        throw error;
      }
    }
    const link = await this.create(q.link, owner, q.route, q.servers);
    try {
      if (q.op === "offer" && q.media) {
        link.media = q.media;
        if (owner.kind === "browser") link.videoSurface = q.surfaceId;
        await this.options?.onMediaOffer?.(link, { media: q.media, surfaceId: q.surfaceId });
      }
      const sdp = await link.peer.describe(q.op === "answer" ? q.sdp : undefined);
      if (q.op === "answer")
        void link.peer.ready().then(
          () => link.connected(),
          () => link.close(),
        );
      return { op: "description", sdp };
    } catch {
      link.close();
      throw new LinkLost();
    }
  }

  async create(id: string, owner: PeerOwner, route: Route, servers: IceServer[]) {
    this.signal.throwIfAborted();
    if (this.links.has(id)) throw new PeerFailure("link_exists", "Peer connection already exists");
    if (
      this.links.size >= 128 ||
      [...this.links.values()].filter((v) => sameOwner(v.owner, owner)).length >= 12
    )
      throw new PeerFailure("capacity", "Too many peer connections");
    const opening = { owner };
    this.links.set(id, opening);
    try {
      const factory = await this.factory();
      if (this.links.get(id) !== opening) throw new LinkLost();
      const link = new DeviceLink(factory, route, servers, owner, () => {
        if (this.links.get(id) === link) this.links.delete(id);
      });
      this.links.set(id, link);
      return link;
    } catch (error) {
      if (this.links.get(id) === opening) this.links.delete(id);
      throw error;
    }
  }

  link(id: string, owner: PeerOwner) {
    const link = this.links.get(id);
    if (!(link instanceof DeviceLink) || !sameOwner(link.owner, owner) || !link.peer.available)
      throw new LinkLost();
    return link;
  }

  drop(id: string, owner: PeerOwner) {
    const link = this.links.get(id);
    if (!link || !sameOwner(link.owner, owner)) return;
    if (link instanceof DeviceLink) link.close();
    else this.links.delete(id);
  }

  close() {
    for (const link of this.links.values()) if (link instanceof DeviceLink) link.close();
    this.links.clear();
  }
}
