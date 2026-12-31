import { z } from "zod";
import { validMediaSdp, validSdp, validServers } from "./peer-reply";
import { LinkLost, PeerFailure, type IceServer, type Route } from "./route";

export const route = z.enum(["direct", "relay"]);
const id = z.uuid();
export const sdp = z.string().refine(validSdp);
export const mediaSdp = z.string().refine(validMediaSdp);
export const iceServers = z.custom<IceServer[]>(validServers);

export const negotiation = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("offer"), id, route }),
  z.strictObject({ op: z.literal("accept"), id, route, sdp }),
  z.strictObject({ op: z.literal("drop"), id, route }),
]);
export type Negotiation = z.infer<typeof negotiation>;
export const signalCommand = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("authorizeRelay"), id }),
  z.strictObject({ op: z.literal("offer"), id, route, servers: iceServers }),
  z.strictObject({ op: z.literal("accept"), id, route, sdp }),
  z.strictObject({ op: z.literal("answer"), id, route, sdp, servers: iceServers }),
  z.strictObject({ op: z.literal("probe"), id, route }),
  z.strictObject({ op: z.literal("drop"), id, route }),
]);
export type SignalCommand = z.infer<typeof signalCommand>;
export const lostReply = z.strictObject({
  op: z.literal("lost"),
  scope: z.literal("channel").optional(),
});
export function peerLoss(reply: z.infer<typeof lostReply>) {
  return reply.scope === "channel"
    ? new PeerFailure("channel_lost", "WebRTC channel lost")
    : new LinkLost();
}
export const signalReply = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("description"), sdp }),
  z.strictObject({ op: z.literal("ok") }),
  lostReply,
  z.strictObject({
    op: z.literal("probe"),
    rtt: z.number().nonnegative(),
    bytesPerSecond: z.number().positive(),
  }),
]);
export type SignalReply = z.infer<typeof signalReply>;
export type IceProvider = (route: Route) => Promise<IceServer[]>;
export type Negotiated =
  { op: "offer"; sdp: string; servers: IceServer[] } | { op: "accept" } | { op: "drop" };
