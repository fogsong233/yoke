import { afterEach, expect, it, vi } from "vitest";
import { PEER_IDLE_MS } from "../src/kernel/bindings";
import {
  BlockChannel,
  RtcLink,
  blockSize,
  peerNotifyOffset,
  type Block,
  type Channel,
  type RtcFactory,
} from "../src/transport/peer";
import { LinkLost, type Route } from "../src/transport/route";

afterEach(() => vi.useRealTimers());

function rtc(route: Route, stun = true) {
  const pc: ReturnType<RtcFactory> = {
    localDescription: null,
    iceConnectionState: "new",
    iceGatheringState: "gathering",
    createDataChannel: vi.fn(),
    createOffer: () => Promise.resolve({ type: "offer", sdp: "v=0\r\n" }),
    createAnswer: vi.fn(),
    setLocalDescription(d) {
      this.localDescription = d;
      return Promise.resolve();
    },
    setRemoteDescription: vi.fn(),
    close: vi.fn(),
    oniceconnectionstatechange: null,
    onicegatheringstatechange: null,
    onicecandidate: null,
    ondatachannel: null,
  };
  const link = new RtcLink(
    () => pc,
    route,
    stun ? [{ urls: ["stun:localhost"] }] : [],
    () => {},
  );
  const candidate = (type: string) => {
    pc.localDescription!.sdp += "a=candidate:1 1 udp 123 192.0.2.1 4040 typ " + type + "\r\n";
    pc.onicecandidate?.();
  };
  return { pc, link, candidate };
}

it.each(["direct", "relay"] as const)(
  "returns a useful %s SDP while another interface stalls",
  async (route) => {
    vi.useFakeTimers();
    const { link, candidate, pc } = rtc(route);
    const ready = vi.fn();
    const result = link.describe().then(ready);
    await vi.advanceTimersByTimeAsync(0);
    candidate("host");
    await vi.advanceTimersByTimeAsync(300);
    expect(ready).not.toHaveBeenCalled();
    candidate(route === "direct" ? "srflx" : "relay");
    await vi.advanceTimersByTimeAsync(10);
    candidate("host");
    await vi.advanceTimersByTimeAsync(200);
    expect(ready).toHaveBeenCalledWith(pc.localDescription?.sdp);
    await result;
    expect(pc.onicecandidate).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    link.close();
  },
);

it.each([false, true])(
  "keeps a passive TCP path when ICE gathers UDP first (STUN %s)",
  async (stun) => {
    vi.useFakeTimers();
    const { link, pc, candidate } = rtc("direct", stun);
    const result = link.describe();
    await vi.advanceTimersByTimeAsync(0);
    candidate("host");
    if (stun) candidate("srflx");
    await vi.advanceTimersByTimeAsync(130);
    pc.localDescription!.sdp +=
      "a=candidate:2 1 tcp 123 192.0.2.1 4040 typ host tcptype passive\r\n";
    pc.onicecandidate?.();
    pc.iceGatheringState = "complete";
    pc.onicegatheringstatechange?.();
    expect(await result).toContain("tcptype passive");
    link.close();
  },
);

it("keeps LAN candidates when STUN is silent, but never uses them for relay", async () => {
  vi.useFakeTimers();
  for (const route of ["direct", "relay"] as const) {
    const { link, candidate } = rtc(route);
    const result = link.describe();
    const check =
      route === "direct"
        ? expect(result).resolves.toContain("typ host")
        : expect(result).rejects.toThrow(LinkLost);
    await vi.advanceTimersByTimeAsync(0);
    candidate("host");
    await vi.runAllTimersAsync();
    await check;
    link.close();
  }
});

it("does not keep gathering if closed while applying the description", async () => {
  vi.useFakeTimers();
  const { link, pc } = rtc("direct");
  let applied!: () => void;
  pc.setLocalDescription = () =>
    new Promise<void>((resolve) => {
      applied = resolve;
    });
  const check = expect(link.describe()).rejects.toThrow(LinkLost);
  await vi.advanceTimersByTimeAsync(0);
  link.close();
  applied();
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
  await check;
});

function channel(
  respond?: (block: Block) => Promise<Block>,
  onNotify?: (data: Uint8Array) => void,
) {
  const send = vi.fn();
  const dc: Channel = {
    label: "",
    binaryType: "",
    readyState: "open",
    bufferedAmount: 0,
    onmessage: null,
    onclose: null,
    onopen: null,
    onerror: null,
    close: vi.fn(),
    send,
  };
  const peer = new BlockChannel(dc, () => {}, respond, onNotify);
  return { peer, dc, send };
}

