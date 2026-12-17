import { afterEach, expect, it, vi } from "vitest";
import {
  BlockChannel,
  RtcLink,
  blockSize,
  type Channel,
  type RtcFactory,
} from "../../src/transport/peer";
import { LinkLost, type Route } from "../../src/transport/route";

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

function channel() {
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
  const peer = new BlockChannel(dc, () => {});
  return { peer, dc, send };
}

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

it("waits for a browser send queue to drain and preserves the exact original bytes", async () => {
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
  peer.close();
  expect(initial).toBeLessThan(17);
  expect(dc.onbufferedamountlow).toBeNull();
  expect(
    Buffer.concat(packets.slice(1).map((p) => Buffer.from(p))).equals(Buffer.alloc(blockSize, 13)),
  ).toBe(true);
});
