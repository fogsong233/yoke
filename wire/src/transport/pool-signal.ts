import { z } from "zod";
import { maxWindow } from "../kernel/bindings";
import { dedicatedSurfacePeer } from "./peer-reply";
import { iceServers, mediaSdp, route, sdp } from "./signal";

export { peerClientHeader, surfacePeerHeader, type PeerReply } from "./peer-reply";
export const surfacePeerLifetime = z.literal(dedicatedSurfacePeer);
export const peerClientId = z.uuid();
const link = z.uuid();
const channel = z.uuid();
const transfer = z.uuid();
const peerMedia = z.enum(["av", "video"]);
const surfaceId = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\s]+$/u);
export { peerOwner, principalId } from "./peer-owner";

export const peerRequest = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("offer"),
    link,
    route,
    media: peerMedia.optional(),
    surfaceId: surfaceId.optional(),
  }),
  z.strictObject({ op: z.literal("accept"), link, sdp: mediaSdp }),
  z.strictObject({ op: z.literal("bind"), link, channel, transfer }),
  z.strictObject({ op: z.literal("keep"), link, channel }),
  z.strictObject({ op: z.literal("close"), link }),
]);
export const poolLinkCommand = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("offer"),
    link,
    route,
    servers: iceServers,
    media: peerMedia.optional(),
    surfaceId: surfaceId.optional(),
  }),
  z.strictObject({ op: z.literal("answer"), link, route, sdp, servers: iceServers }),
  z.strictObject({ op: z.literal("accept"), link, sdp: mediaSdp }),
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
    count: z.int().min(1).max(maxWindow).optional(),
  }),
]);

export type PeerRequest = z.infer<typeof peerRequest>;
export type PoolCommand = z.infer<typeof poolCommand>;
export type PoolLinkCommand = z.infer<typeof poolLinkCommand>;
