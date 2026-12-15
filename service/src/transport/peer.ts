import { LinkLost, type IceServer, type Path, type Route } from "./route";

export interface Channel {
  label: string;
  binaryType: string;
  readyState: string;
  bufferedAmount: number;
  send(frame: ArrayBuffer): void;
  close(): void;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null;
  onclose: (() => void) | null;
  onopen: (() => void) | null;
  onerror: (() => void) | null;
}
interface Connection {
  createDataChannel(name: string, options: object): Channel;
  createOffer(): Promise<Description>;
  createAnswer(): Promise<Description>;
  setLocalDescription(description: Description): Promise<void>;
  setRemoteDescription(description: Description): Promise<void>;
  localDescription: Description | null;
  iceGatheringState: string;
  iceConnectionState: string;
  onicegatheringstatechange: (() => void) | null;
  oniceconnectionstatechange: (() => void) | null;
  ondatachannel: ((event: { channel: Channel }) => void) | null;
  close(): void;
}
type Description = { type: "offer" | "answer"; sdp: string };
export type RtcFactory = (config: {
  iceServers: IceServer[];
  iceTransportPolicy: "relay" | "all";
}) => Connection;

const frameSize = 16 * 1024;
export const blockSize = 256 * 1024;
const echo = 0xffffffff;
const empty = new Uint8Array(0);
export interface Block {
  offset: number;
  data: Uint8Array;
  tag?: string;
}

export class RtcLink {
  private pc: Connection;
  private closed = false;
  private gathering?: () => void;
  private disconnect?: ReturnType<typeof setTimeout>;

  constructor(
    factory: RtcFactory,
    readonly route: Route,
    servers: IceServer[],
    private readonly ended: () => void,
    reconnect = false,
  ) {
    if (route === "relay" && !servers.length)
      throw new Error("Direct connection failed. TURN is not configured.");
    this.pc = factory({
      iceTransportPolicy: route === "relay" ? "relay" : "all",
      iceServers: servers,
    });
    this.pc.oniceconnectionstatechange = () => {
      clearTimeout(this.disconnect);
      const state = this.pc.iceConnectionState;
      if (state === "failed" || state === "closed") this.close();
      if (reconnect && state === "disconnected")
        this.disconnect = setTimeout(() => this.close(), 2000);
    };
  }

  get available() {
    return !this.closed;
  }

  channel(label: string, negotiated = false) {
    if (this.closed) throw new LinkLost();
    return this.pc.createDataChannel(
      label,
      negotiated ? { negotiated, id: 0, ordered: true } : { ordered: true },
    );
  }

  incoming(receive: (channel: Channel) => void) {
    this.pc.ondatachannel = ({ channel }) => receive(channel);
  }

  async describe(offer?: string) {
    const pc = this.pc;
    if (offer) await pc.setRemoteDescription({ type: "offer", sdp: offer });
    await pc.setLocalDescription(offer ? await pc.createAnswer() : await pc.createOffer());
    if (pc.iceGatheringState !== "complete")
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          this.gathering = undefined;
          pc.onicegatheringstatechange = null;
          resolve();
        };
        const timer = setTimeout(finish, this.route === "relay" ? 4000 : 1300);
        this.gathering = finish;
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === "complete") finish();
        };
      });
    const sdp = pc.localDescription?.sdp;
    if (this.closed || !sdp || !/^a=candidate:/m.test(sdp)) throw new LinkLost();
    if (this.route === "relay" && !/^a=candidate:.* typ relay\b/m.test(sdp)) throw new LinkLost();
    return sdp;
  }

  async accept(sdp: string) {
    await this.pc.setRemoteDescription({ type: "answer", sdp });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.disconnect);
    this.gathering?.();
    this.pc.ondatachannel = this.pc.oniceconnectionstatechange = null;
    this.pc.close();
    this.ended();
  }
}

export class BlockChannel {
  private closed = false;
  private opened?: () => void;
  private pending?: (msg: Block) => void;
  private reject?: (error: Error) => void;
  private partial?: Block;
  private received = 0;
  private responding = false;

  constructor(
    private readonly dc: Channel,
    private readonly ended: () => void,
    private readonly respond?: (msg: Block) => Promise<Block>,
  ) {
    dc.binaryType = "arraybuffer";
    dc.onclose = dc.onerror = () => this.close();
    dc.onopen = () => this.opened?.();
    dc.onmessage = ({ data }) => {
      try {
        this.receive(data);
      } catch {
        this.close();
      }
    };
  }

