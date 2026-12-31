import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocketClient, { WebSocketServer } from "ws";
import { expect, it, vi } from "vitest";
import { ExecutionNode } from "../../../scripts/device-runtime";
import { nodeRtc } from "../../src/transport/rtc";
import { Server } from "../../../scripts/local-center";
import { MultiplexPeer } from "yoke-wire/transport/multiplex";
import { receivePeerPacket } from "yoke-wire/transport/peer-packet";
import { parsePeerReply, peerClientHeader } from "yoke-wire/transport/peer-reply";

const SAMPLE_JPEG = Buffer.from([
  255, 216, 255, 192, 0, 11, 8, 1, 104, 2, 128, 1, 1, 17, 0, 255, 217,
]);

type WireMessage = Record<string, unknown>;

class JsonSocketClient {
  private readonly queue: WireMessage[] = [];
  private readonly waiters: Array<{
    match: (msg: WireMessage) => boolean;
    resolve: (msg: WireMessage) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  constructor(readonly ws: WebSocketClient) {
    ws.on("message", (raw) => {
      const msg = JSON.parse(
        (Array.isArray(raw)
          ? Buffer.concat(raw)
          : Buffer.isBuffer(raw)
            ? raw
            : Buffer.from(raw)
        ).toString("utf8"),
      ) as WireMessage;
      for (let i = 0; i < this.waiters.length; i++) {
        const waiter = this.waiters[i];
        if (waiter.match(msg)) {
          this.waiters.splice(i, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(msg);
          return;
        }
      }
      this.queue.push(msg);
    });
    ws.on("close", () => {
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(Error("Socket closed before expected message"));
      }
    });
  }

  send(msg: WireMessage) {
    this.ws.send(JSON.stringify(msg));
  }

  waitFor(
    match: (msg: WireMessage) => boolean,
    label = "Center socket message",
    timeoutMs = 6000,
  ): Promise<WireMessage> {
    const existing = this.queue.findIndex(match);
    if (existing >= 0) return Promise.resolve(this.queue.splice(existing, 1)[0]);
    return new Promise((resolve, reject) => {
      const entry = {
        match,
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(entry);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(Error(`Timed out waiting for ${label}`));
        }, timeoutMs),
      };
      this.waiters.push(entry);
    });
  }

  close() {
    this.ws.terminate();
  }
}

async function postPeer(port: number, hostId: string, page: string, body: object, cookie?: string) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    [peerClientHeader]: page,
  };
  if (cookie) headers.cookie = cookie;
  const response = await fetch(
    `http://127.0.0.1:${port}/api/peer?${new URLSearchParams({ surfaceHost: hostId }).toString()}`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    },
  );
  expect(response.ok).toBe(true);
  return parsePeerReply(await response.json());
}

