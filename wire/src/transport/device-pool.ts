import { MultiplexPeer, type Respond } from "./multiplex";
import type { Block, BlockChannel, RtcFactory } from "./peer";
import { directIdle, peerTimer, relayIdle } from "./pool";
import { LinkLost, type IceServer, type Route } from "./route";
import { validMediaSdp, validSdp } from "./peer-reply";
import type { PoolLinkCommand } from "./pool-signal";
import type { RtcResponse } from "../protocol/transfer";

export const leaseTime = 20_000;
export const setupTime = 18_000;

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
  private releaseVideo?: () => void;
  private readonly channels = new Map<string, { owner: object; lease: ChannelLease }>();
  private readonly streams = new Map<string, ReturnType<MultiplexPeer["listen"]>>();
  private timer?: ReturnType<typeof peerTimer>;

  constructor(
    factory: RtcFactory,
    route: Route,
    servers: IceServer[],
    readonly owner: string,
    ended: () => void,
  ) {
    this.peer = new MultiplexPeer(factory, route, servers, () => {
      clearTimeout(this.timer);
      this.releaseVideo?.();
      this.releaseVideo = undefined;
      for (const { lease } of this.channels.values()) lease.close();
      for (const stream of this.streams.values()) stream.close();
      ended();
    });
    this.timer = peerTimer(() => this.close(), setupTime);
  }

  connected() {
    this.idle();
  }

  addVideoTrack(track: unknown) {
    if (!this.videoSurface || !this.peer.available) throw new LinkLost();
    this.peer.addVideoTrack(track);
  }

  async prepareVideo(id: string, prepare: PrepareVideo) {
    this.videoSurface = id;
    const release = await prepare(this);
    if (!this.peer.available) {
      release();
      throw new LinkLost();
    }
    this.releaseVideo = release;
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
    if (this.channels.has(id)) throw Error("Channel already used");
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

type PrepareVideo = (link: DeviceLink) => (() => void) | Promise<() => void>;

export class DevicePool {
  private readonly links = new Map<string, { owner: string } | DeviceLink>();
  private readonly video = new Map<string, PrepareVideo>();

  constructor(
    private readonly factory: () => Promise<RtcFactory>,
    private readonly signal: AbortSignal,
    private readonly options?: {
      onMediaOffer?: (link: DeviceLink, offer: MediaOfferRequest) => void | Promise<void>;
    },
  ) {
    signal.addEventListener("abort", () => this.close(), { once: true });
  }

  // Preparing an idle track is distinct from authorizing capture. Feed
  // frames only after a watch binds this exact link to this surface.
  registerVideo(surfaceId: string, prepare: PrepareVideo) {
    this.signal.throwIfAborted();
    if (this.video.has(surfaceId)) throw Error("Video surface already registered");
    this.video.set(surfaceId, prepare);
    return () => {
      if (this.video.get(surfaceId) !== prepare) return;
      this.video.delete(surfaceId);
      for (const link of this.links.values())
        if (link instanceof DeviceLink && link.videoSurface === surfaceId) link.close();
    };
  }

  async negotiate(owner: string, q: PoolLinkCommand): Promise<RtcResponse> {
    if (q.op === "drop") {
      this.drop(q.link, owner);
      return { op: "ok" };
    }
    if (q.op === "accept") {
      const link = this.link(q.link, owner);
      if (!(link.media ? validMediaSdp(q.sdp) : validSdp(q.sdp))) throw new LinkLost();
      await link.peer.accept(q.sdp);
      await link.peer.ready();
      link.connected();
      return { op: "ok" };
    }
    const link = await this.create(q.link, owner, q.route, q.servers);
    try {
      if (q.op === "offer" && q.media) {
        link.media = q.media;
        if (q.surfaceId && owner.startsWith("browser:")) {
          const prepare = this.video.get(q.surfaceId);
          if (prepare) await link.prepareVideo(q.surfaceId, prepare);
        }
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

  async create(id: string, owner: string, route: Route, servers: IceServer[]) {
    this.signal.throwIfAborted();
    if (this.links.has(id)) throw Error("Peer connection already exists");
    if (
      this.links.size >= 128 ||
      [...this.links.values()].filter((v) => v.owner === owner).length >= 12
    )
      throw Error("Too many peer connections");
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

  link(id: string, owner: string) {
    const link = this.links.get(id);
    if (!(link instanceof DeviceLink) || link.owner !== owner || !link.peer.available)
      throw new LinkLost();
    return link;
  }

  drop(id: string, owner: string) {
    const link = this.links.get(id);
    if (link?.owner !== owner) return;
    if (link instanceof DeviceLink) link.close();
    else this.links.delete(id);
  }

  close() {
    this.video.clear();
    for (const link of this.links.values()) if (link instanceof DeviceLink) link.close();
    this.links.clear();
  }
}
