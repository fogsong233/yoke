import { z } from "zod";
import { browserOwner } from "../transport/peer-owner";
import { inputStatuses, isSurfaceId, isInputSequence } from "./input-receipt";
import { readSurfaceApproval, type SurfaceApproval } from "./surface-approval";
import { SURFACE_LAN_LEASE_MS } from "../kernel/bindings";

export type { SurfaceApproval } from "./surface-approval";

export type SurfaceKind = "browser" | "android" | "desktop";
export type SurfaceRouteTier = "direct" | "relay" | "server";
export type SurfaceControlMode = "idle" | "ai" | "human";

const surfaceApproval = z.unknown().transform((value, context) => {
  const approval = readSurfaceApproval(value);
  if (approval) return approval;
  context.addIssue({ code: "custom", message: "Invalid surface approval" });
  return z.NEVER;
});

export interface SurfaceLease {
  runId?: string;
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
  /** A managed browser can accept authorized demand without an active screen. */
  standby?: true;
  /** On-demand capture can be available before the user approves projection. */
  agentControl?: boolean;
  controller?: { workspaceId: string; agentId: string; runId: string };
  projection?: "idle" | "requesting" | "active";
  approval?: SurfaceApproval;
  stream?: "av" | "video";
  viewport?: true;
  lan?: true;
  liveDrag?: true;
  controlMode: SurfaceControlMode;
  lease?: SurfaceLease;
  leaseExpiresAt?: number;
  geometryEpoch?: number;
}

export type SurfaceRegistration = Omit<
  SurfaceInfo,
  "controlMode" | "lease" | "leaseExpiresAt" | "geometryEpoch"
>;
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
  region?: SurfaceRegion;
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
const id = z.string().refine(isSurfaceId);
const holder = z.enum(["ai", "human"]);
const tier = z.enum(["direct", "relay", "server"]);
const dimension = z.int().min(1).max(maxDimension);
export const viewportUnits = 1_000_000;
const viewportEdge = z.int().min(0).max(viewportUnits);
export const surfaceQuality = z.enum(["auto", "original", "sharp", "smooth"]);
export const surfaceViewport = z.object({
  quality: surfaceQuality,
  width: dimension,
  height: dimension,
  geometryEpoch: z.int().nonnegative().optional(),
  region: z
    .object({ left: viewportEdge, top: viewportEdge, right: viewportEdge, bottom: viewportEdge })
    .refine(({ left, top, right, bottom }) => left < right && top < bottom)
    .optional(),
});
export type SurfaceViewport = z.infer<typeof surfaceViewport>;
export type SurfaceQuality = z.infer<typeof surfaceQuality>;
export const surfaceRegion = z.object({
  x: z.int().min(0).lt(maxDimension),
  y: z.int().min(0).lt(maxDimension),
  width: dimension,
  height: dimension,
});
export type SurfaceRegion = z.infer<typeof surfaceRegion>;
const point = { x: z.number().min(0).lt(maxDimension), y: z.number().min(0).lt(maxDimension) };
const delta = z.number().min(-32_768).max(32_768);
const keyName = z.string().min(1).max(64).refine(printable);
const inputModifier = z.enum(["Alt", "Control", "Meta", "Shift"]);
const inputModifiers = z.array(inputModifier).max(4);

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

export const humanInput = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("click"),
    ...point,
    button: z.enum(["left", "right", "middle"]).optional(),
    modifiers: inputModifiers.optional(),
  }),
  z.object({
    type: z.literal("down"),
    ...point,
    button: z.enum(["left", "right", "middle"]).optional(),
    modifiers: inputModifiers.optional(),
  }),
  z
    .object({
      type: z.literal("up"),
      x: point.x.optional(),
      y: point.y.optional(),
      button: z.enum(["left", "right", "middle"]).optional(),
    })
    .refine((value) => (value.x === undefined) === (value.y === undefined), {
      message: "Up coordinates must include both x and y",
    }),
  z.object({ type: z.literal("move"), ...point }),
  z.object({
    type: z.literal("swipe"),
    x1: point.x,
    y1: point.y,
    x2: point.x,
    y2: point.y,
    durationMs: z.int().min(1).max(surfaceTakeoverIdleMs).optional(),
    modifiers: inputModifiers.optional(),
  }),
  z.object({
    type: z.literal("scroll"),
    ...point,
    deltaX: delta,
    deltaY: delta,
    modifiers: inputModifiers.optional(),
  }),
  z.object({ type: z.literal("text"), text: surfaceText }),
  z.object({
    type: z.literal("key"),
    key: keyName,
    code: keyName.optional(),
    modifiers: inputModifiers.optional(),
  }),
  z.object({ type: z.literal("navigate"), url: z.string().min(1).max(8192) }),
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
  if (
    "x" in input &&
    input.x !== undefined &&
    input.y !== undefined &&
    !isSurfacePoint({ x: input.x, y: input.y }, size)
  )
    throw Error("Input is outside the surface");
  if (
    input.type === "swipe" &&
    (!isSurfacePoint({ x: input.x1, y: input.y1 }, size) ||
      !isSurfacePoint({ x: input.x2, y: input.y2 }, size))
  )
    throw Error("Swipe is outside the surface");
  if ("modifiers" in input && input.modifiers) input.modifiers = [...new Set(input.modifiers)];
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
  standby: z.literal(true).optional(),
  agentControl: z.boolean().optional(),
  projection: z.enum(["idle", "requesting", "active"]).optional(),
  approval: surfaceApproval.optional(),
  stream: z.enum(["av", "video"]).optional(),
  viewport: z.literal(true).optional(),
  lan: z.literal(true).optional(),
  liveDrag: z.literal(true).optional(),
});

