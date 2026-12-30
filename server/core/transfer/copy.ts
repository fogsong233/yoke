import { inboxDirectory, legacyState } from "yoke-wire/state-names";
import { TransferFailure } from "yoke-wire/protocol/failure";
import { createHash, randomUUID } from "node:crypto";
import { peerCopy } from "./peer-copy";
import { readEnd, resumeOffset, windowEnd } from "yoke-wire/transfer/core";
import { iceProvider } from "yoke-wire/transport/ice";
import { hasReadyDevicePair } from "yoke-wire/transport/pooled-center";
import { CENTER, DIRECT, LOCAL, STOP, cooldownMs } from "yoke-wire/kernel/bindings";
import { startRoute, recoverRoute } from "yoke-wire/transfer/routing";
import type { IceProvider } from "yoke-wire/transport/signal";
import type { RemoteDevice } from "yoke-wire/protocol/device";
import { rtcResponse, transferReply, type TransferEndpoint } from "yoke-wire/protocol/transfer";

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
  const until = Date.now() + cooldownMs;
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
  ref?: import("yoke-wire/protocol/shares").ShareRef,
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
    transferWindow: remote.settings?.transferWindow,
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

async function relayCopy(
  source: TransferEndpoint,
  target: TransferEndpoint,
  readerId: string,
  writerId: string,
  size: number,
  check: () => void,
  onReaderClosed: () => void,
  resumeFrom?: number,
) {
  // The center did not see the peer-to-peer prefix. Both devices still hold
  // the full hash and verify it at commit before making the file visible.
  const hash = resumeFrom ? undefined : createHash("sha256");
  let offset = resumeFrom ?? 0;
  const mode = resumeFrom === undefined ? {} : { resume: true as const };
  let end: string | undefined;
  let pendingWrite = Promise.resolve();
  do {
    check();
    const [block] = await Promise.all([
      source({ op: "read", id: readerId, offset, ...mode }),
      pendingWrite,
    ]);
    if (block.op !== "read") throw Error("Could not read file");
    const bytes = Buffer.from(block.data, "base64");
    if (
      bytes.length !== windowEnd(size, offset) - offset ||
      bytes.toString("base64") !== block.data
    )
      throw Error("Invalid source chunk");
    end = block.sha256;
    const next = readEnd(size, offset, 1, offset, bytes.length, end);
    if (next < 0) throw Error("Incomplete source file");
    if (end !== undefined && !mode.resume) onReaderClosed();
    hash?.update(bytes);
    if (bytes.length) {
      check();
      pendingWrite = target({ op: "write", id: writerId, offset, data: block.data, ...mode }).then(
        (written) => {
          if (written.op !== "write" || written.offset !== next)
            throw Error("Invalid receiver offset");
        },
      );
      // A synchronous access revocation before the next read can interrupt this pipeline.
      void pendingWrite.catch(() => {});
    }
    offset = next;
  } while (offset < size);
  await pendingWrite;
  if (!end || (hash && end !== hash.digest("hex"))) throw Error("Source checksum mismatch");
  return end;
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
  let delivery = randomUUID();
  async function create(size: number) {
    try {
      return await target({ op: "create", dir: inboxDirectory(delivery), name, size });
    } catch (error) {
      if (
        !(error instanceof TransferFailure) ||
        !["invalid_name", "invalid_directory"].includes(error.code)
      )
        throw error;
      check();
      return target({ op: "create", dir: inboxDirectory(delivery, legacyState), name, size });
    }
  }
  check();
  let opened = await source({ op: "open", path });
  if (opened.op !== "open") throw Error("Cannot open the source file");
  let writer: string | undefined;
  let reader = true;
  try {
    check();
    let created = await create(opened.size);
    if (created.op !== "create") throw Error("Cannot open the inbox");
    writer = created.id;
    let sha256: string;
    const sameDevice = source.peer && target.peer && source.peer.device === target.peer.device;
    const canPeer = !!(opened.rtc && created.rtc && source.peer && target.peer);
    const cooling = !!(
      canPeer &&
      !sameDevice &&
      route !== "peer-only" &&
      inPeerCooldown(source.peer!.device, target.peer!.device)
    );
    const initialRoute = startRoute(
      opened.size,
      canPeer,
      cooling,
      sameDevice,
      route === "peer-only",
    );
    if (initialRoute === STOP) throw Error("A peer connection is required");
    if ((initialRoute === DIRECT || initialRoute === LOCAL) && source.peer && target.peer) {
      let confirmed = 0;
      try {
        sha256 = await peerCopy(
          source.peer,
          target.peer,
          opened.id,
          writer,
          opened.size,
          check,
          (offset) => {
            confirmed = offset;
          },
        );
        if (!sameDevice) clearPeerCooldown(source.peer.device, target.peer.device);
      } catch (error) {
        const resume = resumeOffset(
          opened.size,
          confirmed,
          source.peer.transferWindow,
          target.peer.transferWindow,
        );
        const next = recoverRoute(error, resume >= 0, route === "peer-only" || sameDevice);
        if (next === STOP) throw error;
        check();
        markPeerCooldown(source.peer.device, target.peer.device);
        if (next === CENTER) {
          sha256 = await relayCopy(
            source,
            target,
            opened.id,
            writer,
            opened.size,
            check,
            () => {},
            resume,
          );
        } else {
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
          delivery = randomUUID();
          created = await create(opened.size);
          if (created.op !== "create") throw Error("Cannot open the inbox");
          writer = created.id;
          sha256 = await relayCopy(source, target, opened.id, writer, opened.size, check, () => {
            reader = false;
          });
        }
      }
    } else {
      sha256 = await relayCopy(source, target, opened.id, writer, opened.size, check, () => {
        reader = false;
      });
    }
    check();
    const saved = await target({ op: "commit", id: writer, sha256 });
    const permitted = [inboxDirectory(delivery), inboxDirectory(delivery, legacyState)].map(
      (folder) => [folder, name].join("/"),
    );
    if (
      saved.op !== "commit" ||
      saved.sha256 !== sha256 ||
      saved.size !== opened.size ||
      !permitted.includes(saved.path)
    )
      throw Error("Invalid file delivery receipt");
    writer = undefined;
    return { path: saved.path, size: saved.size, sha256 };
  } finally {
    await Promise.all([reader && cancel(source, opened.id), writer && cancel(target, writer)]);
  }
}
