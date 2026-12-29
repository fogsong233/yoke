import { afterEach, expect, it, vi } from "vitest";
import { closePeerConnections, pooledTransfer } from "../src/transport/browser-peer-pool";

const sdp =
  "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=candidate:local typ host\r\na=fingerprint:sha-256 f\r\n";

afterEach(() => {
  closePeerConnections();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([
  [403, "link_lost", "denied"],
  [401, "capacity", "denied"],
  [410, "expired", "expired"],
  [410, "link_lost", "expired"],
  [410, "channel_lost", "expired"],
  [410, "capacity", "expired"],
  [410, "relay_unavailable", "expired"],
  [409, "link_lost", "failed"],
  [409, "channel_lost", "failed"],
  [409, "offline", "failed"],
  [409, "file_exists", "file_exists"],
] as const)(
  "stops an active transfer when renewal returns %i, without rebinding",
  async (status, code, expected) => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "RTCPeerConnection",
      class {
        iceGatheringState = "complete";
        iceConnectionState = "connected";
        localDescription = { sdp };
        createDataChannel() {
          return { readyState: "open", bufferedAmount: 0, close() {}, send() {} };
        }
        setRemoteDescription() {}
        setLocalDescription() {}
        createAnswer() {
          return { sdp };
        }
        close() {}
      },
    );
    const requests: string[] = [];
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      if (typeof init.body !== "string") throw Error("Expected a signaling request");
      const { op } = JSON.parse(init.body) as { op: string };
      requests.push(op);
      if (requests.includes("keep"))
        return Promise.resolve(Response.json({ code, error: "Translated" }, { status }));
      return Promise.resolve(
        Response.json(op === "offer" ? { op: "description", sdp, servers: [] } : { op: "ok" }),
      );
    });
    const legacy = vi.fn();
    const client = pooledTransfer(
      "ws",
      "host",
      "file",
      new AbortController().signal,
      vi.fn(),
      legacy,
    );
    try {
      const reading = expect(client.read(0, 1)).rejects.toMatchObject({ code: expected });
      await vi.advanceTimersByTimeAsync(0);
      expect(requests).toEqual(["offer", "accept", "bind"]);
      await vi.advanceTimersByTimeAsync(6500);
      await reading;
      await expect(client.read(0, 1)).rejects.toMatchObject({ code: expected });
      expect(requests).toEqual(["offer", "accept", "bind", "keep"]);
      expect(legacy).not.toHaveBeenCalled();
    } finally {
      client.close();
    }
  },
);
