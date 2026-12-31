import { PeerFailure } from "./route";
import * as kernel from "../kernel/bindings";
import { PeerStream } from "../kernel/machines";
import { LinkLost, type IceServer, type Path, type Route } from "./route";

export interface Channel {
  label: string;
  binaryType: string;
  readyState: string;
  bufferedAmount: number;
  bufferedAmountLowThreshold?: number;
  onbufferedamountlow?: (() => void) | null;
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
  onicecandidate: (() => void) | null;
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

const burst = 2;
const initialFrames = 4;
const initialGap = 2;
export { blockSize, maxWindow as transferWindow } from "../kernel/bindings";
export const peerNotifyOffset = kernel.PEER_NOTIFY_WIRE >>> 0;
const echo = kernel.PEER_ECHO_WIRE >>> 0;
const empty = new Uint8Array(0);
function tagKind(tag?: string) {
  return tag === undefined ? 0 : /^[a-f0-9]{64}$/.test(tag) ? 1 : -1;
}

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
      throw new PeerFailure(
        "relay_unavailable",
        "Direct connection failed. TURN is not configured.",
      );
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

  channel(label: string, negotiated = false, priority?: "high") {
    if (this.closed) throw new LinkLost();
    return this.pc.createDataChannel(
      label,
      negotiated
        ? { negotiated, id: 0, ordered: true }
        : { ordered: true, ...(priority && { priority }) },
    );
  }

  incoming(receive: (channel: Channel) => void) {
    this.pc.ondatachannel = ({ channel }) => receive(channel);
  }

  async describe(offer?: string) {
    const pc = this.pc;
    if (this.closed) throw new LinkLost();
    if (offer) await pc.setRemoteDescription({ type: "offer", sdp: offer });
    await pc.setLocalDescription(offer ? await pc.createAnswer() : await pc.createOffer());
    if (this.closed) throw new LinkLost();
    if (pc.iceGatheringState !== "complete")
      await new Promise<void>((resolve) => {
        let settle: ReturnType<typeof setTimeout> | undefined;
        const finish = () => {
          clearTimeout(timer);
          clearTimeout(settle);
          this.gathering = undefined;
          pc.onicecandidate = pc.onicegatheringstatechange = null;
          resolve();
        };
        const timer = setTimeout(finish, this.route === "relay" ? 4000 : 1300);
        this.gathering = finish;
        const check = () => {
          if (pc.iceGatheringState === "complete") return finish();
          // Passive TCP candidates can arrive well after the first UDP address on Windows.
          const candidate =
            this.route === "relay"
              ? /^a=candidate:.* typ relay\b/m
              : /^a=candidate:.* typ srflx\b/m;
          if (!settle && candidate.test(pc.localDescription?.sdp ?? ""))
            settle = setTimeout(finish, this.route === "relay" ? 150 : 200);
        };
        pc.onicecandidate = pc.onicegatheringstatechange = check;
        check();
      });
    const sdp = pc.localDescription?.sdp;
    if (this.closed || !sdp || !/^a=candidate:/m.test(sdp)) throw new LinkLost();
    if (this.route === "relay" && !/^a=candidate:.* typ relay\b/m.test(sdp)) throw new LinkLost();
    return sdp;
  }

  async accept(sdp: string) {
    if (this.closed) throw new LinkLost();
    try {
      await this.pc.setRemoteDescription({ type: "answer", sdp });
    } catch {
      this.close();
      throw new LinkLost();
    }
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
  private readonly stream = new PeerStream();
  private closed = false;
  private opened?: () => void;
  private pending?: (msg: Block, action: number) => void;
  private reject?: (error: Error) => void;
  private partial?: Block;
  private readonly requests: Block[] = [];
  private drainTimeout?: ReturnType<typeof setTimeout>;
  private drainPoll?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly dc: Channel,
    private readonly ended: () => void,
    private readonly respond?: (msg: Block) => Promise<Block>,
    private readonly onNotify?: (data: Uint8Array) => void,
  ) {
    this.stream.step(kernel.PEER_CONFIGURE, Number(!!respond), Number(!!onNotify));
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

  async ready(timeout = kernel.PEER_OPEN_MS) {
    if (!this.available) throw new LinkLost();
    if (this.reject) throw new Error("Peer busy");
    if (this.dc.readyState === "open") return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.close(), timeout);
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
    this.stream.step(kernel.PEER_CLOSE);
    clearTimeout(this.drainTimeout);
    clearTimeout(this.drainPoll);
    this.drainPoll = undefined;
    this.reject?.(new LinkLost());
    this.dc.onmessage = this.dc.onclose = this.dc.onerror = this.dc.onopen = null;
    if (this.dc.onbufferedamountlow) this.dc.onbufferedamountlow = null;
    this.partial = undefined;
    this.requests.length = 0;
    this.dc.close();
    this.ended();
  }

