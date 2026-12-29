import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Channel, type ChannelSocket } from "../src/protocol/channel";
import { PeerFailure, TransferFailure } from "../src/protocol/failure";

class FakeSocket extends EventEmitter implements ChannelSocket {
  sent: Record<string, unknown>[] = [];
  pings = 0;
  terminated = 0;

  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  ping() {
    this.pings += 1;
  }

  terminate() {
    if (this.terminated > 0) return;
    this.terminated += 1;
    this.emit("close");
  }

  receive(data: object) {
    this.emit("message", Buffer.from(JSON.stringify(data)));
  }

  pong() {
    this.emit("pong");
  }
}

it.each([
  new PeerFailure("denied", "Transfer access revoked."),
  new TransferFailure("expired", "Handle gone"),
  new TransferFailure("checksum", ""),
])(
  "round trips device failures over RPC independently of display text ($code)",
  async (failure) => {
    const device = new Channel(() => {
      throw failure;
    }, vi.fn());
    const center = new Channel(vi.fn(), vi.fn());
    const incoming = new FakeSocket();
    const outgoing = new FakeSocket();
    try {
      device.attach(incoming);
      center.attach(outgoing);
      incoming.receive(outgoing.sent[0]);
      outgoing.receive(incoming.sent[0]);
      const pending = center.call("transfer", {});
      incoming.receive(outgoing.sent[1]);
      await vi.waitFor(() => expect(incoming.sent).toHaveLength(3));
      outgoing.receive(incoming.sent[1]);
      outgoing.receive(incoming.sent[2]);
      await expect(pending).rejects.toBeInstanceOf(failure.constructor);
      await expect(pending).rejects.toMatchObject({ code: failure.code, message: failure.message });
    } finally {
      device.close();
      center.close();
    }
  },
);

