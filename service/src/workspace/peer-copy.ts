import { connectPeers } from "../transport/center";
import { LinkLost } from "../transport/route";
import { TRANSFER_CHUNK, type RtcEndpoint, type RtcResponse } from "../protocol/transfer";

export async function peerCopy(
  source: RtcEndpoint,
  target: RtcEndpoint,
  reader: string,
  writer: string,
  size: number,
  check: () => void,
) {
  const local = source.device === target.device;
  const link = connectPeers(source, target, reader, writer, check);
  let offset = 0;
  try {
    for (;;) {
      check();
      const count = Math.min(TRANSFER_CHUNK, size - offset);
      const result: RtcResponse = local
        ? await source.command({ op: "local", id: reader, target: writer, offset })
        : await link.run(count, async ({ route }) => {
            check();
            const response = await source.command({ op: "push", id: reader, offset, route });
            if (response.op === "lost") throw new LinkLost();
            return response;
          });
      offset += count;
      if (
        result.op !== "sent" ||
        result.offset !== offset ||
        (offset === size) !== (result.sha256 !== undefined)
      )
        throw Error("Invalid peer receipt");
      if (result.sha256) return result.sha256;
    }
  } finally {
    link.close();
  }
}
