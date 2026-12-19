import { z } from "zod";
import { iceServers, route, sdp } from "./signal";

export { peerClientHeader, type PeerReply } from "./peer-reply";
export const peerClientId = z.uuid();
const link = z.uuid();
const channel = z.uuid();
const transfer = z.uuid();
export const principalId = z.string().regex(/^[0-9a-f]{64}$/);
export const peerOwner = z.string().regex(/^(browser|device):[0-9a-f]{64}$/);

export const peerRequest = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("offer"), link, route }),
  z.strictObject({ op: z.literal("accept"), link, sdp }),
  z.strictObject({ op: z.literal("bind"), link, channel, transfer }),
  z.strictObject({ op: z.literal("keep"), link, channel }),
  z.strictObject({ op: z.literal("close"), link }),
]);
export const poolLinkCommand = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("offer"), link, route, servers: iceServers }),
  z.strictObject({ op: z.literal("answer"), link, route, sdp, servers: iceServers }),
  z.strictObject({ op: z.literal("accept"), link, sdp }),
  z.strictObject({ op: z.literal("drop"), link }),
]);
export const poolCommand = z.discriminatedUnion("op", [
  ...poolLinkCommand.options,
  z.strictObject({
    op: z.literal("bind"),
    link,
    channel,
    transfer,
    sender: z.literal(true).optional(),
  }),
  z.strictObject({ op: z.literal("keep"), link, channel, transfer }),
  z.strictObject({
    op: z.literal("push"),
    link,
    channel,
    transfer,
    offset: z.int().min(0).max(0xffff_fffe),
  }),
]);

export type PeerRequest = z.infer<typeof peerRequest>;
export type PoolCommand = z.infer<typeof poolCommand>;
export type PoolLinkCommand = z.infer<typeof poolLinkCommand>;
