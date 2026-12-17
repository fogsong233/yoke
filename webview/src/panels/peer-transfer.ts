import type { FileTarget } from "../../../service/src/protocol/shares";
import { connectClient } from "../../../service/src/transport/client";
import type { RtcFactory } from "../../../service/src/transport/peer";
import {
  LinkLost,
  type IceServer,
  type Route,
  type StatusCallback,
} from "../../../service/src/transport/route";
import type { Negotiation, Negotiated } from "../../../service/src/transport/signal";
import { peerClientHeaders, pooledTransfer } from "./browser-peer-pool";
export { hasReadyPeer, peerClientHeaders } from "./browser-peer-pool";

export async function readRoundTrip(connection: RTCPeerConnection) {
  const report = await connection.getStats();
  let nominated: number | undefined;
  let selected: string | undefined;
  report.forEach((item: RTCStats & RTCIceCandidatePairStats & RTCTransportStats) => {
    if (item.type === "transport" && item.selectedCandidatePairId)
      selected = item.selectedCandidatePairId;
    if (item.type === "candidate-pair" && item.nominated && item.state === "succeeded")
      nominated = item.currentRoundTripTime;
  });
  const pair = selected
    ? (report.get(selected) as RTCIceCandidatePairStats | undefined)
    : undefined;
  const seconds = pair?.currentRoundTripTime ?? nominated;
  return seconds !== undefined && Number.isFinite(seconds) && seconds >= 0
    ? seconds * 1000
    : undefined;
}

async function roundTrip(connection?: RTCPeerConnection) {
  if (!connection) return;
  return Promise.race([
    readRoundTrip(connection).catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(resolve, 200)),
  ]);
}

export function legacyPeerTransfer(
  url: string,
  id: string,
  signal: AbortSignal,
  changed: StatusCallback,
) {
  async function post(q: Negotiation): Promise<Negotiated> {
    const response = await fetch(url, {
      method: "POST",
      mode: "same-origin",
      signal,
      headers: { "Content-Type": "application/json", ...peerClientHeaders() },
      body: JSON.stringify(q),
    });
    const reply = (await response.json()) as {
      op?: string;
      sdp?: string;
      servers?: IceServer[];
      error?: string;
    };
    if (!response.ok || reply.op !== q.op) {
      if (response.status === 502 && reply.error === "WebRTC connection lost") throw new LinkLost();
      throw Error(reply.error ?? "Peer negotiation failed");
    }
    if (reply.op === "accept") return { op: "accept" };
    if (!reply.sdp || !reply.servers) throw Error("Invalid peer offer");
    return { op: "offer", sdp: reply.sdp, servers: reply.servers };
  }
  const connections = new Map<Route, RTCPeerConnection>();
  const browser: RtcFactory = (config) => {
    const connection = new RTCPeerConnection(config);
    connections.set(config.iceTransportPolicy === "relay" ? "relay" : "direct", connection);
    return connection as unknown as ReturnType<RtcFactory>;
  };
  const client = connectClient(browser, id, signal, post, changed, (route) =>
    changed(route === "direct" ? "connecting" : "relaying"),
  );
  return {
    close: () => client.close(),
    roundTrip: (route: Route) => roundTrip(connections.get(route)),
    async write(offset: number, bytes: Uint8Array) {
      const reply = await client.exchange(offset, bytes);
      if (reply.data.length || reply.tag) throw Error("Invalid upload receipt");
      return { offset: offset + bytes.length };
    },
    async read(offset: number, bytes: number) {
      const { data, tag } = await client.exchange(offset, undefined, bytes);
      return { offset, data, sha256: tag };
    },
  };
}

export function peerTransfer(
  url: string,
  id: string,
  signal: AbortSignal,
  changed: StatusCallback,
  target?: { ws: FileTarget; hostId?: string },
) {
  const single = () => legacyPeerTransfer(url, id, signal, changed);
  if (!target) return single();
  const client = pooledTransfer(target.ws, target.hostId, id, signal, changed, single);
  return {
    read: client.read,
    write: client.write,
    close: () => client.close(),
    roundTrip(route: Route) {
      const previous = client.legacy();
      if (previous) return previous.roundTrip(route);
      const path = client.path();
      return roundTrip(path?.route === route ? path.connection : undefined);
    },
  };
}
