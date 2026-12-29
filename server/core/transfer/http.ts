import {
  shareId,
  shareRef,
  type FileTarget,
  type ShareTarget,
} from "agent-team-wire/protocol/shares";
import { negotiation } from "agent-team-wire/transport/signal";
import { negotiate, RelayDenied } from "agent-team-wire/transport/center";
import {
  PeerFailure,
  TransferFailure,
  type PeerFailureCode,
  type TransferFailureCode,
} from "agent-team-wire/protocol/failure";
import { DeviceUnavailable } from "agent-team-wire/protocol/channel";
import {
  TRANSFER_CHUNK,
  transferRequest,
  type TransferEndpoint,
} from "agent-team-wire/protocol/transfer";

export const transferBodyLimit = 4 * Math.ceil(TRANSFER_CHUNK / 3) + 8192;

const failureStatus: Record<TransferFailureCode | PeerFailureCode, number> = {
  denied: 403,
  offline: 503,
  capacity: 429,
  relay_unavailable: 503,
  link_lost: 502,
  channel_lost: 502,
  channel_used: 409,
  link_exists: 409,
  file_exists: 409,
  busy: 409,
  invalid_offset: 409,
  expired: 410,
  invalid_chunk: 400,
  incomplete: 409,
  source_changed: 409,
  checksum: 422,
  too_large: 413,
  too_many: 429,
  workspace_missing: 404,
  not_regular: 400,
  invalid_name: 400,
  private_configuration: 403,
  stale_search: 409,
  invalid_directory: 403,
  private_workspace: 403,
  raw_too_large: 413,
  invalid_request: 400,
  failed: 502,
};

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

export function transferError(error: unknown) {
  if (error instanceof DeviceUnavailable)
    return { status: error.status, body: { code: "offline", error: error.message } };
  const failure =
    error instanceof PeerFailure || error instanceof TransferFailure
      ? error
      : error instanceof RelayDenied
        ? new PeerFailure("denied", error.message)
        : error instanceof SyntaxError
          ? new TransferFailure("invalid_request", "Invalid JSON.")
          : new TransferFailure("failed");
  return {
    status: failureStatus[failure.code],
    body: { code: failure.code, error: failure.message },
  };
}

export async function handleTransfer(
  url: URL,
  raw: Buffer,
  resolve: (workspace: FileTarget) => TransferEndpoint | undefined,
) {
  const ws = transferTarget(url);
  if (!ws) return transferError(new TransferFailure("invalid_request", "Select one workspace."));
  try {
    const body: unknown = JSON.parse(raw.toString("utf8"));
    const signal = negotiation.safeParse(body);
    if (signal.success) {
      const peer = resolve(ws)?.peer;
      if (!peer) return transferError(new TransferFailure("workspace_missing", "Unknown device."));
      return { status: 200, body: await negotiate(peer, signal.data) };
    }
    const request = transferRequest.safeParse(body);
    if (!request.success) return transferError(new TransferFailure("invalid_request"));
    const q = request.data;
    if (q.op === "create" && q.dir.toLowerCase().startsWith(".agent-team/"))
      return transferError(new PeerFailure("denied", "Choose a workspace folder."));
    const endpoint = resolve(ws);
    if (!endpoint) return transferError(new TransferFailure("workspace_missing"));
    const reply = await endpoint(q);
    if ((reply.op === "open" || reply.op === "create") && endpoint.peer?.transferWindow)
      return { status: 200, body: { ...reply, transferWindow: endpoint.peer.transferWindow } };
    return { status: 200, body: reply };
  } catch (e) {
    return transferError(e);
  }
}
