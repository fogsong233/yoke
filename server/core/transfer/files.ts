import { TransferFailure } from "yoke-wire/protocol/failure";
import {
  PDF_RAW_LIMIT,
  RAW_CHUNK_LIMIT,
  RAW_LIMIT,
  type FileQuery,
} from "yoke-wire/protocol/files";
import type { RemoteHost } from "../remote";
import type { TransferEndpoint } from "yoke-wire/protocol/transfer";
import type { ShareTarget, ShareInfo, SharedRead, ShareRef } from "yoke-wire/protocol/shares";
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

export type FileResult = {
  raw?: string;
  missing?: boolean;
  candidates?: string[];
  size?: number;
  head?: boolean;
  rangeUnsatisfiable?: boolean;
  start?: number;
  end?: number;
  mtimeMs?: number;
  etag?: string;
  isPdf?: boolean;
};

export function etagMatches(header: string | null | undefined, etag: string | undefined): boolean {
  if (!header || !etag) return false;
  const target = etag.trim().replace(/^W\//i, "");
  for (const part of header.split(",")) {
    const candidate = part.trim();
    if (candidate === "*") return true;
    if (candidate.replace(/^W\//i, "") === target) return true;
  }
  return false;
}

export function parseRangeRequestHeader(
  header: string | null | undefined,
): { kind: "range"; start: number; end: number } | { kind: "suffix"; length: number } | null {
  if (!header) return null;
  const match = /^bytes=([^,]+)$/i.exec(header.trim());
  if (!match) return null;
  const parts = /^(\d*)-(\d*)$/.exec(match[1].trim());
  if (!parts || (!parts[1] && !parts[2])) return null;
  if (!parts[1]) {
    const length = Number(parts[2]);
    if (!Number.isSafeInteger(length) || length <= 0) return null;
    return { kind: "suffix", length: Math.min(length, RAW_CHUNK_LIMIT) };
  }
  const start = Number(parts[1]);
  if (!Number.isSafeInteger(start) || start < 0) return null;
  if (!parts[2]) return { kind: "range", start, end: start + RAW_CHUNK_LIMIT - 1 };
  const end = Number(parts[2]);
  if (!Number.isSafeInteger(end) || end < start) return null;
  return { kind: "range", start, end: Math.min(end, start + RAW_CHUNK_LIMIT - 1) };
}

export async function requestFile(host: Pick<RemoteHost, "request">, request: FileQuery) {
  if (request.op === "/api/file/raw" && (request.head || request.range)) {
    const result = await host.request<FileResult>("file", request);
    if (result.size !== undefined && (!Number.isSafeInteger(result.size) || result.size < 0))
      throw Error("Not a regular file");
    if (result.size !== undefined && result.size > PDF_RAW_LIMIT)
      throw new TransferFailure("raw_too_large");
    if (result.raw) {
      const byteLength = Buffer.byteLength(result.raw, "base64");
      if (result.start !== undefined ? byteLength > RAW_CHUNK_LIMIT : byteLength >= RAW_LIMIT)
        throw new TransferFailure("raw_too_large");
    }
    return result;
  }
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
