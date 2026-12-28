import { createHash, randomUUID } from "node:crypto";
import { peerCopy } from "./peer-copy";
import { iceProvider } from "agent-team-wire/transport/ice";
import { hasReadyDevicePair } from "agent-team-wire/transport/pooled-center";
import { LinkLost } from "agent-team-wire/transport/route";
import type { IceProvider } from "agent-team-wire/transport/signal";
import type { RemoteDevice } from "agent-team-wire/protocol/device";
import {
  TRANSFER_CHUNK,
  rtcResponse,
  transferReply,
  type TransferEndpoint,
} from "agent-team-wire/protocol/transfer";

const PEER_FALLBACK_COOLDOWN_MS = 60_000;
const peerCooldowns = new WeakMap<object, WeakMap<object, number>>();

function inPeerCooldown(a: object, b: object): boolean {
  if (hasReadyDevicePair(a, b)) {
    clearPeerCooldown(a, b);
    return false;
  }
  const until = peerCooldowns.get(a)?.get(b) ?? peerCooldowns.get(b)?.get(a) ?? 0;
  if (until > Date.now()) return true;
  if (until) clearPeerCooldown(a, b);
  return false;
}

function markPeerCooldown(a: object, b: object): void {
  const until = Date.now() + PEER_FALLBACK_COOLDOWN_MS;
  let inner = peerCooldowns.get(a);
  if (!inner) peerCooldowns.set(a, (inner = new WeakMap()));
  inner.set(b, until);
}

function clearPeerCooldown(a: object, b: object): void {
  peerCooldowns.get(a)?.delete(b);
  peerCooldowns.get(b)?.delete(a);
}

export function remoteEndpoint(
  remote: Pick<RemoteDevice, "request"> &
    Partial<Pick<RemoteDevice, "settings">> & { ice?: IceProvider },
  cwd: string,
  id?: string,
  principal?: string,
  ref?: import("agent-team-wire/protocol/shares").ShareRef,
): TransferEndpoint {
  const location = ref
    ? { ref, principal }
    : { id, cwd, principal: remote.settings?.peerPool === 1 ? principal : undefined };
  const call: TransferEndpoint = async (request) => {
    const result = transferReply.parse(
      await remote.request(ref ? "shared_transfer" : "transfer", { ...location, request }),
    );
    if (result.op !== request.op) throw Error("Unexpected file transfer response");
    return result;
  };
  call.peer = {
    device: remote,
    ice: remote.ice ?? iceProvider({}),
    command: async (command) =>
      rtcResponse.parse(await remote.request(ref ? "shared_rtc" : "rtc", { ...location, command })),
    pool:
      remote.settings?.peerPool === 1
        ? async (owner, command) =>
            rtcResponse.parse(
              await remote.request(ref ? "shared_peer_pool" : "peer_pool", {
                ...location,
                owner,
                command,
              }),
            )
        : undefined,
  };
  return call;
}

async function cancel(endpoint: TransferEndpoint, id: string) {
  try {
    await endpoint({ op: "cancel", id });
  } catch {
    // The device also expires abandoned handles if it disconnects before cancellation.
  }
}

function isRetryablePeerFailure(error: unknown): boolean {
  if (error instanceof LinkLost) return true;
  if (!(error instanceof Error)) return false;
  return (
    error.message === "WebRTC connection lost" ||
    error.message === "WebRTC channel lost" ||
    error.message === "WebRTC unavailable" ||
    error.message === "Direct connection failed. TURN is not configured." ||
    error.message === "TURN credentials unavailable" ||
    error.message === "Too many peer connections" ||
    error.message === "Peer link lost"
  );
}

