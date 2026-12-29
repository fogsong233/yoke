import { connectPeers } from "agent-team-wire/transport/center";
import { acquireDevicePair } from "agent-team-wire/transport/pooled-center";
import { peerId } from "agent-team-wire/transport/pooled-client";
import { LinkLost, PeerFailure } from "agent-team-wire/transport/route";
import { peerLoss } from "agent-team-wire/transport/signal";
import type { RtcEndpoint, RtcResponse } from "agent-team-wire/protocol/transfer";
import { blockCount, readEnd, windowEnd } from "agent-team-wire/transfer/core";

export async function peerCopy(
  source: RtcEndpoint,
  target: RtcEndpoint,
  reader: string,
  writer: string,
  size: number,
  check: () => void,
  confirmed?: (offset: number) => void,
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
  const window =
    pair && source.transferWindow && target.transferWindow
      ? Math.min(source.transferWindow, target.transferWindow)
      : 1;
  async function pooledPush(offset: number, count: number) {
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
          const losses = opened.filter((result) => result.op === "lost");
          if (losses.length) throw peerLoss(losses.find((loss) => !loss.scope) ?? losses[0]);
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
          ...(count > 1 && { count }),
        });
        if (receipt.op === "lost") throw peerLoss(receipt);
        return receipt;
      } catch (error) {
        if (error instanceof LinkLost) path.close();
        else if (!(error instanceof PeerFailure) || error.code !== "channel_lost") throw error;
        binding = undefined;
        if (attempt >= 1) throw error;
      }
    }
  }
  let offset = 0;
  try {
    for (;;) {
      check();
      const count = windowEnd(size, offset, window) - offset;
      const result: RtcResponse = local
        ? await source.command({ op: "local", id: reader, target: writer, offset })
        : pair
          ? await pooledPush(offset, blockCount(size, offset, window))
          : await single!.run(count, async ({ route }) => {
              check();
              const response = await source.command({ op: "push", id: reader, offset, route });
              if (response.op === "lost") throw peerLoss(response);
              return response;
            });
      if (result.op !== "sent") throw Error("Invalid peer receipt");
      const next = readEnd(size, offset, window, offset, result.offset - offset, result.sha256);
      if (next < 0) throw Error("Invalid peer receipt");
      offset = next;
      if (result.sha256) return result.sha256;
      confirmed?.(offset);
    }
  } finally {
    pair?.close();
    single?.close();
  }
}
