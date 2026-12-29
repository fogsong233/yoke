import { InputFailure, OrderedInput } from "./ordered-input";
import {
  maxSurfaceLeaseMs,
  sanitizeSurfaceHumanInput,
  surfaceCaptureProfiles,
  surfaceLeaseActive,
  surfaceNodeMessage,
  surfaceRegistration,
  surfaceTakeoverIdleMs,
  type SurfaceCaptureProfile,
  type SurfaceFrameMeta,
  type SurfaceHumanInput,
  type SurfaceLease,
  type SurfaceNodeMessage,
  type SurfaceOverlay,
  type SurfaceRegistration,
  type SurfaceRouteTier,
  type SurfaceSnapshotReply,
  type SurfaceSize,
} from "agent-team-wire/protocol/surface";

const sourceSize = surfaceRegistration.pick({ width: true, height: true });

export type SurfaceActionOverlay = Omit<SurfaceOverlay, "surfaceId" | "seq" | "timestamp">;

export interface SurfaceOperation {
  readonly signal: AbortSignal;
  check(): void;
}

export interface SurfaceActionContext extends SurfaceOperation {
  overlay(step: SurfaceActionOverlay): void;
}

export interface CapturedSurfaceFrame {
  mime: SurfaceFrameMeta["mime"];
  width: number;
  height: number;
  data: Uint8Array;
  sourceSize?: SurfaceSize;
}

export interface SurfaceDriver<Action = unknown, Snapshot = unknown, Result = unknown> {
  snapshot(operation: SurfaceOperation, screenshot?: boolean): Promise<Snapshot>;
  execute(action: Action, operation: SurfaceActionContext): Promise<Result>;
  humanInput(input: SurfaceHumanInput, operation: SurfaceOperation): Promise<void>;
  captureFrame(profile: SurfaceCaptureProfile, signal: AbortSignal): Promise<CapturedSurfaceFrame>;
  startScreencast(
    profile: SurfaceCaptureProfile,
    frame: (frame: CapturedSurfaceFrame) => void,
    signal: AbortSignal,
  ): Promise<void>;
  onDisconnect?(listener: () => void): () => void;
}

export interface SurfaceOutput {
  frame(meta: SurfaceFrameMeta, data: Uint8Array, geometryEpoch?: number): void;
  overlay(overlay: SurfaceOverlay): void;
  geometry?(size: SurfaceSize, geometryEpoch: number): void;
  disconnected?(): void;
}

type StreamTier = Exclude<SurfaceRouteTier, "server">;
type Stream = { tier: StreamTier; cancel: AbortController };
type Watch = {
  tier: SurfaceRouteTier;
  cancel: AbortController;
  needsFrame: boolean;
  frame?: CapturedSurfaceFrame;
  change?: CapturedSurfaceFrame;
};
type Control = {
  lease: SurfaceLease;
  cancel: AbortController;
  deadline: number;
  expiration?: ReturnType<typeof setTimeout>;
  busy?: boolean;
  postFrame?: AbortController;
  humanRunning?: boolean;
  order: OrderedInput;
};

function remaining(control: Control) {
  return Math.min(control.deadline - performance.now(), control.lease.expiresAt - Date.now());
}

function abortable<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const aborted = () => {
      const reason: unknown = signal.reason;
      reject(reason instanceof Error ? reason : Error("Surface operation cancelled"));
    };
    signal.addEventListener("abort", aborted, { once: true });
    void Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return run();
      })
      .then(
        (value) => {
          signal.removeEventListener("abort", aborted);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", aborted);
          reject(error instanceof Error ? error : Error("Surface operation failed"));
        },
      );
  });
}

function validFrame(frame: CapturedSurfaceFrame, tier: SurfaceRouteTier) {
  return (
    Number.isInteger(frame.width) &&
    Number.isInteger(frame.height) &&
    frame.width > 0 &&
    frame.width <= surfaceCaptureProfiles[tier].maxWidth &&
    frame.height > 0 &&
    frame.height <= 16_384 &&
    frame.data.byteLength > 0 &&
    frame.data.byteLength <= 254 * 1024 &&
    (frame.mime === "image/jpeg" || frame.mime === "image/webp")
  );
}

