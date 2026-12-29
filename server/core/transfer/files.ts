import { TransferFailure } from "agent-team-wire/protocol/failure";
import { RAW_LIMIT, type FileQuery } from "agent-team-wire/protocol/files";
import type { RemoteHost } from "../remote";
import type { TransferEndpoint } from "agent-team-wire/protocol/transfer";
import type { ShareTarget, ShareInfo, SharedRead, ShareRef } from "agent-team-wire/protocol/shares";
import { remoteEndpoint } from "./copy";

export type ShareDevice = {
  read: (input: SharedRead) => Promise<unknown>;
  endpoint: (ref: ShareRef, principal: string) => TransferEndpoint;
};

export function sharedDevice(
  target: ShareTarget,
  host?: RemoteHost,
  local?: ShareDevice & { shares: ShareInfo[] },
): ShareDevice | undefined {
  const shares = host ? host.settings.shares : local?.shares;
  if (!shares?.some((s) => s.id === target.share && s.version === target.version)) return;
  if (!host) return local;
  if (!host.connected || host.id !== target.device || host.settings.peerPool !== 1) return;
  return {
    read: (input) => host.request("shared_file", input),
    endpoint: (ref, principal) => remoteEndpoint(host, "", undefined, principal, ref),
  };
}

type FileResult = { raw?: string; missing?: boolean; candidates?: string[]; size?: number };

export async function requestFile(host: Pick<RemoteHost, "request">, request: FileQuery) {
  if (request.op === "/api/file/raw") {
    // Older nodes encode the entire file in one replayable WebSocket message.
    const preview = await host.request<FileResult>("file", { ...request, op: "/api/file" });
    if (preview.missing) return preview;
    if (preview.size === undefined || !Number.isSafeInteger(preview.size) || preview.size < 0)
      throw Error("Not a regular file");
    if (preview.size >= RAW_LIMIT) throw new TransferFailure("raw_too_large");
  }
  const result = await host.request<FileResult>("file", request);
  if (result.raw && Buffer.byteLength(result.raw, "base64") >= RAW_LIMIT)
    throw new TransferFailure("raw_too_large");
  return result;
}
