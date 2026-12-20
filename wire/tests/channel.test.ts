import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Channel, type ChannelSocket } from "../src/protocol/channel";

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

describe("Channel optional clientKeepalive negotiation", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps 15s server ping/pong detection by default for legacy nodes and Cloudflare", () => {
    vi.useFakeTimers();
    const change = vi.fn();
    const channel = new Channel(vi.fn(), change);
    const ws = new FakeSocket();

    channel.attach(ws);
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