function humanOverlay(input: SurfaceHumanInput): SurfaceActionOverlay | undefined {
  switch (input.type) {
    case "click":
      return { action: "click", label: "Click", point: { x: input.x, y: input.y } };
    case "swipe":
      return {
        action: "swipe",
        label: "Swipe",
        point: { x: input.x1, y: input.y1 },
        endPoint: { x: input.x2, y: input.y2 },
      };
    case "scroll":
      return { action: "scroll", label: "Scroll", point: { x: input.x, y: input.y } };
    case "nav":
      return { action: "navigate", label: input.action };
    case "text":
      return { action: "type", label: "Type" };
  }
}

export class SurfaceManager<Action, Snapshot, Result> {
  readonly info: Readonly<SurfaceRegistration>;
  private connection?: AbortController;
  private control?: Control;
  private readonly seenLeases = new Map<string, number>();
  private watch?: Watch;
  private stream?: Stream;
  private humanIdle?: ReturnType<typeof setTimeout>;
  private humanUntil = 0;
  private humanQueue = Promise.resolve();
  private frameTimer?: ReturnType<typeof setTimeout>;
  private lastFrameAt = -Infinity;
  private readonly keyframes: CapturedSurfaceFrame[] = [];
  private seq = 0;
  private unusable = false;
  private readonly offDriver?: () => void;
  private size: SurfaceSize;
  private geometryEpoch = 0;

  constructor(
    info: SurfaceRegistration,
    private readonly driver: SurfaceDriver<Action, Snapshot, Result>,
    private readonly output: SurfaceOutput,
  ) {
    this.info = Object.freeze(surfaceRegistration.parse(info));
    this.size = this.info;
    this.offDriver = driver.onDisconnect?.(() => {
      this.close();
      this.output.disconnected?.();
    });
  }

  connect() {
    if (this.unusable || !this.info.available) throw Error("Surface unavailable");
    this.disconnect();
    const connection = new AbortController();
    this.connection = connection;
    return {
      handle: (message: unknown) => {
        if (this.connection !== connection) throw Error("Surface connection ended");
        const command = surfaceNodeMessage.parse(message);
        if (command.hostId !== this.info.hostId || command.surfaceId !== this.info.id)
          throw Error("Surface target mismatched");
        return this.handle(command);
      },
      disconnect: () => {
        if (this.connection === connection) this.disconnect();
      },
    };
  }

  close() {
    this.unusable = true;
    this.disconnect();
    this.offDriver?.();
  }

  async snapshotAi(leaseId: string, screenshot = false) {
    const operation = this.operation(this.requireControl("ai", leaseId));
    const snapshot = await abortable(operation.signal, () => {
      operation.check();
      return this.driver.snapshot(operation, screenshot);
    });
    operation.check();
    // Agent-only observation has no preview frame to publish the real desktop
    // geometry. Use the source pixels, never the scaled JPEG dimensions.
    if (
      this.info.kind === "desktop" &&
      snapshot &&
      typeof snapshot === "object" &&
      "sourceSize" in snapshot
    )
      this.updateGeometry({ sourceSize: sourceSize.parse(snapshot.sourceSize) });
    operation.check();
    return snapshot;
  }

  async executeAi(leaseId: string, action: Action) {
    const control = this.requireControl("ai", leaseId);
    if (control.busy) throw Error("Surface AI action already running");
    control.busy = true;
    control.postFrame?.abort();
    const operation = this.operation(control);
    let overlay: SurfaceOverlay | undefined;
    try {
      await abortable(operation.signal, () => this.humanQueue);
      await this.captureKeyframe(operation, Math.min(150, Math.floor(remaining(control) / 4)));
      operation.check();
      const result = await abortable(operation.signal, () => {
        operation.check();
        return this.driver.execute(action, {
          ...operation,
          overlay: (step) => {
            operation.check();
            if (overlay) throw Error("Surface action already reported");
            overlay = {
              ...step,
              label: step.label.replace(/\s+/g, " ").slice(0, 160),
              surfaceId: this.info.id,
              seq: ++this.seq,
              timestamp: Date.now(),
            };
            if (this.watch) this.output.overlay(overlay);
          },
        });
      });
      operation.check();
      if (!overlay) throw Error("Surface action did not report an overlay");
      const post = new AbortController();
      control.postFrame = post;
      const signal = AbortSignal.any([operation.signal, post.signal]);
      void this.captureKeyframe({ ...operation, signal }, 1000);
      return { result, overlay };
    } finally {
      control.busy = false;
    }
  }

