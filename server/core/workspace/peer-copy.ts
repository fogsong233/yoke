import { connectPeers } from "agent-team-wire/transport/center";
import { acquireDevicePair } from "agent-team-wire/transport/pooled-center";
import { peerId } from "agent-team-wire/transport/pooled-client";
import { LinkLost } from "agent-team-wire/transport/route";
import {
  TRANSFER_CHUNK,
  type RtcEndpoint,
  type RtcResponse,
} from "agent-team-wire/protocol/transfer";

export async function peerCopy(
  source: RtcEndpoint,
  target: RtcEndpoint,
  reader: string,
  writer: string,
  size: number,
  check: () => void,
) {
  const local = source.device === target.device;
  const offer = source.pool;
  const answer = target.pool;
  const pair =
    !local && offer && answer
      ? acquireDevicePair({ ...source, pool: offer }, { ...target, pool: answer })
      : undefined;
  const single = pair || local ? undefined : connectPeers(source, target, reader, writer, check);
  let binding: { link: string; channel: string } | undefined;
  async function pooledPush(offset: number) {
    for (let attempt = 0; ; attempt++) {
      check();
      const path = await pair!.ready();
      check();
      const { link, owner } = path;
      try {
        if (binding?.link !== link) {
          const channel = peerId();
          const opened = await Promise.all([
            answer!(owner, { op: "bind", link, channel, transfer: writer }),
            offer!(owner, { op: "bind", link, channel, transfer: reader, sender: true }),
          ]);
          if (opened.some((result) => result.op === "lost")) throw new LinkLost();
          if (opened.some((result) => result.op !== "ok")) throw Error("Invalid channel binding");
          binding = { link, channel };
          check();
        }
        const receipt = await offer!(owner, {
          op: "push",
          link,
          channel: binding.channel,
          transfer: reader,
          offset,
        });
        if (receipt.op === "lost") throw new LinkLost();
        return receipt;
      } catch (error) {
        if (error instanceof LinkLost) path.close();
        else if (!(error instanceof Error) || error.message !== "WebRTC channel lost") throw error;
        binding = undefined;
        if (attempt >= 1) throw error;
      }
    }
  }
  let offset = 0;
  try {
    for (;;) {
      check();
      const count = Math.min(TRANSFER_CHUNK, size - offset);
      const result: RtcResponse = local
        ? await source.command({ op: "local", id: reader, target: writer, offset })
        : pair
          ? await pooledPush(offset)
          : await single!.run(count, async ({ route }) => {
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
    pair?.close();
    single?.close();
  }
}
