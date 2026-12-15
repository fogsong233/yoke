import { z } from "zod";
import type { IceServer, Route } from "./route";

export const route = z.enum(["direct", "relay"]);
const id = z.uuid();
export const sdp = z
  .string()
  .max(32768)
  .refine(
    (value) =>
      value.startsWith("v=0") &&
      /^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel\s*$/m.test(value) &&
      value.match(/^m=/gm)?.length === 1 &&
      (value.match(/^a=candidate:/gm)?.length ?? 0) <= 64 &&
      /^a=fingerprint:sha-256 /m.test(value),
  );
export const iceServers = z
  .array(
    z.strictObject({
      urls: z
        .array(
          z
            .string()
            .max(512)
            .regex(/^(stun|turn|turns):/),
        )
        .min(1)
        .max(16),
      username: z.string().max(1024).optional(),
      credential: z.string().max(1024).optional(),
    }),
  )
  .max(8);

export const negotiation = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("offer"), id, route }),
  z.strictObject({ op: z.literal("accept"), id, route, sdp }),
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
export const signalReply = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("description"), sdp }),
  z.strictObject({ op: z.literal("ok") }),
  z.strictObject({ op: z.literal("lost") }),
  z.strictObject({
    op: z.literal("probe"),
    rtt: z.number().nonnegative(),
    bytesPerSecond: z.number().positive(),
  }),
]);
export type SignalReply = z.infer<typeof signalReply>;
export type IceProvider = (route: Route) => Promise<IceServer[]>;
export type Negotiated = { op: "offer"; sdp: string; servers: IceServer[] } | { op: "accept" };