  private disconnect() {
    const connection = this.connection;
    this.connection = undefined;
    this.setWatch();
    this.release();
    connection?.abort(Error("Surface disconnected"));
  }

  private handle(message: SurfaceNodeMessage) {
    switch (message.type) {
      case "surface_watch":
        return this.setWatch(message.tier);
      case "surface_unwatch":
        return this.setWatch();
      case "surface_lease_grant":
        if (
          message.lease.holder !== message.holder ||
          message.lease.workspaceId !== message.workspaceId ||
          message.lease.expiresAt - message.lease.grantedAt !== message.ttlMs
        )
          throw Error("Invalid surface lease grant");
        return this.grant(message.lease);
      case "surface_lease_revoke":
        this.rememberLease(message.leaseId);
        if (this.control?.lease.leaseId === message.leaseId) this.release();
        return;
      case "surface_human_input": {
        const lease = this.requireControl("human", message.leaseId);
        const epoch = this.epoch();
        try {
          return lease.order.accept(message.inputSeq, () => this.humanInput(message, epoch));
        } catch (error) {
          if (!(error instanceof InputFailure) || error.status !== "reset") throw error;
          this.release();
          return Promise.reject(error);
        }
      }
      case "surface_snapshot":
        return this.snapshot();
    }
  }

  private grant(lease: SurfaceLease) {
    const now = Date.now();
    if (!surfaceLeaseActive(lease, now)) throw Error("Surface lease expired or invalid");
    this.pruneLeases();
    if (this.control?.lease.leaseId === lease.leaseId) return;
    if (this.seenLeases.has(lease.leaseId)) throw Error("Surface lease already used");
    if (
      this.control?.lease.holder === "human" &&
      lease.holder === "ai" &&
      remaining(this.control) > 0
    )
      throw Error("Surface under human control");
    this.release();
    const control: Control = {
      lease,
      cancel: new AbortController(),
      deadline:
        performance.now() + Math.min(lease.expiresAt - now, lease.expiresAt - lease.grantedAt),
      order: new OrderedInput(),
    };
    this.rememberLease(lease.leaseId);
    this.control = control;
    const expire = () => {
      if (this.control !== control) return;
      const ms = remaining(control);
      if (ms > 0) {
        control.expiration = setTimeout(expire, Math.ceil(ms));
        control.expiration.unref();
      } else this.release();
    };
    control.expiration = setTimeout(expire, Math.max(1, Math.ceil(remaining(control))));
    control.expiration.unref();
    this.syncStream();
  }

  private pruneLeases() {
    const now = performance.now();
    for (const [id, deadline] of this.seenLeases) if (deadline <= now) this.seenLeases.delete(id);
  }

  private rememberLease(leaseId: string) {
    this.pruneLeases();
    this.seenLeases.set(leaseId, performance.now() + maxSurfaceLeaseMs);
  }

  private release() {
    const control = this.control;
    if (!control) return;
    this.control = undefined;
    clearTimeout(control.expiration);
    clearTimeout(this.humanIdle);
    this.humanUntil = 0;
    if (control.lease.holder === "ai" && this.watch) {
      this.watch.change ??= this.keyframes.at(-1);
    }
    this.keyframes.length = 0;
    control.order.close();
    control.cancel.abort(Error("Surface control lease ended"));
    this.syncStream();
  }

  private requireControl(holder: SurfaceLease["holder"], id: string) {
    const control = this.control;
    if (control && remaining(control) <= 0) this.release();
    if (
      !this.connection ||
      !control ||
      this.control !== control ||
      control.lease.holder !== holder ||
      control.lease.leaseId !== id
    )
      throw Error("Surface control lease required");
    return control;
  }