  private send(
    operation: number,
    { offset, data, tag }: Block,
    sent?: (action: number) => void,
    interactive = false,
  ): boolean {
    const dc = this.dc;
    if (dc.readyState !== "open") return false;
    const headerSize = this.stream.step(
      operation,
      offset,
      data.length,
      tagKind(tag),
      dc.bufferedAmount,
    );
    if (headerSize < 0) return false;
    const header = new ArrayBuffer(headerSize);
    const view = new DataView(header);
    view.setUint32(0, offset);
    view.setUint32(4, data.length);
    if (tag) new Uint8Array(header, 8).set(new TextEncoder().encode(tag));

    // Snapshot the caller's bytes before yielding to WebRTC or the JS event loop.
    const frames: ArrayBuffer[] = [];
    let last = header;
    while (this.stream.cursor < this.stream.outgoing) {
      const start = this.stream.cursor;
      const end = this.stream.step(kernel.PEER_FRAME);
      if (end < 0) throw new LinkLost();
      frames.push(last);
      last = new Uint8Array(data.subarray(start, end)).buffer;
    }
    const finish = () => {
      const action = this.stream.step(kernel.PEER_SENT);
      if (action < 0) throw new LinkLost();
      if (operation === kernel.PEER_RESPONSE) this.requests.shift();
      dc.send(last);
      if (!this.closed) sent?.(action);
    };
    if (frames.length <= burst) {
      for (const frame of frames) dc.send(frame);
      finish();
      return true;
    }
    dc.send(header);
    const native = typeof dc.bufferedAmountLowThreshold !== "number";
    const started = native && !interactive ? performance.now() : undefined;
    let index = 1;
    const more = () => {
      if (this.closed) return;
      try {
        const end = index + (interactive ? burst * 2 : burst);
        for (; index < end; index++) {
          if (index === frames.length) return finish();
          dc.send(frames[index]);
        }
        if (dc.bufferedAmount > kernel.frameSize) {
          if (!native) return this.waitForDrain(more, kernel.PEER_IDLE_MS);
          return this.waitForBuffer(more, kernel.PEER_IDLE_MS);
        }
        // Native wrtc lacks a low-water event and lags bufferedAmount behind its C++ thread.
        // Pace multi-frame file bursts to stay within OS UDP socket buffers, then yield to other channels.
        if (
          started !== undefined &&
          (index - 1) % initialFrames === 0 &&
          performance.now() - started < ((index - 1) / initialFrames) * initialGap
        )
          setTimeout(more, initialGap);
        else {
          const immediate = (globalThis as { setImmediate?: (callback: () => void) => void })
            .setImmediate;
          if (immediate) immediate(more);
          else setTimeout(more, 0);
        }
      } catch {
        this.close();
      }
    };
    more();
    return true;
  }

  private waitForBuffer(resume: () => void, remaining: number) {
    const started = performance.now();
    const poll = () => {
      this.drainPoll = undefined;
      if (this.closed) return;
      if (this.dc.bufferedAmount <= kernel.frameSize) return resume();
      if (performance.now() - started >= remaining) return this.close();
      this.drainPoll = setTimeout(poll, 4);
    };
    clearTimeout(this.drainPoll);
    this.drainPoll = setTimeout(poll, 4);
  }

  private whenWritable(next: () => void, started = performance.now()) {
    if (this.closed) return;
    const dc = this.dc;
    // The opposite direction may already own the drain event. Honor its
    // reservation first, even if the queue emptied before the callback ran.
    if (dc.bufferedAmount <= kernel.frameSize) dc.onbufferedamountlow?.();
    if (this.closed) return;
    const elapsed = Math.floor(performance.now() - started);
    const action = this.stream.step(kernel.PEER_POLL, dc.bufferedAmount, elapsed);
    if (action === kernel.PEER_OK) return next();
    if (action !== kernel.PEER_WAIT) return this.close();
    const retry = () => this.whenWritable(next, started);
    if (
      this.stream.sending ||
      dc.onbufferedamountlow ||
      typeof dc.bufferedAmountLowThreshold !== "number"
    ) {
      setTimeout(retry, 4);
      return;
    }
    this.waitForDrain(retry, kernel.PEER_IDLE_MS - elapsed);
  }