function header(offset: number, size: number, tag?: string) {
  const bytes = new ArrayBuffer(tag ? 72 : 8);
  const view = new DataView(bytes);
  view.setUint32(0, offset);
  view.setUint32(4, size);
  if (tag) new Uint8Array(bytes, 8).set(new TextEncoder().encode(tag));
  return bytes;
}

it("keeps fragmented notifications out of the ordered reply window and resets between blocks", async () => {
  const notify = vi.fn();
  const { peer, dc } = channel(undefined, notify);
  const result = peer.exchangeWindow([
    { offset: 0, data: Uint8Array.of(9) },
    { offset: 4, data: new Uint8Array() },
  ]);
  await Promise.resolve();
  const tag = "a".repeat(64);
  for (const data of [
    header(0, 0),
    header(peerNotifyOffset, 2),
    Uint8Array.of(1).buffer,
    Uint8Array.of(2).buffer,
    header(4, 3, tag),
    Uint8Array.of(3, 4).buffer,
    Uint8Array.of(5).buffer,
  ])
    dc.onmessage?.({ data });
  expect(notify).toHaveBeenCalledWith(Uint8Array.of(1, 2));
  expect(await result).toEqual([
    { offset: 0, data: new Uint8Array() },
    { offset: 4, data: Uint8Array.of(3, 4, 5), tag },
  ]);
  const failed = expect(peer.exchange(8)).rejects.toThrow(LinkLost);
  await Promise.resolve();
  dc.onmessage?.({ data: header(8, 1) });
  dc.onmessage?.({ data: Uint8Array.of(1, 2).buffer });
  await failed;
  expect(peer.available).toBe(false);
});

it("rejects an early receipt while the last burst has not reached the data channel", async () => {
  const { peer, dc, send } = channel();
  const failed = expect(peer.exchange(11, new Uint8Array(blockSize))).rejects.toThrow(LinkLost);
  await Promise.resolve();
  expect(send.mock.calls.length).toBeLessThan(17);
  dc.onmessage?.({ data: header(11, 0) });
  await failed;
  expect(peer.available).toBe(false);
});

it("queues an echo behind disk I/O without calling the request handler for it", async () => {
  let finish!: (value: Block) => void;
  const response = new Promise<Block>((resolve) => {
    finish = resolve;
  });
  const respond = vi.fn(() => response);
  const { peer, dc, send } = channel(respond);
  dc.onmessage?.({ data: header(7, 0) });
  dc.onmessage?.({ data: header(0xffffffff, 0) });
  expect(send).not.toHaveBeenCalled();
  finish({ offset: 7, data: new Uint8Array() });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(respond).toHaveBeenCalledTimes(1);
  expect(send.mock.calls.map(([frame]) => new DataView(frame).getUint32(0))).toEqual([
    7, 0xffffffff,
  ]);
  peer.close();
});

