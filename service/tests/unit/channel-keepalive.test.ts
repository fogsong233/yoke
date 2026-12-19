import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { Channel, type ChannelSocket } from "../../src/protocol/channel";
import { LocalCenter } from "../../src/server/local/center";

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
});

describe("LocalCenter keepalive negotiation and hidden browser handling", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      fs.rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  async function startCenter() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "agent-team-keepalive-"));
    const web = path.join(base, "web");
    dirs.push(base);
    fs.mkdirSync(web, { recursive: true });
    fs.writeFileSync(path.join(web, "index.html"), "<html>ok</html>");
    const token = "a".repeat(48);
    const legacyToken = "b".repeat(48);
    const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
    fs.writeFileSync(
      path.join(base, "config.toml"),
      `[node]
enabled = false
[auth]
username = "u"
password = "p"
session_secret = "s"
[nodes.android]
label = "Android"
token_sha256 = "${sha256(token)}"
[nodes.legacy]
label = "Legacy"
token_sha256 = "${sha256(legacyToken)}"
`,
    );
    const center = new LocalCenter(0, base, web);
    const port = await (center as unknown as { listening: Promise<number> }).listening;
    return { center, port, token, legacyToken };
  }

  function openNode(port: number, id: string, token: string, keepalive?: string) {
    const headers: Record<string, string> = {
      "X-Agent-Node": id,
      Authorization: `Bearer ${token}`,
    };
    if (keepalive) headers["X-Agent-Node-Keepalive"] = keepalive;
    return new WebSocket(`ws://127.0.0.1:${port}/api/node`, { headers });
  }

  function parseJson(raw: WebSocket.RawData): Record<string, unknown> {
    const buf = Array.isArray(raw)
      ? Buffer.concat(raw)
      : Buffer.isBuffer(raw)
        ? raw
        : Buffer.from(raw);
    return JSON.parse(buf.toString()) as Record<string, unknown>;
  }

  it("attaches Android keepalive header without server pings while legacy nodes still get pinged", async () => {
    const { center, port, token, legacyToken } = await startCenter();
    const attachSpy = vi.spyOn(Channel.prototype, "attach");
    const android = openNode(port, "android", token, "channel-ack");
    const legacy = openNode(port, "legacy", legacyToken);
    try {
      await Promise.all([
        new Promise<void>((resolve, reject) => {
          android.once("open", () => resolve());
          android.once("error", reject);
        }),
        new Promise<void>((resolve, reject) => {
          legacy.once("open", () => resolve());
          legacy.once("error", reject);
        }),
      ]);

      await vi.waitFor(() => expect(attachSpy).toHaveBeenCalledTimes(2));
      const options = attachSpy.mock.calls.map(([, opt]) => opt?.clientKeepalive ?? false);
      expect(options).toContain(true);
      expect(options).toContain(false);

      // Complete handshake and verify Android receives an ACK for its idle probe.
      const hello = await new Promise<Record<string, unknown>>((resolve) => {
        android.once("message", (raw) => resolve(parseJson(raw)));
      });
      const ack = new Promise<Record<string, unknown>>((resolve) => {
        android.on("message", (raw) => {
          const msg = parseJson(raw);
          if (msg.ack === 1) resolve(msg);
        });
      });
      android.send(JSON.stringify({ epoch: crypto.randomUUID(), peer: hello.epoch, received: 0 }));
      android.send(JSON.stringify({ seq: 1, payload: null }));
      expect(await ack).toEqual({ ack: 1 });
    } finally {
      attachSpy.mockRestore();
      android.terminate();
      legacy.terminate();
      center.close();
    }
  });

  it("advertises browserVisibility, suppresses status broadcasts while hidden, and refreshes on visible", async () => {
    const { center, port } = await startCenter();
    let ws: WebSocket | undefined;
    try {
      const login = await fetch(`http://127.0.0.1:${port}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "username=u&password=p",
        redirect: "manual",
      });
      const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
      ws = new WebSocket(`ws://127.0.0.1:${port}/`, { headers: { Cookie: cookie } });
      const socket = ws;
      const received: Record<string, unknown>[] = [];
      socket.on("message", (raw) => received.push(parseJson(raw)));
      await vi.waitFor(() => expect(received.some((m) => m.type === "init")).toBe(true));
      const init = received.find((m) => m.type === "init") as {
        config: { capabilities?: { browserVisibility?: boolean } };
      };
      expect(init.config.capabilities?.browserVisibility).toBe(true);

      const internal = center as unknown as {
        uiClients: Set<WebSocket>;
        hiddenBrowsers: WeakMap<WebSocket, number>;
        broadcastSystemStatus(): void;
      };
      const serverSocket = [...internal.uiClients][0];
      socket.send(JSON.stringify({ type: "browser_visibility", visible: false }));
      await vi.waitFor(() => expect(internal.hiddenBrowsers.has(serverSocket)).toBe(true));
      const beforeHidden = received.filter((m) => m.type === "system_status").length;
      internal.broadcastSystemStatus();
      await new Promise((r) => setTimeout(r, 50));
      expect(received.filter((m) => m.type === "system_status").length).toBe(beforeHidden);

      socket.send(JSON.stringify({ type: "browser_visibility", visible: true }));
      await vi.waitFor(() =>
        expect(received.filter((m) => m.type === "system_status").length).toBe(beforeHidden + 1),
      );
    } finally {
      ws?.terminate();
      center.close();
    }
  });
});