describe("Channel optional clientKeepalive negotiation", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([true, false])(
    "holds acknowledged restores across two drops only for a known peer (%s)",
    async (samePeer) => {
      const handle = vi.fn();
      const channel: Channel = new Channel(handle, vi.fn(), {
        publish: () => channel.notify("settings", {}),
      });
      const epoch = crypto.randomUUID();
      const first = new FakeSocket();
      channel.attach(first, { nodeProfile: 0 });
      const peer = first.sent[0].epoch;
      first.receive({ epoch, received: 0 });
      first.receive({ ack: 1 });
      const second = new FakeSocket();
      channel.attach(second, { nodeProfile: 0 });
      second.receive({ epoch, peer, received: 1 });
      second.receive({ seq: 1, method: "surface_lease_grant", payload: {} });
      second.receive({ seq: 2, method: "restore", payload: { session: 1 } });
      expect(second.sent.at(-1)).toEqual({ ack: 2 });
      expect(handle).not.toHaveBeenCalled();
      const last = new FakeSocket();
      channel.attach(last, { nodeProfile: 0 });
      last.receive({ epoch: samePeer ? epoch : crypto.randomUUID(), peer, received: 2 });
      const ack = samePeer ? 3 : 1;
      last.receive({ ack });
      last.receive({ ack });
      await Promise.resolve();
      expect(handle.mock.calls).toEqual(samePeer ? [["restore", { session: 1 }]] : []);
      channel.close();
    },
  );

  it("probes idle devices only and requires a covering ACK within 12s", () => {
    vi.useFakeTimers();
    const channel = new Channel(vi.fn(), vi.fn());
    const ws = new FakeSocket();
    channel.attach(ws, { nodeProfile: 0 });
    ws.receive({ epoch: crypto.randomUUID(), received: 0 });
    vi.advanceTimersByTime(29_999);
    ws.receive({ seq: 1, payload: null });
    vi.advanceTimersByTime(29_999);
    expect(ws.sent.at(-1)).toEqual({ ack: 1 });
    vi.advanceTimersByTime(1);
    expect(ws.sent.at(-1)).toEqual({ seq: 1, payload: null });
    expect(ws.pings).toBe(0);
    vi.advanceTimersByTime(11_999);
    ws.receive({ ack: 1 });
    vi.advanceTimersByTime(30_000);
    expect(ws.sent.at(-1)).toEqual({ seq: 2, payload: null });
    vi.advanceTimersByTime(11_999);
    ws.receive({ ack: 1 });
    ws.receive({ seq: 2, payload: null });
    expect(ws.terminated).toBe(0);
    vi.advanceTimersByTime(1);
    expect(ws.terminated).toBe(1);
    channel.close();
  });

  it("acknowledges duplicates once per frame and rejects wide gaps without i32 wrap", async () => {
    const handle = vi.fn();
    const channel = new Channel(handle, vi.fn());
    const ws = new FakeSocket();
    channel.attach(ws, { nodeProfile: 0 });
    ws.receive({ epoch: crypto.randomUUID(), received: 0 });
    ws.receive({ seq: 1, method: "action" });
    ws.receive({ seq: 1, method: "action" });
    ws.receive({ seq: 2 ** 32 + 2, method: "action" });
    await Promise.resolve();
    expect(handle).toHaveBeenCalledTimes(1);
    expect(ws.sent.slice(1)).toEqual([{ ack: 1 }, { ack: 1 }]);
    expect(ws.terminated).toBe(1);
    channel.close();
  });

  it("replays a missed probe and only durable data for a mutually known peer", () => {
    vi.useFakeTimers();
    const channel = new Channel(vi.fn(), vi.fn());
    const epoch = crypto.randomUUID();
    const first = new FakeSocket();
    channel.attach(first, { nodeProfile: 0 });
    const peer = first.sent[0].epoch;
    first.receive({ epoch, received: 0 });
    channel.notify("event", 123);
    channel.notify("surface_frame", "private");
    vi.advanceTimersByTime(30_000);
    const second = new FakeSocket();
    channel.attach(second, { nodeProfile: 0 });
    second.receive({ epoch, peer, received: 0 });
    expect(second.sent.slice(1)).toEqual([
      { seq: 1, method: "event", payload: 123 },
      { seq: 2, payload: null },
      { seq: 3, payload: null },
    ]);
    vi.advanceTimersByTime(12_000);
    expect(second.terminated).toBe(0);
    const third = new FakeSocket();
    channel.attach(third, { nodeProfile: 0 });
    third.receive({ epoch, received: 0 });
    channel.notify("event", 456);
    expect(third.sent.slice(1)).toEqual([{ seq: 1, method: "event", payload: 456 }]);
    channel.close();
  });

  it("enforces device timeouts in a Worker socket with no native ping", () => {
    vi.useFakeTimers();
    const channel = new Channel(vi.fn(), vi.fn());
    const abandoned = new FakeSocket();
    Object.defineProperty(abandoned, "ping", { value: undefined });
    channel.attachDevice(abandoned, "channel-ack");
    vi.advanceTimersByTime(15_000);
    expect(abandoned.terminated).toBe(1);

    const worker = new FakeSocket();
    Object.defineProperty(worker, "ping", { value: undefined });
    channel.attachDevice(worker, "channel-ack");
    worker.receive({ epoch: crypto.randomUUID(), received: 0 });
    vi.advanceTimersByTime(120_000);
    worker.receive({ seq: 1, payload: null });
    expect(worker.sent.at(-1)).toEqual({ ack: 1 });
    vi.advanceTimersByTime(179_999);
    expect(worker.terminated).toBe(0);
    vi.advanceTimersByTime(1);
    expect(worker.terminated).toBe(1);
    channel.close();
  });

  it("keeps 15s server ping/pong detection for legacy nodes with native ping", () => {
    vi.useFakeTimers();
    const change = vi.fn();
    const channel = new Channel(vi.fn(), change);
    const ws = new FakeSocket();

    channel.attachDevice(ws, undefined);
    ws.receive({ epoch: crypto.randomUUID(), received: 0 });
    expect(change).toHaveBeenCalledWith(true, true);

    vi.advanceTimersByTime(15_000);
    expect(ws.pings).toBe(1);
    expect(ws.terminated).toBe(0);

    ws.pong();
    vi.advanceTimersByTime(15_000);
    expect(ws.pings).toBe(2);
    expect(ws.terminated).toBe(0);

    // Missed pong drops the socket on the next tick.
    vi.advanceTimersByTime(15_000);
    expect(ws.terminated).toBe(1);
    expect(change).toHaveBeenLastCalledWith(false, false);
    channel.close();
  });

  it("suppresses server pings when clientKeepalive=true and refreshes idle timeout on ACK probes", () => {
    vi.useFakeTimers();
    const handler = vi.fn();
    const change = vi.fn();
    const channel = new Channel(handler, change);
    const ws = new FakeSocket();

    channel.attach(ws, { clientKeepalive: true });
    ws.receive({ epoch: crypto.randomUUID(), received: 0 });
    expect(change).toHaveBeenCalledWith(true, true);

    vi.advanceTimersByTime(120_000);
    expect(ws.pings).toBe(0);
    expect(ws.terminated).toBe(0);

    // Android sends a payload-null placeholder to elicit an ACK without invoking RPC handlers.
    ws.receive({ seq: 1, payload: null });
    expect(handler).not.toHaveBeenCalled();
    expect(ws.sent.at(-1)).toEqual({ ack: 1 });

    // 179s after the probe the link is still alive; 1s later the idle timeout expires it.
    vi.advanceTimersByTime(179_000);
    expect(ws.pings).toBe(0);
    expect(ws.terminated).toBe(0);

    vi.advanceTimersByTime(1_000);
    expect(ws.terminated).toBe(1);
    expect(change).toHaveBeenLastCalledWith(false, false);
    channel.close();
  });

  it("expires abandoned clientKeepalive handshakes after 15s and ignores superseded sockets", () => {
    vi.useFakeTimers();
    const change = vi.fn();
    const channel = new Channel(vi.fn(), change);
    const first = new FakeSocket();

    channel.attach(first, { clientKeepalive: true });
    vi.advanceTimersByTime(14_999);
    expect(first.terminated).toBe(0);
    vi.advanceTimersByTime(1);
    expect(first.terminated).toBe(1);

    const second = new FakeSocket();
    const third = new FakeSocket();
    channel.attach(second, { clientKeepalive: true });
    second.receive({ epoch: crypto.randomUUID(), received: 0 });
    // Re-attaching terminates the previous socket without letting its idle timer touch the new one.
    channel.attach(third, { clientKeepalive: true });
    third.receive({ epoch: crypto.randomUUID(), received: 0 });

    expect(second.terminated).toBe(1);
    vi.advanceTimersByTime(120_000);
    third.receive({ seq: 1, payload: null });
    vi.advanceTimersByTime(100_000);
    expect(third.terminated).toBe(0);
    expect(third.pings).toBe(0);
    channel.close();
  });

  it("reads Worker text and binary frames and decodes split UTF-8 socket chunks", async () => {
    const handle = vi.fn();
    const channel = new Channel(handle, vi.fn());
    const socket = new FakeSocket();
    const encoder = new TextEncoder();
    channel.attach(socket);
    socket.emit("message", JSON.stringify({ epoch: crypto.randomUUID(), received: 0 }));
    socket.emit("message", encoder.encode('{"seq":1,"method":"worker","payload":"字"}').buffer);
    const chunks = encoder.encode('{"seq":2,"method":"socket","payload":"é"}');
    const split = chunks.indexOf(0xc3) + 1;
    socket.emit("message", [chunks.subarray(0, split), chunks.subarray(split)]);
    await Promise.resolve();
    expect(handle.mock.calls).toEqual([
      ["worker", "字"],
      ["socket", "é"],
    ]);
    expect(socket.sent.at(-1)).toEqual({ ack: 2 });
    channel.close();
  });
});
