import { z } from "zod";

export type SurfaceKind = "browser" | "android" | "desktop";
export type SurfaceRouteTier = "direct" | "relay" | "server";
export type SurfaceControlMode = "idle" | "ai" | "human";

export interface SurfaceLease {
  leaseId: string;
  holder: Exclude<SurfaceControlMode, "idle">;
  workspaceId?: string;
  grantedAt: number;
  expiresAt: number;
}

export interface SurfaceInfo {
  id: string;
  hostId: string;
  kind: SurfaceKind;
  title: string;
  width: number;
  height: number;
  available: boolean;
  controlMode: SurfaceControlMode;
  lease?: SurfaceLease;
}

export type SurfaceRegistration = Omit<SurfaceInfo, "controlMode" | "lease">;
export type SurfaceSize = Pick<SurfaceInfo, "width" | "height">;
export type SurfacePoint = { x: number; y: number };
export type SurfaceTarget = { hostId: string; surfaceId: string };

export interface SurfaceFrameMeta extends SurfaceSize {
  surfaceId: string;
  seq: number;
  timestamp: number;
  mime: "image/webp" | "image/jpeg";
  tier: SurfaceRouteTier;
  bytes: number;
}

export interface SurfaceOverlay {
  surfaceId: string;
  seq: number;
  timestamp: number;
  action: "click" | "tap" | "swipe" | "type" | "navigate" | "scroll" | "wait";
  label: string;
  rect?: SurfacePoint & { w: number; h: number };
  point?: SurfacePoint;
  endPoint?: SurfacePoint;
}

export interface SurfaceCaptureProfile {
  maxWidth: number;
  quality: number;
  watchFps: number;
  takeoverFps: number;
}

export const surfaceCaptureProfiles = {
  direct: { maxWidth: 1280, quality: 55, watchFps: 3, takeoverFps: 12 },
  relay: { maxWidth: 640, quality: 45, watchFps: 1.5, takeoverFps: 5 },
  server: { maxWidth: 640, quality: 40, watchFps: 0, takeoverFps: 0 },
} as const satisfies Record<SurfaceRouteTier, SurfaceCaptureProfile>;

export const surfaceTakeoverIdleMs = 2000;
export const maxSurfaceLeaseMs = 5 * 60_000;

const maxDimension = 16_384;
const id = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\s]+$/u);
const holder = z.enum(["ai", "human"]);
const tier = z.enum(["direct", "relay", "server"]);
const dimension = z.int().min(1).max(maxDimension);
const point = { x: z.number().min(0).lt(maxDimension), y: z.number().min(0).lt(maxDimension) };
const delta = z.number().min(-32_768).max(32_768);
const keyName = z.string().min(1).max(64).refine(printable);
const modifiers = ["Alt", "Control", "Meta", "Shift"];

function printable(s: string) {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

export const surfaceText = z
  .string()
  .min(1)
  .max(16_384)
  .refine((s) => printable(s.replace(/[\t\r\n]/g, "")));

const humanInput = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("click"),
    ...point,
    button: z.enum(["left", "right", "middle"]).optional(),
  }),
  z.object({ type: z.literal("move"), ...point }),
  z.object({
    type: z.literal("swipe"),
    x1: point.x,
    y1: point.y,
    x2: point.x,
    y2: point.y,
    durationMs: z.int().min(1).max(surfaceTakeoverIdleMs).optional(),
  }),
  z.object({ type: z.literal("scroll"), ...point, deltaX: delta, deltaY: delta }),
  z.object({ type: z.literal("text"), text: surfaceText }),
  z.object({
    type: z.literal("key"),
    key: keyName,
    code: keyName.optional(),
    modifiers: z
      .array(z.string().refine((m) => modifiers.includes(m)))
      .max(4)
      .optional(),
  }),
  z.object({
    type: z.literal("nav"),
    action: z.enum(["back", "forward", "reload", "home", "recents"]),
  }),
]);

