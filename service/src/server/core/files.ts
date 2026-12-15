import { RAW_LIMIT, RAW_TOO_LARGE, type FileQuery } from "../../protocol/files";
import type { RemoteHost } from "./remote";

type FileResult = { raw?: string; missing?: boolean; candidates?: string[]; size?: number };

export async function requestFile(host: Pick<RemoteHost, "request">, request: FileQuery) {
  if (request.op === "/api/file/raw") {
    // Older nodes encode the entire file in one replayable WebSocket message.
    const preview = await host.request<FileResult>("file", { ...request, op: "/api/file" });
    if (preview.missing) return preview;
    if (preview.size === undefined || !Number.isSafeInteger(preview.size) || preview.size < 0)
      throw Error("Not a regular file");
    if (preview.size >= RAW_LIMIT) throw Error(RAW_TOO_LARGE);
  }
  const result = await host.request<FileResult>("file", request);
  if (result.raw && Buffer.byteLength(result.raw, "base64") >= RAW_LIMIT)
    throw Error(RAW_TOO_LARGE);
  return result;
}
