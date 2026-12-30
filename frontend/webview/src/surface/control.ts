import { t as uiText } from "../i18n/runtime";
import type { SurfaceInputReceipt } from "yoke-wire/protocol/surface";
import { InputWindow } from "./inputWindow";
import type {
  SurfaceAction,
  SurfaceControlMode,
  SurfaceHumanInput,
  SurfaceInfo,
  SurfaceLease,
} from "./types";

const leaseTtlMs = 60_000;
const controlConfirmationMs = 35_000;
const maxRetiredLeases = 512;

export function canHandBackToAI(surface: SurfaceInfo, workspaceId?: string, local?: boolean) {
  return surface.kind !== "android" || !!local || !!workspaceId?.trim();
}

export class RetiredSurfaceLeases {
  private readonly expirations = new Map<string, number>();

  retire(lease?: SurfaceLease) {
    const now = Date.now();
    if (!lease || lease.expiresAt <= now) return;
    for (const [id, expiry] of this.expirations) if (expiry <= now) this.expirations.delete(id);
    const expiry = this.expirations.get(lease.leaseId) ?? 0;
    this.expirations.set(lease.leaseId, Math.max(expiry, lease.expiresAt));
    if (this.expirations.size > maxRetiredLeases) {
      const oldest = this.expirations.keys().next().value;
      if (oldest !== undefined) this.expirations.delete(oldest);
    }
  }

  rejects(lease?: SurfaceLease) {
    if (!lease) return false;
    const now = Date.now();
    const expiry = this.expirations.get(lease.leaseId);
    if (expiry !== undefined && expiry <= now) this.expirations.delete(lease.leaseId);
    return lease.expiresAt <= now || (expiry !== undefined && expiry > now);
  }
}

export interface ControlViewer {
  workspaceId?: string;
  update(state: SurfaceControlView): void;
}

type Pending =
  | { kind: "takeover"; viewer: ControlViewer; previous?: string }
  | { kind: "handoff"; viewer: ControlViewer; releasing?: string }
  | { kind: "release"; viewer: ControlViewer; releasing: string }
  | { kind: "stop" };

export interface SurfaceControlView {
  mode?: SurfaceControlMode;
  lease?: SurfaceLease;
  leaseExpiresAt?: number;
  ownedLeaseId?: string;
  pending?: Pending["kind"];
  waitingForState: boolean;
  takeoverAllowed: boolean;
  error?: string;
}

export class SurfaceControl {
  private surface?: SurfaceInfo;
  private owner?: { viewer: ControlViewer; leaseId: string; inputs: InputWindow };
  private pending?: Pending;
  private confirmation?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;
  private requestedState?: number;
  private stateVersion = 0;
  private error?: string;

  constructor(
    private waitingForState: boolean,
    private readonly retiredLeases: RetiredSurfaceLeases,
    private readonly send: (action: SurfaceAction | { type: "surface_list" }) => boolean,
    private readonly changed: () => void,
  ) {}

  private activeLease() {
    const lease = this.surface?.lease;
    const remaining = lease ? lease.expiresAt - Date.now() : 0;
    return remaining > 0 && remaining <= 5 * 60_000 ? lease : undefined;
  }

  private clearOwner() {
    this.owner?.inputs.close();
    this.owner = undefined;
  }

  private inputFailed(lease: SurfaceLease) {
    if (this.owner?.leaseId !== lease.leaseId) return;
    this.clearOwner();
    this.retiredLeases.retire(lease);
    this.error = uiText("inputConfirmationLostTakeControlAgain");
    this.send({ type: "surface_lease_revoke", leaseId: lease.leaseId, reason: "input_reset" });
    this.changed();
  }

  receipt(message: SurfaceInputReceipt) {
    this.owner?.inputs.receipt(message);
  }

  private mode(lease = this.activeLease()) {
    if (!this.surface) return;
    if (!this.surface.available || (this.surface.lease && !lease)) return "idle";
    return this.surface.controlMode;
  }

  private ownedLease(viewer: ControlViewer) {
    const lease = this.activeLease();
    if (
      this.surface?.available &&
      lease?.holder === "human" &&
      this.owner?.viewer === viewer &&
      this.owner.leaseId === lease.leaseId
    )
      return lease;
  }