export type SurfaceHumanInput = z.infer<typeof humanInput>;

export function isSurfacePoint(point: SurfacePoint, size: SurfaceSize): boolean {
  return (
    Number.isFinite(point.x) &&
    Number.isFinite(point.y) &&
    point.x >= 0 &&
    point.y >= 0 &&
    point.x < size.width &&
    point.y < size.height
  );
}

export function sanitizeSurfaceHumanInput(value: unknown, size: SurfaceSize): SurfaceHumanInput {
  const input = humanInput.parse(value);
  if ("x" in input && !isSurfacePoint(input, size)) throw Error("Input is outside the surface");
  if (
    input.type === "swipe" &&
    (!isSurfacePoint({ x: input.x1, y: input.y1 }, size) ||
      !isSurfacePoint({ x: input.x2, y: input.y2 }, size))
  )
    throw Error("Swipe is outside the surface");
  if (input.type === "key" && input.modifiers) input.modifiers = [...new Set(input.modifiers)];
  return input;
}

export const surfaceRegistration = z.object({
  id,
  hostId: id,
  kind: z.enum(["browser", "android", "desktop"]),
  title: z.string().max(256).refine(printable),
  width: dimension,
  height: dimension,
  available: z.boolean(),
});

export const surfaceLease = z.object({
  leaseId: id,
  holder,
  workspaceId: id.optional(),
  grantedAt: z.int().nonnegative(),
  expiresAt: z.int().positive(),
});

export function surfaceLeaseActive(lease: SurfaceLease, now = Date.now()): boolean {
  const ttl = lease.expiresAt - lease.grantedAt;
  return ttl > 0 && ttl <= maxSurfaceLeaseMs && lease.expiresAt > now;
}

const target = { hostId: id, surfaceId: id };
const watch = z.object({ type: z.literal("surface_watch"), ...target, tier });
const unwatch = z.object({ type: z.literal("surface_unwatch"), ...target });
const grant = z.object({
  type: z.literal("surface_lease_grant"),
  ...target,
  holder,
  workspaceId: id.optional(),
  ttlMs: z.int().min(1).max(maxSurfaceLeaseMs),
});
const revoke = z.object({
  type: z.literal("surface_lease_revoke"),
  ...target,
  leaseId: id.optional(),
  reason: z.string().min(1).max(256).refine(printable),
});
const input = z.object({
  type: z.literal("surface_human_input"),
  ...target,
  leaseId: id,
  input: humanInput,
});
const snapshot = z.object({ type: z.literal("surface_snapshot"), ...target });

export const surfaceClientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("surface_list"), hostId: id.optional() }),
  watch,
  unwatch,
  grant,
  revoke,
  input,
  snapshot,
]);

export const surfaceNodeMessage = z.discriminatedUnion("type", [
  watch,
  unwatch,
  grant.extend({ lease: surfaceLease }),
  revoke.extend({ leaseId: id }),
  input,
  snapshot,
]);

export type SurfaceClientMessage = z.infer<typeof surfaceClientMessage>;
export type SurfaceNodeMessage = z.infer<typeof surfaceNodeMessage>;
export type SurfaceSnapshotMessage = z.infer<typeof snapshot>;
export type SurfaceNodeNotification = Exclude<SurfaceNodeMessage, SurfaceSnapshotMessage>;
export type SurfaceListReply = { type: "surface_list"; surfaces: SurfaceInfo[] };
export type SurfaceStateMessage = { type: "surface_state"; surface: SurfaceInfo };
export type SurfaceFrameMessage = {
  type: "surface_frame";
  hostId: string;
  meta: SurfaceFrameMeta;
  data?: string;
};
export type SurfaceOverlayMessage = {
  type: "surface_overlay";
  hostId: string;
  overlay: SurfaceOverlay;
};
export type SurfaceSnapshotReply = SurfaceFrameMessage & { data: string };
