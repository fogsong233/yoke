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
