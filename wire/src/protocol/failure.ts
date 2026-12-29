import { RAW_TOO_LARGE } from "./files";

const transferMessages = {
  file_exists: "File already exists",
  busy: "Transfer busy",
  invalid_offset: "Unexpected transfer offset",
  expired: "Unknown or expired transfer",
  invalid_chunk: "Invalid transfer chunk",
  incomplete: "Incomplete transfer",
  source_changed: "Source changed",
  checksum: "Transfer checksum mismatch",
  too_large: "File exceeds transfer limit",
  too_many: "Too many transfers",
  workspace_missing: "Unknown workspace.",
  not_regular: "Expected an unlinked regular file",
  invalid_name: "Invalid or private transfer name",
  private_configuration: "Private device configuration",
  stale_search: "Search result changed. Search again.",
  invalid_directory: "Linked or invalid transfer directory",
  private_workspace: "Private or linked workspace",
  raw_too_large: RAW_TOO_LARGE,
  invalid_request: "Invalid file transfer request.",
  failed: "File transfer failed. Check the path, permissions and device version.",
};

export type TransferFailureCode = keyof typeof transferMessages;
export class TransferFailure extends Error {
  constructor(
    readonly code: TransferFailureCode,
    message = transferMessages[code],
  ) {
    super(message);
  }
}

export type PeerFailureCode =
  | "denied"
  | "offline"
  | "capacity"
  | "relay_unavailable"
  | "link_lost"
  | "channel_lost"
  | "channel_used"
  | "link_exists";
export class PeerFailure extends Error {
  constructor(
    readonly code: PeerFailureCode,
    message: string,
  ) {
    super(message);
  }
}

export class LinkLost extends PeerFailure {
  constructor(message = "WebRTC connection lost") {
    super("link_lost", message);
  }
}

export const failureStatus: Record<TransferFailureCode | PeerFailureCode, number> = {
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

// Device RPC and HTTP share this allowlist. Unknown failures carry no retry authority.
export function readFailure(code: unknown, message: string): Error {
  switch (code) {
    case "link_lost":
      return new LinkLost(message);
    case "denied":
    case "channel_lost":
    case "channel_used":
    case "link_exists":
    case "offline":
    case "capacity":
    case "relay_unavailable":
      return new PeerFailure(code, message);
    default:
      return typeof code === "string" && Object.hasOwn(transferMessages, code)
        ? new TransferFailure(code as TransferFailureCode, message)
        : Error(message);
  }
}