  private operation(control: Control): SurfaceOperation {
    return {
      signal: control.cancel.signal,
      check: () => {
        control.cancel.signal.throwIfAborted();
        this.requireControl(control.lease.holder, control.lease.leaseId);
      },
    };
  }

  private async humanInput(
    message: Extract<SurfaceNodeMessage, { type: "surface_human_input" }>,
    epoch?: number,
  ) {
    const control = this.requireControl("human", message.leaseId);
    const original = message.geometryEpoch ?? epoch;
    const base = this.operation(control);
    const operation = {
      signal: base.signal,
      check: () => {
        base.check();
        control.order.check(
          message.inputSeq,
          original ?? -1,
          this.epoch() ?? -1,
          !!message.staleGeometry || original !== epoch,
        );
      },
    };
    const pending = this.humanQueue.then(async () => {
      operation.check();
      const input = sanitizeSurfaceHumanInput(message.input, this.size);
      control.humanRunning = true;
      this.humanActivity();
      try {
        await this.driver.humanInput(input, operation);
        return input;
      } finally {
        control.humanRunning = false;
        if (this.control === control && remaining(control) > 0) this.humanActivity();
      }
    });
    this.humanQueue = pending.then(
      () => {},
      () => {},
    );
    const input = await abortable(operation.signal, () => pending);
    base.check();
    if (original !== this.epoch()) return;
    const overlay = humanOverlay(input);
    if (overlay && this.watch)
      this.output.overlay({
        ...overlay,
        surfaceId: this.info.id,
        seq: ++this.seq,
        timestamp: Date.now(),
      });
  }

  private humanActivity() {
    this.humanUntil = performance.now() + surfaceTakeoverIdleMs;
    clearTimeout(this.humanIdle);
    this.humanIdle = setTimeout(() => {
      this.humanUntil = 0;
      this.syncStream();
    }, surfaceTakeoverIdleMs);
    this.humanIdle.unref();
    this.syncStream();
  }

  private setWatch(tier?: SurfaceRouteTier) {
    if (!tier) {
      this.watch?.cancel.abort(Error("Surface watch changed"));
      this.watch = undefined;
    } else if (this.watch?.tier === tier) {
      this.watch.needsFrame = tier !== "server";
    } else {
      this.watch = {
        tier,
        cancel: this.watch?.cancel ?? new AbortController(),
        needsFrame: tier !== "server",
      };
    }
    this.syncStream();
  }

  private stopStream() {
    const stream = this.stream;
    this.stream = undefined;
    clearTimeout(this.frameTimer);
    this.frameTimer = undefined;
    this.keyframes.length = 0;
    stream?.cancel.abort(Error("Surface stream stopped"));
  }

  private syncStream() {
    const watch = this.watch;
    const tier = watch?.tier;
    const idleHuman = this.control?.lease.holder === "human" && this.humanIsIdle();
    const needsCapture = !idleHuman || (watch?.needsFrame && !watch.frame);
    const desired = tier === "server" || !needsCapture || !this.connection ? undefined : tier;
    if (this.stream?.tier === desired) {
      this.flush();
      return;
    }
    this.stopStream();
    if (!desired || !watch) {
      this.flush();
      return;
    }
    const stream: Stream = { tier: desired, cancel: new AbortController() };
    this.stream = stream;
    const signal = stream.cancel.signal;
    void abortable(signal, () =>
      this.driver.startScreencast(
        surfaceCaptureProfiles[desired],
        (frame) => {
          if (this.stream !== stream || !validFrame(frame, desired)) return;
          watch.change = frame;
          this.flush();
        },
        signal,
      ),
    ).catch(() => {
      if (this.stream !== stream) return;
      watch.change = undefined;
      this.stopStream();
    });
    this.flush();
  }

  private humanIsIdle() {
    return !this.control?.humanRunning && performance.now() >= this.humanUntil;
  }

