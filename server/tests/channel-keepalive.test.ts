import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { Channel } from "agent-team-wire/protocol/channel";
import { LocalCenter } from "../local/center";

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
