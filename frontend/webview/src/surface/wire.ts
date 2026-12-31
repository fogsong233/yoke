import { kernel } from "yoke-wire/kernel/runtime";
import {
  surfaceRegion,
  type SurfaceInputReceipt,
  type SurfaceWatchFailureCode,
} from "yoke-wire/protocol/surface";
import { readSurfaceApproval } from "yoke-wire/protocol/surface-approval";
import { readInputReceipt } from "yoke-wire/protocol/input-receipt";
import type {
  SurfaceEvent,
  SurfaceFrameMeta,
  SurfaceInfo,
  SurfaceLease,
  SurfaceOverlay,
  SurfaceTarget,
} from "./types";

type SurfacePacket =
  | SurfaceInputReceipt
  | { type: "watch-error"; code: SurfaceWatchFailureCode; requestId: string }
  | Extract<SurfaceEvent, { type: "state" | "frame" | "overlay" | "listed" | "error" }>;
type DeduplicationScope = SurfacePacket["type"] | "preview-frame";
export type ReceiveSurfacePacket = (
  packet: SurfacePacket,
  msgId?: string,
  seq?: number,
  timestamp?: number,
) => void;
type FrameHeader = { meta: SurfaceFrameMeta; msgId?: string; geometryEpoch?: number };
const maximumClockSkewMs = 5 * 60_000;