  get available() {
    return !this.closed && this.dc.readyState !== "closed" && this.dc.readyState !== "closing";
  }

  async ready() {
    if (!this.available) throw new LinkLost();
    if (this.reject) throw new Error("Peer busy");
    if (this.dc.readyState === "open") return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.close(), 5500);
      const finish = () => {
        clearTimeout(timer);
        this.reject = this.opened = undefined;
      };
      this.opened = () => {
        finish();
        resolve();
      };
      this.reject = (error) => {
        finish();
        reject(error);
      };
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.reject?.(new LinkLost());
    this.dc.onmessage = this.dc.onclose = this.dc.onerror = this.dc.onopen = null;
    this.partial = undefined;
    this.dc.close();
    this.ended();
  }

  private send({ offset, data, tag }: Block) {
    if (
      this.closed ||
      this.dc.readyState !== "open" ||
      data.length > blockSize ||
      this.dc.bufferedAmount > blockSize + 72
    )
      throw new LinkLost();
    if (tag !== undefined && !/^[a-f0-9]{64}$/.test(tag)) throw new LinkLost();
    const header = new ArrayBuffer(tag ? 72 : 8);
    const view = new DataView(header);
    view.setUint32(0, offset);
    view.setUint32(4, data.length);
    if (tag) new Uint8Array(header, 8).set(new TextEncoder().encode(tag));
    this.dc.send(header);
    for (let i = 0; i < data.length; i += frameSize)
      this.dc.send(new Uint8Array(data.subarray(i, i + frameSize)).buffer);
  }

  private receive(frame: ArrayBuffer) {
    if (this.closed || this.responding || (!this.respond && !this.pending)) throw new LinkLost();
    const n = frame.byteLength;
    if (!this.partial) {
      if (n !== 8 && n !== 72) throw new LinkLost();
      const view = new DataView(frame);
      const offset = view.getUint32(0),
        size = view.getUint32(4);
      if (size > blockSize) throw new LinkLost();
      const tag = n === 72 ? new TextDecoder().decode(new Uint8Array(frame, 8)) : undefined;
      if (tag && !/^[a-f0-9]{64}$/.test(tag)) throw new LinkLost();
      this.partial = { offset, data: new Uint8Array(size), tag };
      this.received = 0;
    } else {
      if (!n || n > frameSize || n + this.received > this.partial.data.length) throw new LinkLost();
      this.partial.data.set(new Uint8Array(frame), this.received);
      this.received += n;
    }
    if (this.received !== this.partial.data.length) return;
    const msg = this.partial;
    this.partial = undefined;
    if (!this.respond) return this.pending!(msg);
    if (msg.tag) throw new LinkLost();
    if (msg.offset === echo) return this.send(msg);
    this.responding = true;
    void this.respond(msg)
      .then((reply) => {
        this.responding = false;
        this.send(reply);
      })
      .catch(() => this.close());
  }

  async exchange(offset: number, data: Uint8Array = empty): Promise<Block> {
    await this.ready();
    if (this.closed) throw new LinkLost();
    if (this.pending || this.respond) throw new Error("Peer busy");
    return new Promise<Block>((resolve, reject) => {
      const timer = setTimeout(() => this.close(), 7000);
      const finish = () => {
        clearTimeout(timer);
        this.pending = this.reject = undefined;
      };
      this.reject = (error) => {
        finish();
        reject(error);
      };
      this.pending = (msg) => {
        if (msg.offset !== offset) return this.close();
        finish();
        resolve(msg);
      };
      try {
        this.send({ offset, data });
      } catch {
        this.close();
      }
    });
  }

  async probe() {
    await this.ready();
    const start = performance.now();
    await this.exchange(echo);
    const sent = performance.now();
    const n = 64 * 1024;
    const reply = await this.exchange(echo, new Uint8Array(n));
    if (reply.data.length !== n) throw new LinkLost();
    const rtt = sent - start;
    return { rtt, bytesPerSecond: (2 * n * 1000) / Math.max(1, performance.now() - sent - rtt) };
  }
}

export class Peer extends BlockChannel implements Path {
  private readonly link: RtcLink;

  constructor(
    factory: RtcFactory,
    readonly route: Route,
    servers: IceServer[],
    respond?: (msg: Block) => Promise<Block>,
  ) {
    const link = new RtcLink(factory, route, servers, () => this.close());
    super(link.channel("transfer-v1", true), () => link.close(), respond);
    this.link = link;
  }

  describe(offer?: string) {
    return this.link.describe(offer);
  }

  accept(sdp: string) {
    return this.link.accept(sdp);
  }
}
