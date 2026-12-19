import type {
  SurfaceAction,
  SurfaceControlMode,
  SurfaceHumanInput,
  SurfaceInfo,
  SurfaceLease,
} from "./types";

const leaseTtlMs = 60_000;
const controlConfirmationMs = 35_000;

export interface ControlViewer {
  workspaceId?: string;
  update(state: SurfaceControlView): void;
}

type Pending =
  | { kind: "takeover"; viewer: ControlViewer; previous?: string }
  | { kind: "handoff"; viewer: ControlViewer; releasing?: string }
  | { kind: "stop" };

export interface SurfaceControlView {
  mode?: SurfaceControlMode;
  lease?: SurfaceLease;
  ownedLeaseId?: string;
  pending?: Pending["kind"];
  waitingForState: boolean;
  takeoverAllowed: boolean;
  error?: string;
}

export class SurfaceControl {
  private surface?: SurfaceInfo;
  private owner?: { viewer: ControlViewer; leaseId: string };
  private readonly claimedLeases = new Set<string>();
  private pending?: Pending;
  private confirmation?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;
  private requestedState?: number;
  private stateVersion = 0;
  private error?: string;

  constructor(
    private waitingForState: boolean,
    private readonly send: (action: SurfaceAction | { type: "surface_list" }) => boolean,
    private readonly changed: () => void,
  ) {}

  private activeLease() {
    const lease = this.surface?.lease;
    const remaining = lease ? lease.expiresAt - Date.now() : 0;
    return remaining > 0 && remaining <= 5 * 60_000 ? lease : undefined;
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
    if (!this.pending && !this.waitingForState) return this.ownedLease(viewer);
  }

  view(viewer: ControlViewer): SurfaceControlView {
    const stopping = this.pending?.kind === "stop";
    const lease = stopping ? undefined : this.activeLease();
    return {
      mode: stopping ? "idle" : this.mode(lease),
      lease,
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
        this.error = "设备尚未确认控制权变更。";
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

  confirmState(surface: SurfaceInfo) {
    const version = this.requestedState;
    if (version === undefined) return false;
    this.requestedState = undefined;
    if (version !== this.stateVersion) {
      this.requestState();
      return false;
    }
    this.waitingForState = false;
    if (this.pending?.kind === "stop") {
      this.setPending();
      if (surface.controlMode !== "idle") this.error = "设备仍报告有控制者。";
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
    this.surface = surface;
    const lease = this.activeLease();
    if (!surface.available || lease?.leaseId !== this.owner?.leaseId) this.owner = undefined;
    clearTimeout(this.expiry);
    if (lease)
      this.expiry = setTimeout(
        () => {
          this.owner = undefined;
          this.changed();
        },
        Math.max(1, lease.expiresAt - Date.now()),
      );

    const pending = this.pending;
    if (!surface.available) {
      this.setPending();
    } else if (
      pending?.kind === "takeover" &&
      !this.waitingForState &&
      lease?.holder === "human" &&
      lease.leaseId !== pending.previous &&
      !this.claimedLeases.has(lease.leaseId) &&
      lease.workspaceId === pending.viewer.workspaceId
    ) {
      this.claimedLeases.add(lease.leaseId);
      this.owner = { viewer: pending.viewer, leaseId: lease.leaseId };
      this.error = undefined;
      this.setPending();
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
    pending: Extract<Pending, { viewer: ControlViewer }>,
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
      this.error = "控制请求发送失败。";
      this.changed();
    }
  }

  takeOver(viewer: ControlViewer) {
    if (!this.view(viewer).takeoverAllowed || this.surface?.available === false) return;
    this.error = undefined;
    this.grant({ kind: "takeover", viewer, previous: this.surface?.lease?.leaseId }, "human");
  }

  handBack(viewer: ControlViewer) {
    const lease = this.heldBy(viewer);
    if (!lease) return;
    this.error = undefined;
    const pending = { kind: "handoff", viewer, releasing: lease.leaseId } as const;
    this.setPending(pending);
    this.changed();
    if (this.pending !== pending) return;
    if (!this.send({ type: "surface_lease_revoke", leaseId: lease.leaseId, reason: "hand-back" })) {
      this.setPending();
      this.error = "交回请求发送失败。";
      this.changed();
    }
  }

  stop() {
    this.owner = undefined;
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
      this.error = "急停指令发送失败。";
      this.changed();
    }
  }

  input(viewer: ControlViewer, leaseId: string, input: SurfaceHumanInput) {
    if (this.heldBy(viewer)?.leaseId !== leaseId) return false;
    return this.send({ type: "surface_human_input", leaseId, input });
  }

  leave(viewer: ControlViewer) {
    const lease = this.ownedLease(viewer);
    const request = this.pending;
    const canceledTakeover = request?.kind === "takeover" && request.viewer === viewer;
    if (request && "viewer" in request && request.viewer === viewer) this.setPending();
    if (this.owner?.viewer === viewer) this.owner = undefined;
    if (canceledTakeover) this.synchronize();
    this.changed();
    if (lease)
      this.send({ type: "surface_lease_revoke", leaseId: lease.leaseId, reason: "preview-closed" });
    return canceledTakeover;
  }

  reset() {
    if (this.pending) this.synchronize();
    this.setPending();
    clearTimeout(this.expiry);
    this.requestedState = undefined;
    this.owner = undefined;
    this.surface = undefined;
    this.changed();
    return this.waitingForState;
  }
}