  // A large response has no local exchange timer. Bound each stalled burst
  // even if WebRTC never fires the low-water event, and poll periodically so a
  // missed edge event recovers in milliseconds instead of waiting PEER_IDLE_MS.
  private waitForDrain(resume: () => void, remaining: number) {
    const dc = this.dc;
    const drained = () => {
      if (dc.onbufferedamountlow !== drained) return;
      dc.onbufferedamountlow = null;
      clearTimeout(this.drainTimeout);
      clearTimeout(this.drainPoll);
      this.drainPoll = undefined;
      resume();
    };
    dc.bufferedAmountLowThreshold = kernel.frameSize;
    dc.onbufferedamountlow = drained;
    this.drainTimeout = setTimeout(() => {
      if (dc.bufferedAmount > kernel.frameSize) this.close();
      else drained();
    }, remaining);
    const check = () => {
      this.drainPoll = undefined;
      if (this.closed || dc.onbufferedamountlow !== drained) return;
      if (dc.bufferedAmount <= kernel.frameSize) return drained();
      this.drainPoll = setTimeout(check, 50);
    };
    clearTimeout(this.drainPoll);
    this.drainPoll = setTimeout(check, 50);
    if (dc.bufferedAmount <= kernel.frameSize) drained();
  }

  private receive(frame: ArrayBuffer) {
    let msg = this.partial;
    let action: number;
    if (!msg) {
      const view = new DataView(frame);
      const offset = view.getUint32(0);
      const size = view.getUint32(4);
      const tag =
        frame.byteLength === 72 ? new TextDecoder().decode(new Uint8Array(frame, 8)) : undefined;
      action = this.stream.step(kernel.PEER_HEADER, offset, size, frame.byteLength, tagKind(tag));
      if (action < 0) throw new LinkLost();
      msg = { offset, data: new Uint8Array(size), tag };
    } else {
      const start = this.stream.received;
      action = this.stream.step(kernel.PEER_BODY, frame.byteLength);
      if (action < 0) throw new LinkLost();
      msg.data.set(new Uint8Array(frame), start);
    }
    this.partial = action === kernel.PEER_PARTIAL ? msg : undefined;
    switch (action) {
      case kernel.PEER_NOTIFY:
        return this.onNotify!(msg.data);
      case kernel.PEER_REPLY:
      case kernel.PEER_COMPLETE:
        return this.pending!(msg, action);
      case kernel.PEER_RESPOND:
      case kernel.PEER_REFLECT:
      case kernel.PEER_QUEUE:
        this.requests.push(msg);
        if (action !== kernel.PEER_QUEUE) this.respondNext(action);
    }
  }

  private respondNext(action: number) {
    const msg = this.requests[0];
    const reply = action === kernel.PEER_REFLECT ? Promise.resolve(msg) : this.respond!(msg);
    void reply
      .then((response) => {
        this.whenWritable(() => {
          try {
            const sent = this.send(kernel.PEER_RESPONSE, response, (next) => {
              if (next !== kernel.PEER_OK) this.respondNext(next);
            });
            if (!sent) this.close();
          } catch {
            this.close();
          }
        });
      })
      .catch(() => this.close());
  }

  notify(data: Uint8Array): boolean {
    try {
      return this.send(kernel.PEER_SEND, { offset: peerNotifyOffset, data });
    } catch {
      this.close();
      return false;
    }
  }

  async exchange(offset: number, data: Uint8Array = empty, interactive = false): Promise<Block> {
    const replies = await this.exchangeWindow([{ offset, data }], interactive);
    return replies[0];
  }

  async exchangeWindow(blocks: readonly Block[], interactive = false): Promise<Block[]> {
    await this.ready();
    const action = this.stream.step(kernel.PEER_EXCHANGE, blocks.length);
    if (action === kernel.PEER_INVALID) throw new Error("Invalid transfer window");
    if (action === kernel.PEER_BUSY) throw new Error("Peer busy");
    if (action !== kernel.PEER_OK) throw new LinkLost();
    return new Promise<Block[]>((resolve, reject) => {
      const replies: Block[] = [];
      let timer = setTimeout(() => this.close(), kernel.PEER_IDLE_MS);
      const finish = () => {
        clearTimeout(timer);
        this.pending = this.reject = undefined;
      };
      this.reject = (error) => {
        finish();
        reject(error);
      };
      this.pending = (msg, action) => {
        replies.push(msg);
        if (action === kernel.PEER_REPLY) {
          clearTimeout(timer);
          timer = setTimeout(() => this.close(), kernel.PEER_IDLE_MS);
          return;
        }
        finish();
        resolve(replies);
      };
      const next = () => {
        try {
          const sent = this.send(
            kernel.PEER_REQUEST,
            blocks[this.stream.sent],
            (action) => {
              if (action === kernel.PEER_NEXT) this.whenWritable(next);
            },
            interactive,
          );
          if (!sent) this.close();
        } catch {
          this.close();
        }
      };
      this.whenWritable(next);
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
  private opening?: Promise<void>;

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

  override ready(timeout = kernel.PEER_OPEN_MS) {
    if (!this.available) return Promise.reject(new LinkLost());
    return (this.opening ??= super.ready(timeout));
  }
}