  private heldBy(viewer: ControlViewer) {
    if (
      this.pending ||
      this.waitingForState ||
      (this.surface?.projection && this.surface.projection !== "active")
    )
      return;
    const lease = this.ownedLease(viewer);
    if (!this.retiredLeases.rejects(lease)) return lease;
  }

  view(viewer: ControlViewer): SurfaceControlView {
    const stopping = this.pending?.kind === "stop";
    const lease = stopping ? undefined : this.activeLease();
    return {
      mode: stopping ? "idle" : this.mode(lease),
      lease,
      leaseExpiresAt: stopping ? undefined : (lease?.expiresAt ?? this.surface?.leaseExpiresAt),
      ownedLeaseId: this.heldBy(viewer)?.leaseId,
      pending: this.pending?.kind,
      waitingForState: this.waitingForState,
      takeoverAllowed: !this.pending && !this.waitingForState && !this.owner,
      error: this.error,
    };
  }

  private setPending(pending?: Pending) {
    clearTimeout(this.confirmation);
    this.pending = pending;
    if (pending)
      this.confirmation = setTimeout(() => {
        this.error = uiText("theDeviceHasYetToConfirmThe");
        if (pending.kind !== "takeover") this.setPending();
        this.synchronize();
        this.changed();
        this.requestState();
      }, controlConfirmationMs);
  }

  private synchronize() {
    this.waitingForState = true;
    this.stateVersion++;
  }

  requestState() {
    if (!this.waitingForState || this.requestedState !== undefined) return;
    this.requestedState = this.stateVersion;
    if (!this.send({ type: "surface_list" })) this.requestedState = undefined;
  }

  invalidateStateQuery() {
    this.requestedState = undefined;
  }

  private discardsGrant(lease: SurfaceLease) {
    return (
      this.waitingForState &&
      (this.pending?.kind === "stop" ||
        (this.pending?.kind !== "takeover" && lease.holder === "human"))
    );
  }

  acceptsState({ lease }: SurfaceInfo) {
    if (lease && this.discardsGrant(lease)) this.retiredLeases.retire(lease);
    return !this.retiredLeases.rejects(lease);
  }

  confirmState(surface: SurfaceInfo) {
    const version = this.requestedState;
    if (version === undefined) return false;
    if (surface.lease && this.discardsGrant(surface.lease))
      this.retiredLeases.retire(surface.lease);
    this.requestedState = undefined;
    if (version !== this.stateVersion) {
      this.requestState();
      return false;
    }
    this.waitingForState = false;
    if (this.pending?.kind === "stop") {
      this.setPending();
      if (surface.controlMode !== "idle")
        this.error = uiText("theDeviceStillReportsAnActiveController");
    }
    const request = this.pending;
    this.stateChanged(surface);
    if (request?.kind === "takeover" && this.pending === request) {
      this.setPending();
      this.changed();
    }
    return true;
  }

  stateChanged(surface: SurfaceInfo) {
    const previous = this.surface?.lease;
    const stopped =
      this.surface?.projection === "active" &&
      (surface.projection === "idle" || surface.projection === "requesting");
    if (stopped) {
      this.clearOwner();
      if (previous?.holder === "human") this.retiredLeases.retire(previous);
      if (this.pending && this.pending.kind !== "stop") this.setPending();
    }
    if (!surface.available || previous?.leaseId !== surface.lease?.leaseId)
      this.retiredLeases.retire(previous);
    this.surface = surface;
    const lease = this.activeLease();
    if (!surface.available || lease?.leaseId !== this.owner?.leaseId) this.clearOwner();
    clearTimeout(this.expiry);
    if (lease)
      this.expiry = setTimeout(
        () => {
          this.clearOwner();
          this.changed();
        },
        Math.max(1, lease.expiresAt - Date.now()),
      );

    const pending = this.pending;
    if (!surface.available) {
      this.retiredLeases.retire(lease);
      this.setPending();
    } else if (
      pending?.kind === "takeover" &&
      !this.waitingForState &&
      lease?.holder === "human" &&
      lease.leaseId !== pending.previous &&
      !this.retiredLeases.rejects(lease) &&
      lease.workspaceId === pending.viewer.workspaceId
    ) {
      this.owner = {
        viewer: pending.viewer,
        leaseId: lease.leaseId,
        inputs: new InputWindow(lease.leaseId, this.send, () => this.inputFailed(lease)),
      };
      this.error = undefined;
      this.setPending();
    } else if (pending?.kind === "release") {
      if (lease?.leaseId !== pending.releasing) this.setPending();
    } else if (pending?.kind === "handoff") {
      if (pending.releasing) {
        if (this.mode(lease) === "idle") {
          this.grant({ kind: "handoff", viewer: pending.viewer }, "ai");
          return;
        }
        if (lease?.leaseId !== pending.releasing) this.setPending();
      } else if (lease?.holder === "ai") {
        this.setPending();
      }
    }
    this.changed();
  }

