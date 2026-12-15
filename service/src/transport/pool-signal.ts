import { z } from "zod";
import { iceServers, route, sdp } from "./signal";

export const peerClientHeader = "X-Agent-Team-Peer-Client";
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
export const peerReply = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("description"), sdp, servers: iceServers }),
  z.strictObject({ op: z.literal("ok") }),
  z.strictObject({ op: z.literal("lost") }),
  z.strictObject({ op: z.literal("unsupported") }),
]);
export const poolCommand = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("offer"), link, route, servers: iceServers }),
  z.strictObject({ op: z.literal("answer"), link, route, sdp, servers: iceServers }),
  z.strictObject({ op: z.literal("accept"), link, sdp }),
  z.strictObject({ op: z.literal("drop"), link }),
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
export type PeerReply = z.infer<typeof peerReply>;
export type PoolCommand = z.infer<typeof poolCommand>;
