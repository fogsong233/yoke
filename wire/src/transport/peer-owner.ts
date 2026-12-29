import { z } from "zod";

export const principalId = z.string().regex(/^[0-9a-f]{64}$/);
export const browserOwner = z.strictObject({ kind: z.literal("browser"), id: principalId });
const deviceOwner = z.strictObject({ kind: z.literal("device"), id: principalId });
export const peerOwner = z.discriminatedUnion("kind", [browserOwner, deviceOwner]);
export type PeerOwner = z.infer<typeof peerOwner>;
export type BrowserOwner = z.infer<typeof browserOwner>;
export type DeviceOwner = z.infer<typeof deviceOwner>;

export function sameOwner(left: PeerOwner, right: PeerOwner) {
  return left.kind === right.kind && left.id === right.id;
}