async function relayCopy(
  source: TransferEndpoint,
  target: TransferEndpoint,
  readerId: string,
  writerId: string,
  size: number,
  check: () => void,
  onReaderClosed: () => void,
) {
  const hash = createHash("sha256");
  let offset = 0;
  let end: string | undefined;
  do {
    check();
    const block = await source({ op: "read", id: readerId, offset });
    if (block.op !== "read") throw Error("Could not read file");
    const bytes = Buffer.from(block.data, "base64");
    if (
      bytes.length !== Math.min(TRANSFER_CHUNK, size - offset) ||
      bytes.toString("base64") !== block.data
    )
      throw Error("Invalid source chunk");
    const next = offset + bytes.length;
    end = block.sha256;
    if ((next === size) !== (end !== undefined)) throw Error("Incomplete source file");
    if (end !== undefined) onReaderClosed();
    hash.update(bytes);
    if (bytes.length) {
      check();
      const written = await target({ op: "write", id: writerId, offset, data: block.data });
      if (written.op !== "write" || written.offset !== next) throw Error("Invalid receiver offset");
    }
    offset = next;
  } while (offset < size);
  const sha256 = hash.digest("hex");
  if (end !== sha256) throw Error("Source checksum mismatch");
  return sha256;
}

export async function copyFile(
  source: TransferEndpoint,
  target: TransferEndpoint,
  path: string,
  check: () => void,
  route: "auto" | "peer-only" = "auto",
) {
  if (
    !path ||
    /[\\:\p{Cc}]/u.test(path) ||
    path.split("/").some((s) => !s || s === "." || s === "..")
  )
    throw Error("Expected a workspace-relative path with / separators");
  const name = path.split("/").at(-1)!;
  let dir = ".agent-team/inbox/" + randomUUID();
  check();
  let opened = await source({ op: "open", path });
  if (opened.op !== "open") throw Error("Cannot open the source file");
  let writer: string | undefined;
  let reader = true;
  try {
    check();
    let created = await target({ op: "create", dir, name, size: opened.size });
    if (created.op !== "create") throw Error("Cannot open the inbox");
    writer = created.id;
    let sha256: string;
    const sameDevice = source.peer && target.peer && source.peer.device === target.peer.device;
    const tryPeer =
      opened.rtc &&
      created.rtc &&
      source.peer &&
      target.peer &&
      opened.size > 0 &&
      (route === "peer-only" ||
        sameDevice ||
        !inPeerCooldown(source.peer.device, target.peer.device));
    if (tryPeer && source.peer && target.peer) {
      try {
        sha256 = await peerCopy(source.peer, target.peer, opened.id, writer, opened.size, check);
        if (!sameDevice) clearPeerCooldown(source.peer.device, target.peer.device);
      } catch (error) {
        if (route === "peer-only" || sameDevice || !isRetryablePeerFailure(error)) throw error;
        check();
        markPeerCooldown(source.peer.device, target.peer.device);
        const failedReader = opened.id;
        const failedWriter = writer;
        reader = false;
        writer = undefined;
        await Promise.all([cancel(source, failedReader), cancel(target, failedWriter)]);
        check();
        opened = await source({ op: "open", path });
        if (opened.op !== "open") throw Error("Cannot open the source file");
        reader = true;
        check();
        dir = ".agent-team/inbox/" + randomUUID();
        created = await target({ op: "create", dir, name, size: opened.size });
        if (created.op !== "create") throw Error("Cannot open the inbox");
        writer = created.id;
        sha256 = await relayCopy(source, target, opened.id, writer, opened.size, check, () => {
          reader = false;
        });
      }
    } else {
      if (route === "peer-only") throw Error("A peer connection is required");
      sha256 = await relayCopy(source, target, opened.id, writer, opened.size, check, () => {
        reader = false;
      });
    }
    check();
    const saved = await target({ op: "commit", id: writer, sha256 });
    if (
      saved.op !== "commit" ||
      saved.sha256 !== sha256 ||
      saved.size !== opened.size ||
      saved.path !== dir + "/" + name
    )
      throw Error("Invalid file delivery receipt");
    writer = undefined;
    return { path: saved.path, size: saved.size, sha256 };
  } finally {
    await Promise.all([reader && cancel(source, opened.id), writer && cancel(target, writer)]);
  }
}
