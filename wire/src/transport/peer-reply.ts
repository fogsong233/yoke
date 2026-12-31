import type { IceServer } from "./route";

export const peerClientHeader = "X-Agent-Team-Peer-Client";
export const surfacePeerHeader = "X-Yoke-Surface-Peer";
export const dedicatedSurfacePeer = "dedicated";

export type PeerReply =
  { op: "description"; sdp: string; servers: IceServer[] } | { op: "ok" | "lost" | "unsupported" };

export function validSdp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 32768 &&
    value.startsWith("v=0") &&
    /^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel\s*$/m.test(value) &&
    value.match(/^m=/gm)?.length === 1 &&
    (value.match(/^a=candidate:/gm)?.length ?? 0) <= 64 &&
    /^a=fingerprint:sha-256 /m.test(value)
  );
}

export function validMediaSdp(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length > 65536 ||
    !value.startsWith("v=0") ||
    !/^a=fingerprint:sha-256 /m.test(value) ||
    (value.match(/^a=candidate:/gm)?.length ?? 0) > 128
  )
    return false;
  const mediaLines = value.match(/^m=.*$/gm) ?? [];
  if (mediaLines.length < 1 || mediaLines.length > 3) return false;
  let apps = 0;
  let videos = 0;
  let audios = 0;
  for (const line of mediaLines) {
    if (/^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel\s*$/.test(line)) apps++;
    else if (/^m=video \d+ UDP\/TLS\/RTP\/SAVPF [0-9]+(?: [0-9]+)*\s*$/.test(line)) videos++;
    else if (/^m=audio \d+ UDP\/TLS\/RTP\/SAVPF [0-9]+(?: [0-9]+)*\s*$/.test(line)) audios++;
    else return false;
  }
  return apps === 1 && videos <= 1 && audios <= 1;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validServer(server: unknown): server is IceServer {
  if (!object(server)) return false;
  const { urls, username, credential } = server;
  return (
    Object.keys(server).every((key) => ["urls", "username", "credential"].includes(key)) &&
    Array.isArray(urls) &&
    urls.length > 0 &&
    urls.length <= 16 &&
    urls.every(
      (url: unknown) =>
        typeof url === "string" && url.length <= 512 && /^(stun|turn|turns):/.test(url),
    ) &&
    (username === undefined || (typeof username === "string" && username.length <= 1024)) &&
    (credential === undefined || (typeof credential === "string" && credential.length <= 1024))
  );
}

export function validServers(value: unknown): value is IceServer[] {
  return Array.isArray(value) && value.length <= 8 && value.every(validServer);
}

export function parsePeerReply(value: unknown, allowMedia = false): PeerReply {
  if (object(value)) {
    const { op, sdp, servers } = value;
    const count = Object.keys(value).length;
    if (count === 1 && (op === "ok" || op === "lost" || op === "unsupported")) return { op };
    if (
      count === 3 &&
      op === "description" &&
      typeof sdp === "string" &&
      (allowMedia ? validMediaSdp(sdp) : validSdp(sdp)) &&
      validServers(servers)
    )
      return { op, sdp, servers };
  }
  throw Error("Invalid peer reply");
}
