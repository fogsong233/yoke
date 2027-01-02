import type { SurfaceApproval, SurfaceRegion, SurfaceViewport } from "yoke-wire/protocol/surface";

export type SurfaceKind = "browser" | "android" | "desktop";
export type SurfaceRouteTier = "direct" | "relay" | "server";
export type SurfaceControlMode = "idle" | "ai" | "human";

export interface SurfaceInfo {
  agentControl?: boolean;
  controller?: { workspaceId: string; agentId: string; runId: string };
  id: string;
  hostId: string;
  kind: SurfaceKind;
  title: string;
  width: number;
  height: number;
  available: boolean;
  standby?: true;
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

export interface SurfaceLease {
  leaseId: string;
  holder: "ai" | "human";
  workspaceId?: string;
  grantedAt: number;
  expiresAt: number;
}

export interface SurfaceFrameMeta {
  surfaceId: string;
  seq: number;
  timestamp: number;
  mime: "image/webp" | "image/jpeg";
  width: number;
  height: number;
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
  rect?: { x: number; y: number; w: number; h: number };
  point?: { x: number; y: number };
  endPoint?: { x: number; y: number };
}

export type SurfaceHumanInput =
  | { type: "navigate"; url: string }
  | {
      type: "click";
      x: number;
      y: number;
      button?: "left" | "right" | "middle";
      modifiers?: string[];
    }
  | {
      type: "down";
      x: number;
      y: number;
      button?: "left" | "right" | "middle";
      modifiers?: string[];
    }
  | { type: "up"; x?: number; y?: number; button?: "left" | "right" | "middle" }
  | { type: "move"; x: number; y: number }
  | { type: "swipe"; x1: number; y1: number; x2: number; y2: number; durationMs?: number }
  | {
      type: "scroll";
      x: number;
      y: number;
      deltaX: number;
      deltaY: number;
      modifiers?: string[];
    }
  | { type: "text"; text: string; source?: "clipboard" }
  | { type: "key"; key: string; code?: string; modifiers?: string[] }
  | { type: "nav"; action: "back" | "forward" | "reload" | "home" | "recents" };

export interface SurfaceTarget {
  hostId: string;
  surfaceId: string;
}

export type SurfaceAction =
  | {
      type: "surface_lease_grant";
      holder: SurfaceLease["holder"];
      workspaceId?: string;
      ttlMs: number;
    }
  | { type: "surface_lease_revoke"; leaseId?: string; reason: string }
  | {
      type: "surface_human_input";
      inputSeq: number;
      leaseId: string;
      input: SurfaceHumanInput;
      geometryEpoch?: number;
    }
  | { type: "surface_snapshot"; requestId?: string; viewport?: SurfaceViewport };

export type SurfacePeerRef = { page: string; link: string; channel: string };

export type SurfaceRequest =
  | import("yoke-wire/protocol/surface").DelegateSurface
  | import("yoke-wire/protocol/surface").SurfaceWatchRequest
  | import("yoke-wire/protocol/surface").SurfaceLanQuery
  | (SurfaceTarget & (SurfaceAction | { type: "surface_unwatch" }))
  | import("yoke-wire/protocol/surface").SurfaceListRequest;

export type SurfaceEvent =
  | { type: "error"; operation: "surface_watch"; code: "denied" | "unavailable" }
  | { type: "error"; operation: "surface_lease_grant" | "surface_snapshot" }
  | { type: "connected" }
  | { type: "listed"; surface: SurfaceInfo; geometryEpoch?: number; requestId?: string }
  | { type: "route"; tier: SurfaceRouteTier; local?: boolean; lan?: boolean }
  | { type: "stats"; rttMs: number; fps: number }
  | { type: "disconnected" }
  | { type: "state"; surface: SurfaceInfo; geometryEpoch?: number }
  | { type: "frame-invalidated" }
  | {
      type: "frame";
      meta: SurfaceFrameMeta;
      bytes: ArrayBuffer;
      geometryEpoch?: number;
      coordinatesReady?: boolean;
    }
  | { type: "media"; stream: MediaStream | null; hasVideo: boolean; hasAudio: boolean }
  | { type: "overlay"; overlay: SurfaceOverlay; coordinateSpace?: "normalized" | "viewport" };
