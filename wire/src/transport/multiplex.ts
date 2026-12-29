import { BlockChannel, RtcLink, type Block, type Channel, type RtcFactory } from "./peer";
import { peerTimer } from "./pool";
import { LinkLost, type IceServer, type Route } from "./route";

export type Respond = (request: Block) => Promise<Block>;

export class MultiplexPeer {
  private readonly link: RtcLink;
  private readonly control: BlockChannel;
  private readonly channels = new Map<string, () => void>();
  private readonly bindings = new Map<string, (channel: Channel) => void>();
  private readonly arriving = new Map<string, { channel: Channel; detach: () => void }>();
  private readonly used = new Set<string>();
  private opening?: Promise<void>;

  constructor(
    factory: RtcFactory,
    readonly route: Route,
    servers: IceServer[],
    ended: () => void,
  ) {
    this.link = new RtcLink(
      factory,
      route,
      servers,
      () => {
        this.control.close();
        for (const close of this.channels.values()) close();
        for (const { channel, detach } of this.arriving.values()) {
          detach();
          channel.close();
        }
        ended();
      },
      true,
    );
    this.control = new BlockChannel(this.link.channel("peer-pool-v1", true), () => this.close());
    this.link.incoming((channel) => this.receive(channel));
  }

  private receive(channel: Channel) {
    const id = channel.label;
    const attach = this.bindings.get(id);
    if (attach) return attach(channel);
    if (
      !this.available ||
      this.used.has(id) ||
      this.arriving.has(id) ||
      this.arriving.size >= 64 ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
    )
      return channel.close();
    const detach = () => {
      clearTimeout(timer);
      channel.onclose = channel.onerror = channel.onmessage = null;
      this.arriving.delete(id);
    };
    const close = () => {
      detach();
      channel.close();
    };
    const timer = peerTimer(close, 10000);
    channel.onclose = channel.onerror = detach;
    channel.onmessage = close;
    this.arriving.set(id, { channel, detach });
  }

  get available() {
    return this.link.available && this.control.available;
  }

  describe(offer?: string) {
    return this.link.describe(offer);
  }

  addVideoTrack(track: unknown) {
    this.link.addVideoTrack(track);
  }

  accept(sdp: string) {
    return this.link.accept(sdp);
  }

  ready() {
    return (this.opening ??= this.control.ready());
  }

  close() {
    this.link.close();
  }

  open(
    id: string,
    ended?: () => void,
    respond?: Respond,
    onNotify?: (data: Uint8Array) => void,
    priority?: "high",
  ) {
    this.reserve(id);
    try {
      const channel = new BlockChannel(
        this.link.channel(id, false, priority),
        () => {
          this.forget(id);
          ended?.();
        },
        respond,
        onNotify,
      );
      this.channels.set(id, () => channel.close());
      return channel;
    } catch (error) {
      this.forget(id);
      throw error;
    }
  }

  listen(
    id: string,
    respond?: Respond,
    ended: () => void = () => {},
    onNotify?: (data: Uint8Array) => void,
  ) {
    this.reserve(id);
    const ready = new Promise<BlockChannel>((resolve, reject) => {
      const attach = (channel: Channel) => {
        this.bindings.delete(id);
        const blocks = new BlockChannel(
          channel,
          () => {
            this.forget(id);
            ended();
          },
          respond,
          onNotify,
        );
        this.channels.set(id, () => blocks.close());
        resolve(blocks);
      };
      this.channels.set(id, () => {
        this.forget(id);
        reject(new LinkLost());
        ended();
      });
      const arrival = this.arriving.get(id);
      if (arrival) {
        arrival.detach();
        attach(arrival.channel);
      } else this.bindings.set(id, attach);
    });
    return { ready, close: () => this.channels.get(id)?.() };
  }

  private reserve(id: string) {
    if (!this.available) throw new LinkLost();
    if (this.used.has(id)) throw Error("Channel already used");
    if (this.channels.size >= 64 || this.used.size >= 16384) throw Error("Too many peer channels");
    this.used.add(id);
  }

  private forget(id: string) {
    this.bindings.delete(id);
    this.channels.delete(id);
  }
}
