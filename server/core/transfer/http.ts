import {
  shareId,
  shareRef,
  type FileTarget,
  type ShareTarget,
} from "agent-team-wire/protocol/shares";
import { negotiation } from "agent-team-wire/transport/signal";
import { negotiate, RelayDenied } from "agent-team-wire/transport/center";
import { PeerFailure, type PeerFailureCode } from "agent-team-wire/transport/route";
import { DeviceUnavailable } from "agent-team-wire/protocol/channel";
import {
  TRANSFER_CHUNK,
  transferRequest,
  type TransferEndpoint,
} from "agent-team-wire/protocol/transfer";

export const transferBodyLimit = 4 * Math.ceil(TRANSFER_CHUNK / 3) + 8192;

const errors = new Map<string, number>([
  ["File already exists", 409],
  ["Transfer busy", 409],
  ["Unexpected transfer offset", 409],
  ["Unknown or expired transfer", 410],
  ["Invalid transfer chunk", 400],
  ["Incomplete transfer", 409],
  ["Source changed", 409],
  ["Transfer checksum mismatch", 422],
  ["File exceeds transfer limit", 413],
  ["Too many transfers", 429],
  ["Channel already used", 409],
  ["Peer connection already exists", 409],
  ["Unknown workspace.", 404],
  ["Transfer access revoked", 403],
  ["Expected an unlinked regular file", 400],
  ["Invalid or private transfer name", 400],
  ["Private device configuration", 403],
  ["Search result changed. Search again.", 409],
  ["Linked or invalid transfer directory", 403],
  ["Private or linked workspace", 403],
]);

export function shareRequest(url: URL) {
  return ["device", "share", "version"].some((key) => url.searchParams.has(key));
}

export function shareTarget(url: URL, preview = false): ShareTarget | undefined {
  const keys = preview ? ["device", "share", "version", "path"] : ["device", "share", "version"];
  const params = url.searchParams;
  if (params.has("revision")) keys.push("revision");
  if (
    [...params.keys()].some((k) => !keys.includes(k)) ||
    keys.some((k) => params.getAll(k).length !== 1)
  )
    return;
  const device = shareId.safeParse(params.get("device"));
  const ref = shareRef.safeParse({
    share: params.get("share"),
    version: params.get("version"),
    ...(params.has("revision") && { revision: params.get("revision") }),
  });
  if (device.success && ref.success) return { device: device.data, ...ref.data };
}

export function transferTarget(url: URL): FileTarget | undefined {
  if (shareRequest(url)) return shareTarget(url);
  const ids = url.searchParams.getAll("ws");
  if (ids.length === 1 && ids[0] && [...url.searchParams.keys()].every((k) => k === "ws"))
    return ids[0];
}

export function transferError(e: unknown) {
  if (e instanceof PeerFailure) {
    const status: Record<PeerFailureCode, number> = {
      denied: 403,
      offline: 503,
      capacity: 429,
      relay_unavailable: 503,
      link_lost: 502,
      channel_lost: 502,
    };
    return { status: status[e.code], body: { code: e.code, error: e.message } };
  }
  if (e instanceof RelayDenied) return { status: 403, body: { code: "denied", error: e.message } };
  if (e instanceof SyntaxError) return { status: 400, body: { error: "Invalid JSON." } };
  if (e instanceof DeviceUnavailable)
    return { status: e.status, body: { code: "offline", error: e.message } };
  if (e instanceof Error && errors.has(e.message))
    return { status: errors.get(e.message)!, body: { error: e.message } };
  return {
    status: 502,
    body: { error: "File transfer failed. Check the path, permissions and device version." },
  };
}

export async function handleTransfer(
  url: URL,
  raw: Buffer,
  resolve: (workspace: FileTarget) => TransferEndpoint | undefined,
) {
  const ws = transferTarget(url);
  if (!ws) return { status: 400, body: { error: "Select one workspace." } };
  try {
    const body: unknown = JSON.parse(raw.toString("utf8"));
    const signal = negotiation.safeParse(body);
    if (signal.success) {
      const peer = resolve(ws)?.peer;
      if (!peer) return { status: 404, body: { error: "Unknown device." } };
      return { status: 200, body: await negotiate(peer, signal.data) };
    }
    const request = transferRequest.safeParse(body);
    if (!request.success) return { status: 400, body: { error: "Invalid file transfer request." } };
    const q = request.data;
    if (q.op === "create" && q.dir.toLowerCase().startsWith(".agent-team/"))
      return { status: 403, body: { error: "Choose a workspace folder." } };
    const endpoint = resolve(ws);
    if (!endpoint) return { status: 404, body: { error: "Unknown workspace." } };
    const reply = await endpoint(q);
    if ((reply.op === "open" || reply.op === "create") && endpoint.peer?.transferWindow)
      return { status: 200, body: { ...reply, transferWindow: endpoint.peer.transferWindow } };
    return { status: 200, body: reply };
  } catch (e) {
    return transferError(e);
  }
}
