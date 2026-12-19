import type {
  SurfaceEvent,
  SurfaceFrameMeta,
  SurfaceInfo,
  SurfaceLease,
  SurfaceOverlay,
  SurfaceTarget,
} from "./types";

type SurfacePacket = Extract<SurfaceEvent, { type: "state" | "frame" | "overlay" | "listed" }>;
export type ReceiveSurfacePacket = (
  packet: SurfacePacket,
  msgId?: string,
  seq?: number,
  timestamp?: number,
) => void;
type FrameHeader = { meta: SurfaceFrameMeta; msgId?: string; geometryEpoch?: number };
const maximumClockSkewMs = 5 * 60_000;

export function surfaceFrameFits(
  frame: Pick<SurfaceFrameMeta, "width" | "height">,
  source: Pick<SurfaceInfo, "width" | "height">,
) {
  return (
    Math.abs(frame.width * source.height - frame.height * source.width) <=
    2 * Math.max(source.width, source.height)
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

function surface(value: unknown): value is SurfaceInfo {
  return (
    record(value) &&
    typeof value.id === "string" &&
    typeof value.hostId === "string" &&
    (value.kind === "browser" || value.kind === "android" || value.kind === "desktop") &&
    typeof value.title === "string" &&
    dimensions(value) &&
    typeof value.available === "boolean" &&
    (value.controlMode === "idle" || value.controlMode === "ai" || value.controlMode === "human") &&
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
  const sequences = new Map<SurfacePacket["type"], number>();
  const timestamps = new Map<SurfacePacket["type"], number>();

  function keys(type: SurfacePacket["type"], msgId?: string, seq?: number, timestamp?: number) {
    const identities: string[] = [];
    if (msgId) identities.push(JSON.stringify([type, "msgId", msgId]));
    if (seq !== undefined && timestamp !== undefined)
      identities.push(JSON.stringify([type, "seq", seq, timestamp]));
    return identities;
  }

  return {
    switchMediaRoute() {
      sequences.delete("frame");
      sequences.delete("overlay");
      timestamps.delete("frame");
    },
    resetEpoch() {
      sequences.clear();
      timestamps.clear();
      seen.clear();
    },
    hasSeen(type: SurfacePacket["type"], msgId?: string, seq?: number, timestamp?: number) {
      return keys(type, msgId, seq, timestamp).some((key) => seen.has(key));
    },
    accept(type: SurfacePacket["type"], msgId?: string, seq?: number, timestamp?: number) {
      const identities = keys(type, msgId, seq, timestamp);
      if (identities.some((key) => seen.has(key))) return false;
      if (seq !== undefined && seq <= (sequences.get(type) ?? -1)) return false;
      if (timestamp !== undefined && timestamp < (timestamps.get(type) ?? -Infinity)) return false;
      if (seq !== undefined) sequences.set(type, seq);
      if (timestamp !== undefined) timestamps.set(type, timestamp);
      for (const key of identities) {
        seen.add(key);
        const oldest = seen.values().next().value;
        if (seen.size > 512 && oldest !== undefined) seen.delete(oldest);
      }
      return true;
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
    if (type === "surface_list" && Array.isArray(message.surfaces)) {
      const listed = (message.surfaces as unknown[]).find(
        (item): item is SurfaceInfo =>
          surface(item) && item.hostId === target.hostId && item.id === target.surfaceId,
      );
      const { requestId } = message;
      if (listed)
        receive(
          {
            type: "listed",
            surface: listed,
            ...layout,
            ...(typeof requestId === "string" ? { requestId } : {}),
          },
          msgId,
        );
      return;
    }
    if (type === "surface_state" && surface(message.surface)) {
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