it.each([
  ["local", "Snapshot"],
  ["remote", "Snapshot"],
  ["remote", "Direct"],
] as const)(
  "runs %s Center surface controls through the %s route and fake CDP",
  async (mode, route) => {
    const root = mkdtempSync(path.join(tmpdir(), "surface-browser-e2e-"));
    const cdp = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    let center: Server | undefined;
    let node: ExecutionNode | undefined;
    let client: JsonSocketClient | undefined;
    let secondViewer: JsonSocketClient | undefined;
    let peer: MultiplexPeer | undefined;
    let peerChannel: ReturnType<MultiplexPeer["open"]> | undefined;
    const commands: string[] = [];

    cdp.on("connection", (connection) => {
      connection.on("message", (data: Buffer) => {
        const { id, method, params } = JSON.parse(data.toString()) as {
          id: number;
          method: string;
          params?: { clip?: { scale: number } };
        };
        commands.push(method);
        let result: object = {};
        if (method === "Target.createTarget") result = { targetId: "tab" };
        if (method === "Target.attachToTarget") result = { sessionId: "page" };
        if (method === "Page.getLayoutMetrics")
          result = {
            cssVisualViewport: { clientWidth: 1280, clientHeight: 720, pageX: 0, pageY: 0 },
          };
        if (method === "Page.captureScreenshot") {
          expect(params?.clip?.scale).toBe(route === "Snapshot" ? 0.5 : 1);
          result = { data: SAMPLE_JPEG.toString("base64") };
        }
        connection.send(JSON.stringify({ id, result }));
      });
    });

    try {
      await once(cdp, "listening");
      const address = cdp.address();
      if (!address || typeof address === "string") throw Error("Missing CDP listener");
      const token = randomBytes(32).toString("base64url");
      const live = `[live_browser]\nmode="attach"\nws_endpoint="ws://127.0.0.1:${address.port}/cdp"\n`;
      const config =
        mode === "local"
          ? live
          : `[node]\nenabled=false\n[auth]\nusername="tester"\npassword="surface-test"\n` +
            `session_secret="${token}"\n[nodes.desktop]\nlabel="Desktop"\n` +
            `token_sha256="${createHash("sha256").update(token).digest("hex")}"\n`;
      writeFileSync(path.join(root, "config.toml"), config);
      vi.stubEnv("AGENT_TEAM_HOST", "127.0.0.1");
      center = new Server(0, root, root, { AGENT_TEAM_STUN: "" });
      const port = await center.listening;
      let cookie: string | undefined;
      if (mode === "remote") {
        const login = await fetch(`http://127.0.0.1:${port}/login`, {
          method: "POST",
          body: new URLSearchParams({ username: "tester", password: "surface-test" }),
          redirect: "manual",
        });
        cookie = login.headers.get("set-cookie")?.split(";")[0];
        expect(cookie).toBeDefined();
        const base = path.join(root, "device");
        mkdirSync(base);
        writeFileSync(
          path.join(base, "config.toml"),
          `[server]\nenabled=false\n[node]\nid="desktop"\nurl="ws://127.0.0.1:${port}/api/node"\ntoken="${token}"\n` +
            live,
        );
        node = new ExecutionNode(base);
      }

      const hostId = mode === "local" ? "local" : "desktop";
      const surfaceId = "browser:default";
      const ws = new WebSocketClient(
        `ws://127.0.0.1:${port}`,
        cookie ? { headers: { cookie } } : {},
      );
      client = new JsonSocketClient(ws);
      await once(ws, "open");

      await vi.waitFor(
        async () => {
          const requestId = randomUUID();
          client!.send({ type: "surface_list", requestId });
          const reply = await client!.waitFor(
            (msg) => msg.type === "surface_list" && msg.requestId === requestId,
            "surface_list",
            2000,
          );
          const surfaces = reply.surfaces as Array<{
            hostId: string;
            id: string;
            available: boolean;
          }>;
          expect(surfaces).toContainEqual(
            expect.objectContaining({ hostId, id: surfaceId, available: true }),
          );
        },
        { timeout: 6000, interval: 100 },
      );

      expect(cdp.clients.size).toBe(0);

      if (route === "Direct") {
        const rtc = await nodeRtc();
        const page = randomUUID();
        const link = randomUUID();
        const channelId = randomUUID();
        const offer = await postPeer(
          port,
          hostId,
          page,
          { op: "offer", link, route: "direct" },
          cookie,
        );
        if (offer.op !== "description") throw Error("Expected SDP offer");
        peer = new MultiplexPeer(rtc, "direct", offer.servers, () => {});
        const answer = await peer.describe(offer.sdp);
        const accepted = await postPeer(
          port,
          hostId,
          page,
          { op: "accept", link, sdp: answer },
          cookie,
        );
        expect(accepted.op).toBe("ok");
        await peer.ready();

        const peerPackets: Array<string | ArrayBuffer> = [];
        peerChannel = peer.open(
          channelId,
          () => {},
          receivePeerPacket((packet) => peerPackets.push(packet)),
        );
        await peerChannel.ready();

        client.send({
          type: "surface_watch",
          requestId: randomUUID(),
          hostId,
          surfaceId,
          tier: "direct",
          peer: { page, link, channel: channelId },
        });
        await vi.waitFor(
          () => {
            expect(commands).toContain("Page.captureScreenshot");
            expect(
              peerPackets.some(
                (packet) => typeof packet === "string" && packet.includes('"surface_frame"'),
              ),
            ).toBe(true);
            expect(
              peerPackets.some(
                (packet) =>
                  packet instanceof ArrayBuffer && Buffer.from(packet).equals(SAMPLE_JPEG),
              ),
            ).toBe(true);
          },
          { timeout: 6000 },
        );
        const secondSocket = new WebSocketClient(`ws://127.0.0.1:${port}`, {
          headers: { cookie: cookie! },
        });
        secondViewer = new JsonSocketClient(secondSocket);
        await once(secondSocket, "open");
        const secondId = randomUUID();
        const received: Array<string | ArrayBuffer> = [];
        const secondChannel = peer.open(
          secondId,
          () => {},
          receivePeerPacket((packet) => received.push(packet)),
        );
        await secondChannel.ready();
        secondViewer.send({
          type: "surface_watch",
          requestId: randomUUID(),
          hostId,
          surfaceId,
          tier: "direct",
          peer: { page, link, channel: secondId },
        });
        await vi.waitFor(
          () =>
            expect(
              received.some(
                (packet) =>
                  packet instanceof ArrayBuffer && Buffer.from(packet).equals(SAMPLE_JPEG),
              ),
            ).toBe(true),
          { timeout: 6000 },
        );
        secondChannel.close();
        secondViewer.close();
        secondViewer = undefined;
      } else {
        client.send({
          type: "surface_watch",
          requestId: randomUUID(),
          hostId,
          surfaceId,
          tier: "server",
        });
        const snapId = randomUUID();
        client.send({ type: "surface_snapshot", hostId, surfaceId, requestId: snapId });
        const frame = await client.waitFor(
          (msg) => msg.type === "surface_frame" && msg.requestId === snapId,
          "surface_frame snapshot",
          6000,
        );
        expect(commands).toContain("Page.captureScreenshot");
        expect(frame).toMatchObject({
          type: "surface_frame",
          hostId,
          data: SAMPLE_JPEG.toString("base64"),
        });
        expect(frame.meta).toMatchObject({
          surfaceId,
          tier: "server",
          mime: "image/jpeg",
        });
      }

      client.send({
        type: "surface_lease_grant",
        hostId,
        surfaceId,
        holder: "human",
        ttlMs: 30000,
      });
      const humanState = await client.waitFor(
        (msg) =>
          msg.type === "surface_state" &&
          (msg.surface as { controlMode?: string; lease?: { holder?: string } } | undefined)
            ?.controlMode === "human",
      );
      const leaseId = (humanState.surface as { lease?: { leaseId?: string } }).lease?.leaseId;
      expect(typeof leaseId).toBe("string");

      client.send({
        type: "surface_human_input",
        inputSeq: 1,
        hostId,
        surfaceId,
        leaseId,
        input: { type: "nav", action: "reload" },
      });
      await vi.waitFor(() => expect(commands).toContain("Page.reload"), { timeout: 6000 });

      client.send({
        type: "surface_lease_revoke",
        hostId,
        surfaceId,
        leaseId,
        reason: "Hand back to AI",
      });
      await client.waitFor(
        (msg) =>
          msg.type === "surface_state" &&
          (msg.surface as { controlMode?: string } | undefined)?.controlMode === "idle",
        "idle before AI handback",
      );

      client.send({
        type: "surface_lease_grant",
        hostId,
        surfaceId,
        holder: "ai",
        ttlMs: 30000,
      });
      await client.waitFor(
        (msg) =>
          msg.type === "surface_state" &&
          (msg.surface as { controlMode?: string } | undefined)?.controlMode === "ai",
        "AI control state",
      );

      client.send({
        type: "surface_lease_revoke",
        hostId,
        surfaceId,
        reason: "Emergency stop",
      });
      await client.waitFor(
        (msg) =>
          msg.type === "surface_state" &&
          (msg.surface as { controlMode?: string } | undefined)?.controlMode === "idle",
        "idle after emergency stop",
      );

      client.send({ type: "surface_unwatch", hostId, surfaceId });
      client.send({ type: "surface_list", hostId, requestId: "after-unwatch" });
      await client.waitFor((msg) => msg.requestId === "after-unwatch");
      expect(cdp.clients.size).toBe(1);
      expect(commands).not.toContain("Target.closeTarget");
      client.send({
        type: "surface_watch",
        requestId: randomUUID(),
        hostId,
        surfaceId,
        tier: "server",
      });
      client.send({ type: "surface_list", hostId, requestId: "after-rewatch" });
      await client.waitFor((msg) => msg.requestId === "after-rewatch");
      expect(commands.filter((c) => c === "Target.createTarget")).toHaveLength(1);
      client.send({ type: "surface_unwatch", hostId, surfaceId });
      if (node) {
        node.close();
        node = undefined;
      } else {
        center.close();
        center = undefined;
      }
      await vi.waitFor(() => expect(cdp.clients.size).toBe(0), { timeout: 6000 });
      expect(commands).toContain("Target.closeTarget");
    } finally {
      secondViewer?.close();
      peerChannel?.close();
      peer?.close();
      client?.close();
      node?.close();
      center?.close();
      for (const socket of cdp.clients) socket.terminate();
      await new Promise<void>((resolve) => cdp.close(() => resolve()));
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true, maxRetries: 4 });
    }
  },
  12000,
);
