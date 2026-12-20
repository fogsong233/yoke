import { createHash, randomUUID } from "node:crypto";
import { peerCopy } from "./peer-copy";
import { iceProvider } from "agent-team-wire/transport/ice";
import type { IceProvider } from "agent-team-wire/transport/signal";
import type { RemoteDevice } from "agent-team-wire/protocol/device";
import {
  TRANSFER_CHUNK,
  rtcResponse,
  transferReply,
  type TransferEndpoint,
} from "agent-team-wire/protocol/transfer";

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

export async function copyFile(
  source: TransferEndpoint,
  target: TransferEndpoint,
  path: string,
  check: () => void,
) {
  if (
    !path ||
    /[\\:\p{Cc}]/u.test(path) ||
    path.split("/").some((s) => !s || s === "." || s === "..")
  )
    throw Error("Expected a workspace-relative path with / separators");
  const name = path.split("/").at(-1)!;
  const dir = ".agent-team/inbox/" + randomUUID();
  check();
  const opened = await source({ op: "open", path });
  if (opened.op !== "open") throw Error("Cannot open the source file");
  let writer: string | undefined;
  let reader = true;
  try {
    check();
    const created = await target({ op: "create", dir, name, size: opened.size });
    if (created.op !== "create") throw Error("Cannot open the inbox");
    writer = created.id;
    let sha256: string;
    if (opened.rtc && created.rtc && source.peer && target.peer && opened.size) {
      sha256 = await peerCopy(source.peer, target.peer, opened.id, writer, opened.size, check);
    } else {
      const hash = createHash("sha256");
      let offset = 0;
      let end: string | undefined;
      do {
        check();
        const block = await source({ op: "read", id: opened.id, offset });
        if (block.op !== "read") throw Error("Could not read file");
        const bytes = Buffer.from(block.data, "base64");
        if (
          bytes.length !== Math.min(TRANSFER_CHUNK, opened.size - offset) ||
          bytes.toString("base64") !== block.data
        )
          throw Error("Invalid source chunk");
        const next = offset + bytes.length;
        end = block.sha256;
        if ((next === opened.size) !== (end !== undefined)) throw Error("Incomplete source file");
        if (end !== undefined) reader = false;
        hash.update(bytes);
        if (bytes.length) {
          check();
          const written = await target({ op: "write", id: writer, offset, data: block.data });
          if (written.op !== "write" || written.offset !== next)
            throw Error("Invalid receiver offset");
        }
        offset = next;
      } while (offset < opened.size);
      sha256 = hash.digest("hex");
      if (end !== sha256) throw Error("Source checksum mismatch");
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