  private async captureKeyframe(operation: SurfaceOperation, budgetMs: number) {
    const stream = this.stream;
    const watch = this.watch;
    if (!stream || !watch || budgetMs < 1) return;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), budgetMs);
    timer.unref();
    const signal = AbortSignal.any([operation.signal, stream.cancel.signal, timeout.signal]);
    try {
      const frame = await abortable(signal, () =>
        this.driver.captureFrame(surfaceCaptureProfiles[stream.tier], signal),
      );
      operation.check();
      if (signal.aborted || this.stream !== stream || !validFrame(frame, stream.tier)) return;
      watch.change = undefined;
      if (this.keyframes.length >= 2) this.keyframes.shift();
      this.keyframes.push(frame);
      this.flush();
    } catch {
      // Preview capture can race navigation, a route change, or lease expiry.
    } finally {
      clearTimeout(timer);
    }
  }

  private flush() {
    clearTimeout(this.frameTimer);
    this.frameTimer = undefined;
    const watch = this.watch;
    if (!watch || !this.connection || watch.tier === "server") return;
    const human = this.control?.lease.holder === "human";
    const idleHuman = human && this.humanIsIdle();
    if (idleHuman && !watch.needsFrame && !watch.change) return;
    const frame = this.keyframes[0] ?? watch.change ?? (watch.needsFrame ? watch.frame : undefined);
    if (!frame) return;
    const profile = surfaceCaptureProfiles[watch.tier];
    const fps = human && !idleHuman ? profile.takeoverFps : profile.watchFps;
    const wait = Math.ceil(1000 / fps - (performance.now() - this.lastFrameAt));
    if (wait > 0) {
      this.frameTimer = setTimeout(() => this.flush(), wait);
      this.frameTimer.unref();
      return;
    }
    const keyframe = this.keyframes.shift();
    if (!keyframe) watch.change = undefined;
    if (
      keyframe ||
      watch.needsFrame ||
      !watch.frame ||
      Buffer.compare(watch.frame.data, frame.data) !== 0
    ) {
      watch.needsFrame = false;
      watch.frame = frame;
      this.lastFrameAt = performance.now();
      this.updateGeometry(frame);
      const meta = this.metadata(frame, watch.tier);
      const geometryEpoch = this.epoch();
      if (geometryEpoch === undefined) this.output.frame(meta, frame.data);
      else this.output.frame(meta, frame.data, geometryEpoch);
      if (idleHuman && this.stream) {
        this.syncStream();
        return;
      }
    }
    if (this.keyframes.length || watch.change) this.flush();
  }

  private async snapshot(): Promise<SurfaceSnapshotReply> {
    const watch = this.watch;
    if (!watch) throw Error("Surface snapshot requires a watch");
    const signal = watch.cancel.signal;
    const frame = await abortable(signal, () =>
      this.driver.captureFrame(surfaceCaptureProfiles.server, signal),
    );
    signal.throwIfAborted();
    if (!validFrame(frame, "server")) throw Error("Invalid surface snapshot");
    this.updateGeometry(frame);
    const geometryEpoch = this.epoch();
    return {
      type: "surface_frame",
      hostId: this.info.hostId,
      meta: this.metadata(frame, "server"),
      data: Buffer.from(frame.data).toString("base64"),
      ...(geometryEpoch === undefined ? {} : { geometryEpoch }),
    };
  }

  private epoch() {
    return this.output.geometry ? this.geometryEpoch : undefined;
  }

  private updateGeometry(frame: Pick<CapturedSurfaceFrame, "sourceSize">) {
    const size = frame.sourceSize;
    if (!size || (size.width === this.size.width && size.height === this.size.height)) return;
    this.size = size;
    this.output.geometry?.(size, ++this.geometryEpoch);
    if (this.watch?.frame && this.watch.frame !== frame) {
      this.watch.frame = undefined;
      this.watch.change = undefined;
      this.keyframes.length = 0;
    }
  }

  private metadata(frame: CapturedSurfaceFrame, tier: SurfaceRouteTier): SurfaceFrameMeta {
    const { width, height, mime, data } = frame;
    return {
      surfaceId: this.info.id,
      seq: ++this.seq,
      timestamp: Date.now(),
      mime,
      width,
      height,
      tier,
      bytes: data.byteLength,
    };
  }
}