  private grant(
    pending: Extract<Pending, { kind: "takeover" | "handoff" }>,
    holder: SurfaceLease["holder"],
  ) {
    this.setPending(pending);
    this.changed();
    if (this.pending !== pending) return;
    if (
      !this.send({
        type: "surface_lease_grant",
        holder,
        workspaceId: pending.viewer.workspaceId,
        ttlMs: leaseTtlMs,
      }) &&
      this.pending === pending
    ) {
      this.setPending();
      this.error = uiText("couldNotRequestControl");
      this.changed();
    }
  }

  takeOver(viewer: ControlViewer) {
    if (!this.view(viewer).takeoverAllowed || this.surface?.available === false) return;
    this.error = undefined;
    this.grant({ kind: "takeover", viewer, previous: this.surface?.lease?.leaseId }, "human");
  }

  grantFailed() {
    if (this.pending?.kind !== "takeover" && this.pending?.kind !== "handoff") return;
    this.setPending();
    this.error =
      this.surface?.kind === "android"
        ? uiText("thePhoneDeniedControlCheckAccessibilityPermissions")
        : uiText("theDeviceDeniedControl");
    this.changed();
  }

  handBack(viewer: ControlViewer, local: boolean) {
    const lease = this.heldBy(viewer);
    if (!lease || !this.surface) return;
    this.owner?.inputs.close();
    this.error = undefined;
    this.retiredLeases.retire(lease);
    const pending: Pending = {
      kind: canHandBackToAI(this.surface, viewer.workspaceId, local) ? "handoff" : "release",
      viewer,
      releasing: lease.leaseId,
    };
    this.setPending(pending);
    this.changed();
    if (this.pending !== pending) return;
    if (!this.send({ type: "surface_lease_revoke", leaseId: lease.leaseId, reason: "hand-back" })) {
      this.setPending();
      this.error = uiText("couldNotReturnControl");
      this.changed();
    }
  }

  stop() {
    this.retiredLeases.retire(this.surface?.lease);
    this.clearOwner();
    this.error = undefined;
    this.synchronize();
    const pending = { kind: "stop" } as const;
    this.setPending(pending);
    this.changed();
    if (this.pending !== pending) return;
    if (this.send({ type: "surface_lease_revoke", reason: "emergency-stop" })) {
      queueMicrotask(() => this.requestState());
    } else {
      this.setPending();
      this.error = uiText("couldNotRevokeControl");
      this.changed();
    }
  }

  input(viewer: ControlViewer, leaseId: string, input: SurfaceHumanInput, geometryEpoch?: number) {
    if (!this.owner || this.heldBy(viewer)?.leaseId !== leaseId) return false;
    return this.owner.inputs.submit({
      input,
      ...(geometryEpoch === undefined ? {} : { geometryEpoch }),
    });
  }

  leave(viewer: ControlViewer) {
    const lease = this.ownedLease(viewer);
    const request = this.pending;
    const canceledTakeover = request?.kind === "takeover" && request.viewer === viewer;
    if (request && "viewer" in request && request.viewer === viewer) this.setPending();
    this.retiredLeases.retire(lease);
    if (this.owner?.viewer === viewer) this.clearOwner();
    if (canceledTakeover) this.synchronize();
    this.changed();
    if (lease)
      this.send({ type: "surface_lease_revoke", leaseId: lease.leaseId, reason: "preview-closed" });
    return canceledTakeover;
  }

  reset() {
    if (this.pending) this.synchronize();
    if (this.surface?.lease?.holder === "human") this.retiredLeases.retire(this.surface.lease);
    this.setPending();
    clearTimeout(this.expiry);
    this.requestedState = undefined;
    this.clearOwner();
    this.surface = undefined;
    this.changed();
    return this.waitingForState;
  }
}
