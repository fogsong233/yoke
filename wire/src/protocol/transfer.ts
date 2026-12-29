import { route, signalCommand, signalReply, type IceProvider } from "../transport/signal";
import type { PoolCommand } from "../transport/pool-signal";
import type { PeerOwner } from "../transport/peer-owner";
import { z } from "zod";

import {
  blockSize as TRANSFER_CHUNK,
  fileLimit as TRANSFER_LIMIT,
  maxWindow,
} from "../kernel/bindings";
export { TRANSFER_CHUNK, TRANSFER_LIMIT };
const id = z.uuid();
const size = z.int().min(0).max(TRANSFER_LIMIT);
const path = z.string().min(1).max(4096);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const data = z.string().max(4 * Math.ceil(TRANSFER_CHUNK / 3));
export const transferRequest = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("open"), path }),
  z.strictObject({ op: z.literal("read"), id, offset: size, resume: z.literal(true).optional() }),
  z.strictObject({ op: z.literal("create"), dir: path, name: z.string().min(1).max(255), size }),
  z.strictObject({
    op: z.literal("write"),
    id,
    offset: size,
    data,
    resume: z.literal(true).optional(),
  }),
  z.strictObject({ op: z.literal("commit"), id, sha256: digest.optional() }),
  z.strictObject({ op: z.literal("cancel"), id }),
]);
export const transferReply = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("open"),
    id,
    size,
    rtc: z.literal(true).optional(),
    transferWindow: z.literal(maxWindow).optional(),
  }),
  z.strictObject({ op: z.literal("read"), data, sha256: digest.optional() }),
  z.strictObject({
    op: z.literal("create"),
    id,
    rtc: z.literal(true).optional(),
    transferWindow: z.literal(maxWindow).optional(),
  }),
  z.strictObject({ op: z.literal("write"), offset: size }),
  z.strictObject({ op: z.literal("commit"), path, size, sha256: digest }),
  z.strictObject({ op: z.literal("cancel") }),
]);
export type TransferRequest = z.infer<typeof transferRequest>;
export type TransferReply = z.infer<typeof transferReply>;
export type TransferEndpoint = ((request: TransferRequest) => Promise<TransferReply>) & {
  peer?: RtcEndpoint;
};

export const rtcCommand = z.discriminatedUnion("op", [
  ...signalCommand.options,
  z.strictObject({ op: z.literal("push"), id, route, offset: size }),
  z.strictObject({ op: z.literal("local"), id, offset: size, target: id }),
]);
export const rtcResponse = z.discriminatedUnion("op", [
  ...signalReply.options,
  z.strictObject({ op: z.literal("sent"), offset: size, sha256: digest.optional() }),
]);
export type RtcCommand = z.infer<typeof rtcCommand>;
export type RtcResponse = z.infer<typeof rtcResponse>;
export type RtcEndpoint = {
  device: object;
  transferWindow?: typeof maxWindow;
  command: (op: RtcCommand) => Promise<RtcResponse>;
  ice: IceProvider;
  pool?: (owner: PeerOwner, command: PoolCommand) => Promise<RtcResponse>;
};