export const surfaceLease = z.object({
  runId: z.uuid().optional(),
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
const requestId = z.string().min(1).max(256).optional();
const geometryEpoch = z.int().nonnegative().optional();
export const surfacePeerRef = z.object({ page: z.uuid(), link: z.uuid(), channel: z.uuid() });
const surfacePeerBinding = surfacePeerRef.omit({ page: true }).extend({
  owner: browserOwner,
});
const watch = z.object({ type: z.literal("surface_watch"), ...target, tier });
const watchRequest = watch.extend({
  requestId: id,
  peer: surfacePeerRef.optional(),
  candidate: z.literal(true).optional(),
  lan: z.uuid().optional(),
});
export type SurfaceWatchRequest = z.infer<typeof watchRequest>;
export type SurfaceWatchFailureCode = "media" | "denied" | "unavailable";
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
const inputSeq = z.number().refine(isInputSequence);
const input = z.object({
  type: z.literal("surface_human_input"),
  inputSeq,
  ...target,
  leaseId: id,
  geometryEpoch,
  input: humanInput,
});
export const surfaceInputReceipt = z.object({
  type: z.literal("surface_input_receipt"),
  ...target,
  leaseId: id,
  inputSeq,
  status: z.enum(inputStatuses),
});
export type SurfaceInputReceipt = z.infer<typeof surfaceInputReceipt>;
const snapshot = z.object({
  type: z.literal("surface_snapshot"),
  ...target,
  requestId,
  viewport: surfaceViewport.optional(),
});
export const surfaceLanQuery = z.object({
  type: z.literal("surface_lan"),
  ...target,
  requestId: z.uuid(),
});
export const surfaceLanGrant = surfaceLanQuery.extend({ session: z.uuid() });
export const surfaceLanPath = "/api/direct/surface";
export const surfaceLanPing = "/api/direct/ping";
const lanEndpoint = z.url({ protocol: /^wss$/ }).refine((value) => {
  const endpoint = new URL(value);
  return (
    endpoint.pathname === surfaceLanPath &&
    !endpoint.username &&
    !endpoint.password &&
    !endpoint.search &&
    !endpoint.hash
  );
});
export const surfaceLanReply = surfaceLanGrant.extend({
  ticket: z.uuid(),
  endpoints: z.array(lanEndpoint).min(1).max(16),
  certificate: z.string().min(1).max(16_384),
});
export const surfaceLanLeaseMs = SURFACE_LAN_LEASE_MS;
export const maxSurfacePeers = 128;
const lanBinding = z.object({
  session: z.uuid(),
  active: z.boolean(),
  renewal: z.int().nonnegative(),
});
export const surfaceLanOpen = z.object({
  type: z.literal("open"),
  ...target,
  ticket: z.uuid(),
  challenge: z.uuid(),
});
export const surfaceLanReady = surfaceLanOpen
  .omit({ ticket: true })
  .extend({ type: z.literal("ready") });
export const surfaceLanSelected = z.object({
  type: z.literal("selected"),
  ...target,
  session: z.uuid(),
});
export const surfaceLanNext = z.object({
  type: z.literal("next"),
  viewport: surfaceViewport.optional(),
});
export const surfaceLanMessage = z.discriminatedUnion("type", [
  surfaceLanOpen,
  surfaceLanNext,
  input,
]);
export type SurfaceLanBinding = z.infer<typeof lanBinding>;
export type SurfaceLanQuery = z.infer<typeof surfaceLanQuery>;
export type SurfaceLanGrant = z.infer<typeof surfaceLanGrant>;
export type SurfaceLanReply = z.infer<typeof surfaceLanReply>;

export const delegateSurface = z.object({
  type: z.literal("surface_delegate"),
  ...target,
  workspaceId: id,
  agentId: id,
  release: id.optional(),
  readOnly: z.boolean().optional(),
  ttlMs: z.int().min(1000).max(maxSurfaceLeaseMs),
});
export const surfaceOperation = z.discriminatedUnion("type", [
  z.object({ type: z.literal("observe"), screenshot: z.boolean().optional() }),
  z.object({ type: z.literal("read"), selector: z.string().min(1).max(256) }),
  z.object({ type: z.literal("activate"), ref: id }),
  z.object({ type: z.literal("fill"), ref: id, text: surfaceText }),
  z.object({ type: z.literal("input"), input: humanInput }),
]);
export const surfaceAgentMessage = z.object({
  type: z.literal("surface_agent"),
  ...target,
  leaseId: id,
  geometryEpoch,
  operation: surfaceOperation,
});
export type SurfaceAgentMessage = z.infer<typeof surfaceAgentMessage>;
export type DelegateSurface = z.infer<typeof delegateSurface>;

export const surfaceListRequest = z.object({
  type: z.literal("surface_list"),
  hostId: id.optional(),
  includeStandby: z.literal(true).optional(),
  requestId,
});
export type SurfaceListRequest = z.infer<typeof surfaceListRequest>;

export const surfaceClientMessage = z.discriminatedUnion("type", [
  surfaceListRequest,
  delegateSurface,
  watchRequest,
  unwatch,
  grant,
  revoke,
  input,
  snapshot,
  surfaceLanQuery,
]);

export const surfaceReleaseMessage = z.discriminatedUnion("type", [
  unwatch,
  revoke.extend({ leaseId: id }),
]);

export const surfaceNodeMessage = z.discriminatedUnion("type", [
  watch.extend({
    peers: z.array(surfacePeerBinding).max(maxSurfacePeers).optional(),
    lan: z.array(lanBinding).max(maxSurfacePeers).optional(),
  }),
  grant.extend({ lease: surfaceLease }),
  ...surfaceReleaseMessage.options,
  input.extend({ staleGeometry: z.literal(true).optional() }),
  snapshot,
]);

export const surfacePeerInputMessage = input;
export type SurfacePeerInputMessage = z.infer<typeof surfacePeerInputMessage>;
export type SurfaceClientMessage = z.infer<typeof surfaceClientMessage>;
export type SurfaceNodeMessage = z.infer<typeof surfaceNodeMessage>;
export type SurfaceSnapshotMessage = z.infer<typeof snapshot>;
export type SurfaceNodeNotification = Exclude<SurfaceNodeMessage, SurfaceSnapshotMessage>;
export type SurfacePeerRef = z.infer<typeof surfacePeerRef>;
export type SurfacePeerBinding = z.infer<typeof surfacePeerBinding>;
export type SurfaceListReply = {
  type: "surface_list";
  hostId?: string;
  surfaces: SurfaceInfo[];
  requestId?: string;
};
export type SurfaceStateMessage = {
  type: "surface_state";
  surface: SurfaceInfo;
  geometryEpoch?: number;
};

const frame = z.object({
  type: z.literal("surface_frame"),
  hostId: id,
  geometryEpoch,
  meta: z.object({
    surfaceId: id,
    width: dimension,
    height: dimension,
    seq: z.int().nonnegative(),
    timestamp: z.int().nonnegative(),
    mime: z.enum(["image/webp", "image/jpeg"]),
    tier,
    region: surfaceRegion.optional(),
    bytes: z
      .int()
      .positive()
      .max(256 * 1024),
  }),
});
export const surfacePeerFrame = frame;
export const surfaceSnapshotReply = frame.extend({
  data: z.string().min(1).max(350_000),
  requestId,
});
const overlay = z.object({
  type: z.literal("surface_overlay"),
  hostId: id,
  overlay: z.object({
    surfaceId: id,
    seq: z.int().nonnegative(),
    timestamp: z.int().nonnegative(),
    action: z.enum(["click", "tap", "swipe", "type", "navigate", "scroll", "wait"]),
    label: z.string().max(256),
    rect: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional(),
    point: z.object({ x: z.number(), y: z.number() }).optional(),
    endPoint: z.object({ x: z.number(), y: z.number() }).optional(),
  }),
});
export const surfaceDeviceMessage = z.discriminatedUnion("type", [
  surfaceInputReceipt,
  z.object({ type: z.literal("surface_register"), surface: surfaceRegistration, geometryEpoch }),
  surfaceSnapshotReply.omit({ requestId: true }),
  overlay,
]);
export type SurfaceFrameMessage = z.infer<typeof frame> & { data?: string };
export type SurfaceOverlayMessage = z.infer<typeof overlay>;
export type SurfaceSnapshotReply = z.infer<typeof surfaceSnapshotReply>;