export function surfaceFrameFits(
  frame: Pick<SurfaceFrameMeta, "width" | "height" | "region">,
  source: Pick<SurfaceInfo, "width" | "height">,
  video = false,
) {
  const { region } = frame;
  if (
    region &&
    (region.x + region.width > source.width || region.y + region.height > source.height)
  )
    return false;
  return (
    kernel().frameCompatible(
      frame.width,
      frame.height,
      region?.width ?? source.width,
      region?.height ?? source.height,
      Number(video),
    ) === 1
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function number(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function sequence(value: unknown): value is number {
  return number(value) && Number.isSafeInteger(value) && value >= 0;
}

function timestamp(value: unknown): value is number {
  return sequence(value) && value <= Date.now() + maximumClockSkewMs;
}

function dimensions(value: Record<string, unknown>) {
  return sequence(value.width) && value.width > 0 && sequence(value.height) && value.height > 0;
}

function lease(value: unknown): value is SurfaceLease {
  return (
    record(value) &&
    typeof value.leaseId === "string" &&
    value.leaseId.length > 0 &&
    (value.holder === "ai" || value.holder === "human") &&
    (value.workspaceId === undefined || typeof value.workspaceId === "string") &&
    timestamp(value.grantedAt) &&
    sequence(value.expiresAt) &&
    value.expiresAt > value.grantedAt &&
    value.expiresAt - value.grantedAt <= maximumClockSkewMs
  );
}

export function isSurfaceInfo(value: unknown): value is SurfaceInfo {
  return (
    record(value) &&
    typeof value.id === "string" &&
    typeof value.hostId === "string" &&
    (value.kind === "browser" || value.kind === "android" || value.kind === "desktop") &&
    typeof value.title === "string" &&
    dimensions(value) &&
    typeof value.available === "boolean" &&
    (value.standby === undefined || (value.kind === "browser" && value.standby === true)) &&
    (value.agentControl === undefined || typeof value.agentControl === "boolean") &&
    (value.controller === undefined ||
      (record(value.controller) &&
        typeof value.controller.workspaceId === "string" &&
        typeof value.controller.agentId === "string" &&
        typeof value.controller.runId === "string")) &&
    (value.projection === undefined ||
      value.projection === "idle" ||
      value.projection === "requesting" ||
      value.projection === "active") &&
    (value.approval === undefined || readSurfaceApproval(value.approval) !== undefined) &&
    (value.stream === undefined || value.stream === "av" || value.stream === "video") &&
    (value.viewport === undefined || value.viewport === true) &&
    (value.lan === undefined || value.lan === true) &&
    (value.controlMode === "idle" || value.controlMode === "ai" || value.controlMode === "human") &&
    (value.leaseExpiresAt === undefined || sequence(value.leaseExpiresAt)) &&
    (value.geometryEpoch === undefined || sequence(value.geometryEpoch)) &&
    (value.lease === undefined || (lease(value.lease) && value.lease.holder === value.controlMode))
  );
}

function frame(value: unknown): value is SurfaceFrameMeta {
  return (
    record(value) &&
    typeof value.surfaceId === "string" &&
    sequence(value.seq) &&
    timestamp(value.timestamp) &&
    (value.mime === "image/webp" || value.mime === "image/jpeg") &&
    dimensions(value) &&
    (value.region === undefined || surfaceRegion.safeParse(value.region).success) &&
    (value.tier === "direct" || value.tier === "relay" || value.tier === "server") &&
    sequence(value.bytes) &&
    value.bytes > 0
  );
}

function point(value: unknown): value is { x: number; y: number } {
  return record(value) && number(value.x) && number(value.y);
}

function rect(value: unknown) {
  return (
    record(value) &&
    number(value.w) &&
    value.w >= 0 &&
    number(value.h) &&
    value.h >= 0 &&
    point(value)
  );
}

function overlay(value: unknown): value is SurfaceOverlay {
  return (
    record(value) &&
    typeof value.surfaceId === "string" &&
    sequence(value.seq) &&
    timestamp(value.timestamp) &&
    typeof value.action === "string" &&
    ["click", "tap", "swipe", "type", "navigate", "scroll", "wait"].includes(value.action) &&
    typeof value.label === "string" &&
    (value.rect === undefined || rect(value.rect)) &&
    (value.point === undefined || point(value.point)) &&
    (value.endPoint === undefined || point(value.endPoint))
  );
}

export function surfaceDeduper() {
  const seen = new Set<string>();
  const discardedFrames = new Set<string>();
  const sequences = new Map<DeduplicationScope | "versioned-frame", number>();
  const timestamps = new Map<DeduplicationScope | "versioned-frame", number>();
  let frameEpoch: number | undefined;

  function keys(
    type: DeduplicationScope,
    msgId?: string,
    seq?: number,
    timestamp?: number,
    geometryEpoch?: number,
  ) {
    const identities: string[] = [];
    if (msgId) identities.push(JSON.stringify([type, geometryEpoch, "msgId", msgId]));
    if (seq !== undefined && timestamp !== undefined)
      identities.push(JSON.stringify([type, geometryEpoch, "seq", seq, timestamp]));
    return identities;
  }

  function hasSeen(
    type: DeduplicationScope,
    msgId?: string,
    seq?: number,
    timestamp?: number,
    geometryEpoch?: number,
  ) {
    return keys(type, msgId, seq, timestamp, geometryEpoch).some((key) => seen.has(key));
  }

  function rememberKeys(history: Set<string>, identities: string[]) {
    for (const key of identities) {
      history.add(key);
      const oldest = history.values().next().value;
      if (history.size > 512 && oldest !== undefined) history.delete(oldest);
    }
  }

  function accept(
    type: DeduplicationScope,
    msgId?: string,
    seq?: number,
    timestamp?: number,
    geometryEpoch?: number,
  ) {
    const identities = keys(type, msgId, seq, timestamp, geometryEpoch);
    if (identities.some((key) => seen.has(key))) return false;
    const scope = geometryEpoch === undefined ? type : "versioned-frame";
    if (scope === "versioned-frame" && geometryEpoch !== frameEpoch) {
      frameEpoch = geometryEpoch;
      sequences.delete(scope);
      timestamps.delete(scope);
    }
    if (seq !== undefined && seq <= (sequences.get(scope) ?? -1)) return false;
    if (timestamp !== undefined && timestamp < (timestamps.get(scope) ?? -Infinity)) return false;
    if (seq !== undefined) sequences.set(scope, seq);
    if (timestamp !== undefined) timestamps.set(scope, timestamp);
    rememberKeys(seen, identities);
    return true;
  }

  return {
    switchMediaRoute() {
      sequences.delete("frame");
      sequences.delete("versioned-frame");
      sequences.delete("preview-frame");
      sequences.delete("overlay");
      timestamps.delete("frame");
      timestamps.delete("versioned-frame");
      timestamps.delete("preview-frame");
    },
    resetEpoch() {
      sequences.clear();
      timestamps.clear();
      seen.clear();
      discardedFrames.clear();
      frameEpoch = undefined;
    },
    hasSeen,
    hasSeenFrame(
      { meta, geometryEpoch }: Extract<SurfaceEvent, { type: "frame" }>,
      msgId?: string,
    ) {
      const identities = keys("frame", msgId, meta.seq, meta.timestamp, geometryEpoch);
      return (
        identities.some((key) => seen.has(key) || discardedFrames.has(key)) ||
        hasSeen("preview-frame", msgId, meta.seq, meta.timestamp, geometryEpoch)
      );
    },
    rememberDiscardedFrame(
      { meta, geometryEpoch }: Extract<SurfaceEvent, { type: "frame" }>,
      msgId?: string,
    ) {
      rememberKeys(discardedFrames, keys("frame", msgId, meta.seq, meta.timestamp, geometryEpoch));
    },
    accept,
    acceptFrame(
      { meta, geometryEpoch }: Extract<SurfaceEvent, { type: "frame" }>,
      msgId: string | undefined,
      trusted: boolean,
    ) {
      return accept(
        trusted ? "frame" : "preview-frame",
        msgId,
        meta.seq,
        meta.timestamp,
        geometryEpoch,
      );
    },
  };
}

function fromBase64(data: string, size: number) {
  if (data.length > Math.ceil(size / 3) * 4) return;
  try {
    const decoded = atob(data);
    if (decoded.length === size)
      return Uint8Array.from(decoded, (char) => char.charCodeAt(0)).buffer;
  } catch {
    return;
  }
}

export function surfaceReceiver(
  target: SurfaceTarget,
  scoped: boolean,
  receive: ReceiveSurfacePacket,
) {
  let pending: FrameHeader | undefined;

  function deliver({ meta, msgId, geometryEpoch }: FrameHeader, bytes: ArrayBuffer) {
    if (meta.bytes === bytes.byteLength)
      receive(
        {
          type: "frame",
          meta,
          bytes,
          ...(geometryEpoch === undefined ? {} : { geometryEpoch }),
        },
        msgId,
        meta.seq,
        meta.timestamp,
      );
  }

  return (raw: unknown) => {
    const header = pending;
    pending = undefined;
    if (raw instanceof ArrayBuffer) {
      if (header) deliver(header, raw);
      return;
    }
    let message: unknown;
    try {
      message = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch {
      return;
    }
    if (!record(message)) return;
    const { hostId, type, msgId: id, seq, timestamp: time, geometryEpoch } = message;
    if ((seq !== undefined && !sequence(seq)) || (time !== undefined && !timestamp(time))) return;
    if (geometryEpoch !== undefined && !sequence(geometryEpoch)) return;
    const layout = geometryEpoch === undefined ? {} : { geometryEpoch };
    const msgId = typeof id === "string" ? id : undefined;
    if (type === "surface_input_receipt") {
      const receipt = readInputReceipt(message);
      if (receipt && receipt.hostId === target.hostId && receipt.surfaceId === target.surfaceId)
        receive(receipt);
      return;
    }
    if (
      type === "surface_error" &&
      hostId === target.hostId &&
      message.surfaceId === target.surfaceId
    ) {
      const { operation, code, requestId } = message;
      if (operation === "surface_lease_grant" || operation === "surface_snapshot")
        receive({ type: "error", operation });
      else if (!scoped && operation === "surface_watch" && typeof requestId === "string")
        receive({
          type: "watch-error",
          requestId,
          code: code === "media" || code === "denied" ? code : "unavailable",
        });
      return;
    }
    if (type === "surface_list" && Array.isArray(message.surfaces)) {
      const listed = (message.surfaces as unknown[]).find(
        (item): item is SurfaceInfo =>
          isSurfaceInfo(item) && item.hostId === target.hostId && item.id === target.surfaceId,
      );
      const { requestId } = message;
      if (listed)
        receive(
          {
            type: "listed",
            surface: listed,
            ...layout,
            ...(listed.geometryEpoch === undefined ? {} : { geometryEpoch: listed.geometryEpoch }),
            ...(typeof requestId === "string" ? { requestId } : {}),
          },
          msgId,
        );
      return;
    }
    if (type === "surface_state" && isSurfaceInfo(message.surface)) {
      if (
        (hostId === undefined || hostId === target.hostId) &&
        message.surface.hostId === target.hostId &&
        message.surface.id === target.surfaceId
      )
        receive({ type: "state", surface: message.surface, ...layout }, msgId, seq, time);
      return;
    }
    if (hostId !== target.hostId && !(scoped && hostId === undefined)) return;
    if (type === "surface_overlay" && overlay(message.overlay)) {
      if (message.overlay.surfaceId === target.surfaceId) {
        const { coordinateSpace } = message;
        receive(
          {
            type: "overlay",
            overlay: message.overlay,
            coordinateSpace:
              coordinateSpace === "normalized" || coordinateSpace === "viewport"
                ? coordinateSpace
                : undefined,
          },
          msgId,
          message.overlay.seq,
          message.overlay.timestamp,
        );
      }
    }
    if (type === "surface_frame" && frame(message.meta)) {
      if (message.meta.surfaceId !== target.surfaceId) return;
      const next = { meta: message.meta, msgId, geometryEpoch };
      if (typeof message.data === "string") {
        const bytes = fromBase64(message.data, next.meta.bytes);
        if (bytes) deliver(next, bytes);
      } else pending = next;
    }
  };
}
