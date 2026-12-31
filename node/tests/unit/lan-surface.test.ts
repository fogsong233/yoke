import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import type { NetworkInterfaceInfo } from "node:os";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { expect, it, vi } from "vitest";
import {
  surfaceLanReady,
  surfacePeerFrame,
  type SurfaceFrameMeta,
} from "yoke-wire/protocol/surface";
import { decodePeerPacket } from "yoke-wire/transport/peer-packet";
import { LanDesktop, lanInterfaces } from "../../src/surface/lan";

const origin = "https://studio.example.test";
const office = { hostId: "office-windows", surfaceId: "desktop:primary" };
const travel = { hostId: "travel-linux", surfaceId: "desktop:primary" };

it("excludes virtual interfaces even when they use an ordinary private subnet", () => {
  const nic = (address: string, family: "IPv4" | "IPv6" = "IPv4"): NetworkInterfaceInfo => {
    const shared = {
      address,
      cidr: `${address}/24`,
      netmask: "255.255.255.0",
      mac: "00:11:22:33:44:55",
      internal: false,
    };
    return family === "IPv4" ? { ...shared, family } : { ...shared, family, scopeid: 0 };
  };

  expect(
    lanInterfaces({
      "Wi-Fi": [nic("192.168.12.24"), nic("fe80::12", "IPv6")],
      Ethernet: [nic("169.254.1.42")],
      "vEthernet (WSL (Hyper-V firewall))": [nic("172.17.112.1")],
      docker0: [nic("172.17.0.1")],
      "Clash TUN": [nic("198.18.0.1")],
      Tailscale: [nic("100.75.63.22")],
      "Loopback Pseudo-Interface 1": [{ ...nic("127.0.0.1"), internal: true }],
    }).map(({ address }) => address),
  ).toEqual(["192.168.12.24", "100.75.63.22", "127.0.0.1"]);
});

it("streams frames and promoted input on a single TLS port and releases independent viewers", async () => {
  // This public test key is scoped to the isolated loopback TLS fixture.
  const key = fileURLToPath(new URL("../fixtures/lan/loopback-key.pem", import.meta.url));
  const certificate = fileURLToPath(new URL("../fixtures/lan/loopback-cert.pem", import.meta.url));
  const input = vi.fn();
  const payload = Uint8Array.of(255, 216, 255, 217);
  const captured = vi.fn(() => {
    const meta: SurfaceFrameMeta = {
      surfaceId: "desktop:primary",
      width: 3840,
      height: 2160,
      seq: captured.mock.calls.length,
      timestamp: Date.now(),
      tier: "direct",
      mime: "image/jpeg",
      bytes: payload.byteLength,
    };
    return Promise.resolve({ meta, data: payload, geometryEpoch: 4 });
  });
  const config = { key, certificate, port: 0 };
  const officeServer = new LanDesktop(config, origin, office, captured, input);
  const travelServer = new LanDesktop(config, origin, travel, captured, input);
  const sockets = new Set<WebSocket>();
  try {
    const ca = await readFile(certificate);
    const officeSession = randomUUID();
    const travelSession = randomUUID();
    officeServer.update([{ session: officeSession, active: false, renewal: 0 }]);
    travelServer.update([{ session: travelSession, active: false, renewal: 0 }]);
    const [one, two] = await Promise.all([
      officeServer.grant({
        type: "surface_lan",
        ...office,
        requestId: randomUUID(),
        session: officeSession,
      }),
      travelServer.grant({
        type: "surface_lan",
        ...travel,
        requestId: randomUUID(),
        session: travelSession,
      }),
    ]);
    const endpoint = (urls: string[]) => urls.find((url) => new URL(url).hostname === "127.0.0.1")!;
    const firstUrl = endpoint(one.endpoints);
    const secondUrl = endpoint(two.endpoints);
    function connect(url: string, from = origin) {
      const ws = new WebSocket(url, { ca, origin: from });
      ws.on("error", () => {});
      sockets.add(ws);
      return ws;
    }
    async function open(url: string, target: typeof office, ticket: string) {
      const ws = connect(url);
      await once(ws, "open");
      const challenge = randomUUID();
      const reply = once(ws, "message");
      ws.send(JSON.stringify({ type: "open", ...target, ticket, challenge }));
      const [data] = (await reply) as [Buffer, boolean];
      expect(surfaceLanReady.parse(JSON.parse(String(data)))).toEqual({
        type: "ready",
        ...target,
        challenge,
      });
      return ws;
    }
    const hostile = connect(firstUrl, "https://cross-site.example.test");
    await expect(once(hostile, "open")).rejects.toThrow();
    const wrong = connect(secondUrl);
    await once(wrong, "open");
    const rejected = once(wrong, "close");
    wrong.send(
      JSON.stringify({ type: "open", ...office, ticket: one.ticket, challenge: randomUUID() }),
    );
    expect((await rejected)[0]).toBe(1008);
    const [first, second] = await Promise.all([
      open(firstUrl, office, one.ticket),
      open(secondUrl, travel, two.ticket),
    ]);
    const reused = connect(firstUrl);
    await once(reused, "open");
    const replayed = once(reused, "close");
    reused.send(
      JSON.stringify({ type: "open", ...office, ticket: one.ticket, challenge: randomUUID() }),
    );
    expect((await replayed)[0]).toBe(1008);
    const click = {
      type: "surface_human_input",
      ...office,
      leaseId: "lease",
      geometryEpoch: 4,
      inputSeq: 1,
      input: { type: "click", x: 3792, y: 1421 },
    };
    async function frame(ws: WebSocket, hostId: string) {
      const reply = once(ws, "message");
      ws.send(JSON.stringify({ type: "next" }));
      const [data, binary] = (await reply) as [Buffer, boolean];
      expect(binary).toBe(true);
      const decoded = decodePeerPacket(data);
      expect(surfacePeerFrame.parse(decoded?.header)).toMatchObject({ hostId, geometryEpoch: 4 });
      expect(Array.from(decoded!.payload!)).toEqual(Array.from(payload));
    }
    first.send(JSON.stringify(click));
    await frame(first, office.hostId);
    expect(input).not.toHaveBeenCalled();
    const selected = once(first, "message");
    officeServer.update([{ session: officeSession, active: true, renewal: 1 }]);
    expect(JSON.parse(String((await selected)[0]))).toEqual({
      ...office,
      type: "selected",
      session: officeSession,
    });
    first.send(JSON.stringify(click));
    await frame(first, office.hostId);
    expect(input).toHaveBeenCalledExactlyOnceWith(click);
    const retired = once(first, "close");
    officeServer.update([]);
    await retired;
    await frame(second, travel.hostId);
    await officeServer.close();
    const closed = connect(firstUrl);
    await expect(once(closed, "open")).rejects.toThrow();
  } finally {
    for (const ws of sockets) ws.terminate();
    await Promise.all([officeServer.close(), travelServer.close()]);
  }
}, 15_000);
