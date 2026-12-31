import { randomUUID, randomBytes } from "node:crypto";
import { it, expect, vi } from "vitest";
import { nodeRtc } from "../../src/transport/rtc";
import { connectClient } from "yoke-wire/transport/client";
import { negotiate, RelayDenied, connectPeers } from "yoke-wire/transport/center";
import { PeerSession } from "yoke-wire/transport/session";
import { iceProvider } from "yoke-wire/transport/ice";
import { negotiation, type SignalCommand } from "yoke-wire/transport/signal";
import { LinkLost } from "yoke-wire/transport/route";
import { setupTime } from "yoke-wire/transport/pool";
import type { RtcFactory } from "yoke-wire/transport/peer";

const direct = iceProvider({ AGENT_TEAM_STUN: "" });

it("releases the native peer when a file offer is abandoned before the ICE answer", async () => {
  vi.useFakeTimers();
  const close = vi.fn();
  const sdp = "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=candidate:host\r\n";
  const factory: RtcFactory = () => ({
    close,
    iceGatheringState: "complete",
    iceConnectionState: "new",
    onicecandidate: null,
    oniceconnectionstatechange: null,
    onicegatheringstatechange: null,
    ondatachannel: null,
    localDescription: { type: "offer", sdp },
    createOffer: () => Promise.resolve({ type: "offer", sdp }),
    createAnswer: () => Promise.resolve({ type: "answer", sdp }),
    setLocalDescription: async () => {},
    setRemoteDescription: async () => {},
    createDataChannel: () => ({
      label: "transfer-v1",
      readyState: "connecting",
      close: vi.fn(),
      send: vi.fn(),
      binaryType: "arraybuffer",
      bufferedAmount: 0,
      onopen: null,
      onclose: null,
      onerror: null,
      onmessage: null,
    }),
  });
  const session = new PeerSession(
    () => Promise.resolve(factory),
    (block) => Promise.resolve(block),
  );
  try {
    const id = randomUUID();
    expect(await session.command({ op: "offer", id, route: "direct", servers: [] })).toEqual({
      op: "description",
      sdp,
    });
    await vi.advanceTimersByTimeAsync(setupTime);
    expect(close).toHaveBeenCalledOnce();
    expect(await session.command({ op: "accept", id, route: "direct", sdp })).toEqual({
      op: "lost",
    });
  } finally {
    session.close();
    vi.useRealTimers();
  }
});

it("exchanges fragmented application data on a real client connection without a file or HTTP", async () => {
  const controller = new AbortController();
  const receiver = new PeerSession(nodeRtc, ({ offset, data }) =>
    Promise.resolve({
      offset,
      data: data.reverse(),
    }),
  );
  const changed = vi.fn();
  const remote = { ice: direct, command: (q: SignalCommand) => receiver.command(q) };
  const client = connectClient(
    await nodeRtc(),
    randomUUID(),
    controller.signal,
    (q) => negotiate(remote, negotiation.parse(q)),
    changed,
  );
  try {
    const payload = randomBytes(110000);
    const first = await client.exchange(1, payload);
    expect(payload.reverse().equals(first.data)).toBe(true);
    expect((await client.exchange(2, Uint8Array.of(1, 2))).data).toEqual(Uint8Array.of(2, 1));
    expect(changed.mock.calls).toEqual([["direct"]]);
    controller.abort();
    await expect(client.exchange(3)).rejects.toThrow(LinkLost);
  } finally {
    client.close();
    receiver.close();
  }
});

it("connects two devices using only signaling and reuses the path", async () => {
  const source = new PeerSession(nodeRtc, (block) => Promise.resolve(block));
  const target = new PeerSession(nodeRtc, (block) => Promise.resolve(block));
  const endpoint = (peer: PeerSession) => ({
    ice: direct,
    command: vi.fn((q: SignalCommand) => peer.command(q)),
  });
  const a = endpoint(source),
    b = endpoint(target);
  const path = connectPeers(a, b, randomUUID(), randomUUID(), () => {});
  try {
    for (const n of [1, 2]) {
      const data = randomBytes(65536);
      const result = await path.run(data.length, ({ route }) => source.exchange(route, n, data));
      expect(data.equals(result.data)).toBe(true);
    }
    expect(a.command.mock.calls.map(([q]) => q.op)).toEqual(["answer"]);
    expect(b.command.mock.calls.map(([q]) => q.op)).toEqual(["offer", "accept"]);
  } finally {
    path.close();
    source.close();
    target.close();
  }
});

it("waits for a discarded relay to close before replacing a failed direct path", async () => {
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  let finishDrop!: () => void;
  const drop = new Promise<void>((resolve) => {
    finishDrop = resolve;
  });
  const sdp =
    "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 x\r\n";
  let offers = 0;
  const endpoint = {
    ice: () => Promise.resolve([]),
    command: async (q: SignalCommand) => {
      if (q.op === "offer" && q.route === "relay") offers++;
      if (q.op === "offer" || q.op === "answer") return { op: "description", sdp };
      if (q.op === "probe")
        return { op: "probe", rtt: q.route === "relay" ? 420 : 350, bytesPerSecond: 1000000 };
      if (q.op === "drop" && q.route === "relay") await drop;
      return { op: "ok" };
    },
  };
  const path = connectPeers(endpoint, endpoint, randomUUID(), randomUUID(), () => {});
  try {
    for (let n = 0; n < 3; n++) await path.run(1, () => Promise.resolve((now += 350)));
    const result = path.run(1, ({ route }) =>
      route === "direct" ? Promise.reject(new LinkLost()) : Promise.resolve(route),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(offers).toBe(1);
    finishDrop();
    expect(await result).toBe("relay");
    expect(offers).toBe(2);
  } finally {
    finishDrop();
    path.close();
    clock.mockRestore();
  }
});

it("denies relay before issuing credentials and checks access again after issuance", async () => {
  const request = { op: "offer", route: "relay", id: randomUUID() } as const;
  const ice = vi.fn(direct);
  const command = vi.fn(() => Promise.resolve({ op: "lost" }));
  await expect(negotiate({ ice, command }, request)).rejects.toThrow(RelayDenied);
  expect(ice).not.toHaveBeenCalled();
  let allowed = true;
  command.mockResolvedValue({ op: "ok" });
  ice.mockImplementationOnce(() => {
    allowed = false;
    return Promise.resolve([]);
  });
  await expect(
    negotiate({ ice, command }, request, () => {
      if (!allowed) throw Error("revoked");
    }),
  ).rejects.toThrow("revoked");
  expect(command.mock.calls).toEqual([
    [{ op: "authorizeRelay", id: request.id }],
    [{ op: "authorizeRelay", id: request.id }],
  ]);
});

it("isolates each center's STUN and TURN settings", async () => {
  const options = {
    AGENT_TEAM_STUN: "stun:first.test",
    TURN_URLS: "turn:first.test",
    TURN_SECRET: "first",
  };
  const a = iceProvider(options);
  Object.assign(options, {
    AGENT_TEAM_STUN: "stun:second.test",
    TURN_URLS: "turn:second.test",
    TURN_SECRET: "second",
  });
  const b = iceProvider(options);
  expect(await a("direct")).toEqual([{ urls: ["stun:first.test"] }]);
  expect(await b("direct")).toEqual([{ urls: ["stun:second.test"] }]);
  expect((await a("relay"))[0].urls).toEqual(["turn:first.test"]);
  expect((await b("relay"))[0].urls).toEqual(["turn:second.test"]);
});