it("yields between file bursts, lets another channel send and cancels unsent data", async () => {
  const { peer, send } = channel();
  const other = channel();
  const large = expect(peer.exchange(1, new Uint8Array(blockSize))).rejects.toThrow(LinkLost);
  const small = expect(other.peer.exchange(2, Uint8Array.of(9))).rejects.toThrow(LinkLost);
  await Promise.resolve();
  const sent = send.mock.calls.length;
  expect(other.send).toHaveBeenCalledTimes(2);
  peer.close();
  other.peer.close();
  await Promise.all([large, small]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(sent).toBeGreaterThan(1);
  expect(sent).toBeLessThan(17);
  expect(send).toHaveBeenCalledTimes(sent);
});

it("does not replace a pending response drain with a duplex request", async () => {
  vi.useFakeTimers();
  const { peer, dc, send } = channel(({ offset }) =>
    Promise.resolve({ offset, data: new Uint8Array() }),
  );
  dc.bufferedAmountLowThreshold = 0;
  dc.bufferedAmount = blockSize;
  dc.onmessage?.({ data: header(7, 0) });
  await Promise.resolve();
  const drain = dc.onbufferedamountlow;
  expect(drain).toBeTypeOf("function");
  const request = peer.exchange(9, new Uint8Array(blockSize));
  await Promise.resolve();
  expect(dc.onbufferedamountlow).toBe(drain);
  expect(send).not.toHaveBeenCalled();
  dc.bufferedAmount = 0;
  drain!();
  await vi.advanceTimersByTimeAsync(100);
  expect(send.mock.calls.slice(0, 2).map(([frame]) => new DataView(frame).getUint32(0))).toEqual([
    7, 9,
  ]);
  dc.onmessage?.({ data: header(9, 0) });
  await request;
  expect(vi.getTimerCount()).toBe(0);
  peer.close();
});

it("times out a stalled multi-burst response even when the low-water event never fires", async () => {
  vi.useFakeTimers();
  const { peer, dc } = channel(({ offset }) =>
    Promise.resolve({ offset, data: new Uint8Array(blockSize) }),
  );
  dc.bufferedAmountLowThreshold = 0;
  dc.send = (frame) => {
    dc.bufferedAmount += frame.byteLength;
  };
  dc.onmessage?.({ data: header(7, 0) });
  await vi.advanceTimersByTimeAsync(PEER_IDLE_MS - 1);
  expect(peer.available).toBe(true);
  expect(dc.onbufferedamountlow).toBeTypeOf("function");
  await vi.advanceTimersByTimeAsync(1);
  expect(peer.available).toBe(false);
  expect(dc.onbufferedamountlow).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it("waits for a browser send queue to drain and preserves the exact original bytes", async () => {
  vi.useFakeTimers();
  const { peer, dc } = channel();
  const packets: ArrayBuffer[] = [];
  dc.bufferedAmountLowThreshold = 0;
  dc.send = (packet) => {
    packets.push(packet);
    dc.bufferedAmount += packet.byteLength;
  };
  const bytes = new Uint8Array(blockSize).fill(13);
  const result = peer.exchange(0, bytes);
  await Promise.resolve();
  const initial = packets.length;
  bytes.fill(0);
  for (let i = 0; i < 16 && dc.onbufferedamountlow; i++) {
    dc.bufferedAmount = 0;
    dc.onbufferedamountlow();
  }
  dc.onmessage?.({ data: new ArrayBuffer(8) });
  await result;
  expect(vi.getTimerCount()).toBe(0);
  peer.close();
  expect(initial).toBeLessThan(17);
  expect(dc.onbufferedamountlow).toBeNull();
  expect(
    Buffer.concat(packets.slice(1).map((p) => Buffer.from(p))).equals(Buffer.alloc(blockSize, 13)),
  ).toBe(true);
});

it("applies mid-block backpressure on native channels without bufferedAmountLowThreshold", async () => {
  vi.useFakeTimers();
  const { peer, dc } = channel();
  const packets: ArrayBuffer[] = [];
  dc.send = (packet) => {
    packets.push(packet);
    dc.bufferedAmount += packet.byteLength;
  };
  const result = peer.exchange(0, new Uint8Array(blockSize).fill(7));
  await Promise.resolve();
  const pausedAt = packets.length;
  expect(pausedAt).toBeGreaterThan(1);
  expect(pausedAt).toBeLessThan(17);
  await vi.advanceTimersByTimeAsync(20);
  expect(packets.length).toBe(pausedAt);
  for (let i = 0; i < 20 && packets.length < 17; i++) {
    dc.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(8);
  }
  expect(packets.length).toBe(17);
  dc.onmessage?.({ data: header(0, 0) });
  await result;
  expect(vi.getTimerCount()).toBe(0);
  peer.close();
});

it("waits for a full native send buffer on the first block of a new exchange window", async () => {
  vi.useFakeTimers();
  const { peer, dc, send } = channel();
  dc.bufferedAmount = blockSize + 1024;
  const result = peer.exchange(blockSize, Uint8Array.of(5));
  await Promise.resolve();
  expect(peer.available).toBe(true);
  expect(send).not.toHaveBeenCalled();
  dc.bufferedAmount = 0;
  await vi.advanceTimersByTimeAsync(8);
  expect(send).toHaveBeenCalledTimes(2);
  dc.onmessage?.({ data: header(blockSize, 0) });
  await result;
  expect(vi.getTimerCount()).toBe(0);
  peer.close();
});

it("recovers quickly when bufferedAmount drains without firing onbufferedamountlow", async () => {
  vi.useFakeTimers();
  const { peer, dc } = channel();
  const packets: ArrayBuffer[] = [];
  dc.bufferedAmountLowThreshold = 0;
  dc.send = (packet) => {
    packets.push(packet);
    dc.bufferedAmount += packet.byteLength;
  };
  const result = peer.exchange(0, new Uint8Array(blockSize).fill(9));
  await Promise.resolve();
  const initial = packets.length;
  expect(dc.onbufferedamountlow).toBeTypeOf("function");
  for (let i = 0; i < 16 && packets.length < 17; i++) {
    dc.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(50);
  }
  expect(initial).toBeLessThan(17);
  expect(packets.length).toBe(17);
  dc.onmessage?.({ data: header(0, 0) });
  await result;
  expect(vi.getTimerCount()).toBe(0);
  peer.close();
});
