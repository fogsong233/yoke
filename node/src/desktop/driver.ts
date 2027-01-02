import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { kernel } from "yoke-wire/kernel/runtime";
import {
  sanitizeSurfaceHumanInput,
  type SurfaceCaptureProfile,
  type SurfaceHumanInput,
  type SurfaceRegion,
  type SurfaceSize,
  type SurfaceViewport,
} from "yoke-wire/protocol/surface";
import type {
  CapturedSurfaceFrame,
  SurfaceActionContext,
  SurfaceActionOverlay,
  SurfaceDriver,
  SurfaceOperation,
} from "../surface/manager";
import type { DesktopAction } from "./action";
import {
  desktopAvailable,
  frameSchema,
  maxFrameBytes,
  sizeSchema,
  startDesktopHelper,
  type NativeDesktop,
  type NativeRequest,
} from "./native";

export { desktopAction, type DesktopAction } from "./action";

export type DesktopSnapshot = CapturedSurfaceFrame &
  z.infer<typeof frameSchema> & {
    sourceSize: SurfaceSize;
  };

export interface DesktopOptions {
  signal?: AbortSignal;
  onEmergencyStop?: () => void;
}

function describe(input: DesktopAction): SurfaceActionOverlay {
  switch (input.type) {
    case "navigate":
      throw Error("URL navigation is only available on browser surfaces");
    case "move":
    case "click":
    case "down":
    case "scroll":
      return {
        action: input.type === "move" ? "wait" : input.type === "down" ? "click" : input.type,
        label:
          input.type === "move"
            ? "Move pointer"
            : input.type === "click"
              ? "Click"
              : input.type === "down"
                ? "Press pointer"
                : "Scroll",
        point: { x: input.x, y: input.y },
      };
    case "up":
      return {
        action: "click",
        label: "Release pointer",
        ...(input.x !== undefined &&
          input.y !== undefined && { point: { x: input.x, y: input.y } }),
      };
    case "swipe":
      return {
        action: "swipe",
        label: "Drag",
        point: { x: input.x1, y: input.y1 },
        endPoint: { x: input.x2, y: input.y2 },
      };
    case "key":
    case "text":
      return { action: "type", label: input.type === "key" ? "Press key" : "Type text" };
    case "nav":
      return { action: "navigate", label: input.action };
  }
}

const navigation = {
  back: ["Alt", "ArrowLeft"],
  forward: ["Alt", "ArrowRight"],
  reload: ["Control", "r"],
  home: ["Meta", "d"],
  recents: ["Meta", "Tab"],
};

const aiProfile = { maxWidth: 1440, quality: 72 };

export class DesktopDriver implements SurfaceDriver<DesktopAction, DesktopSnapshot, void> {
  private readonly listeners = new Set<() => void>();
  private closed = false;
  private cleanup?: () => void;
  private inputTail = Promise.resolve();
  private captureTail = Promise.resolve();
  private heldPointer = false;

  private constructor(
    private readonly helper: NativeDesktop,
    readonly size: SurfaceSize,
    private readonly supportsPointerModifiers: boolean,
  ) {}

  static probe() {
    return desktopAvailable();
  }

  static async open(
    options: DesktopOptions = {},
    start = startDesktopHelper,
  ): Promise<DesktopDriver> {
    const signal = options.signal;
    signal?.throwIfAborted();
    let driver: DesktopDriver | undefined;
    let ended = false;
    const helper = start((emergency) => {
      ended = true;
      if (emergency) options.onEmergencyStop?.();
      driver?.disconnect();
    });
    const abort = () => void helper.close();
    signal?.addEventListener("abort", abort, { once: true });
    const cleanup = () => signal?.removeEventListener("abort", abort);
    try {
      const { header } = await helper.exchange({ op: "size" });
      signal?.throwIfAborted();
      if (ended) throw Error("Desktop disconnected");
      const parsed = sizeSchema.parse(header);
      driver = new DesktopDriver(
        helper,
        Object.freeze({ width: parsed.width, height: parsed.height }),
        parsed.pointerModifiers === true,
      );
      driver.cleanup = cleanup;
      return driver;
    } catch (error) {
      cleanup();
      await helper.close();
      throw error;
    }
  }

  onDisconnect(listener: () => void) {
    if (this.closed) listener();
    else this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private disconnect() {
    if (this.closed) return;
    this.closed = true;
    this.cleanup?.();
    for (const listener of this.listeners) listener();
    this.listeners.clear();
  }

  close() {
    this.disconnect();
    return this.helper.close();
  }

  // Only serialize overlapping captures. Pointer and keyboard input must never
  // wait behind a 4K snapshot or accessibility inspection.
  private sendCapture(request: NativeRequest, operation?: SurfaceOperation) {
    const run = this.captureTail.then(async () => {
      if (this.closed) throw Error("Desktop disconnected");
      operation?.signal.throwIfAborted();
      operation?.check();
      return this.helper.exchange(request);
    });
    this.captureTail = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  private async sendInput(request: NativeRequest, operation?: SurfaceOperation) {
    if (this.closed) throw Error("Desktop disconnected");
    operation?.signal.throwIfAborted();
    operation?.check();
    return this.helper.exchange(request);
  }

  private async capture(
    profile: Pick<SurfaceCaptureProfile, "maxWidth" | "quality">,
    operation: SurfaceOperation,
    semantics: boolean,
    region?: SurfaceRegion,
  ): Promise<DesktopSnapshot> {
    const { header, data } = await this.sendCapture(
      {
        op: "capture",
        maxWidth: profile.maxWidth,
        quality: profile.quality,
        semantics,
        ...(region && { region }),
      },
      operation,
    );
    operation.signal.throwIfAborted();
    operation.check();
    const frame = frameSchema.parse(header);
    if (
      frame.width > Math.min(profile.maxWidth, region?.width ?? this.size.width) ||
      frame.height > (region?.height ?? this.size.height) ||
      data.length < 4 ||
      data.length > maxFrameBytes ||
      data.readUInt16BE(0) !== 0xffd8 ||
      data.readUInt16BE(data.length - 2) !== 0xffd9
    )
      throw Error("Invalid desktop frame");
    return { ...frame, mime: "image/jpeg", data, sourceSize: this.size, ...(region && { region }) };
  }

  snapshot(operation: SurfaceOperation) {
    return this.capture(aiProfile, operation, true);
  }

  captureFrame(profile: SurfaceCaptureProfile, signal: AbortSignal, viewport?: SurfaceViewport) {
    const operation = { signal, check: () => signal.throwIfAborted() };
    if (!viewport) return this.capture(profile, operation, false);
    const { width, height } = this.size;
    const edge = kernel().viewportEdge;
    const visible = viewport.region;
    const x = visible ? edge(visible.left, width, 0) : 0;
    const y = visible ? edge(visible.top, height, 0) : 0;
    const region = {
      x,
      y,
      width: visible ? edge(visible.right, width, 1) - x : width,
      height: visible ? edge(visible.bottom, height, 1) - y : height,
    };
    const fit = Math.min(viewport.width, (viewport.height * region.width) / region.height);
    const density = { auto: 1, sharp: 1.5, smooth: 0.65, original: Infinity }[viewport.quality];
    const quality = { auto: 82, sharp: 91, smooth: 65, original: 96 }[viewport.quality];
    const maxWidth = Math.ceil(Math.max(1, Math.min(region.width, fit * density)));
    return this.capture({ maxWidth, quality }, operation, false, region);
  }

  async startScreencast(
    profile: SurfaceCaptureProfile,
    deliver: (frame: CapturedSurfaceFrame) => void,
    signal: AbortSignal,
  ) {
    // One still supplies source geometry and a poster while ICE connects.
    const initial = await this.captureFrame(profile, signal);
    if (!this.closed && !signal.aborted) deliver(initial);
  }

  async negotiate(viewer: number, offer: import("./native").VideoOffer, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.closed) throw Error("Desktop disconnected");
    let revoked = false;
    const leave = () => {
      if (revoked) return;
      revoked = true;
      signal.removeEventListener("abort", leave);
      // Never wait for ioTail. A lost revocation must retire the helper.
      void this.helper.exchange({ op: "unwatch", viewer }).catch(() => {
        if (!this.closed) return this.close();
      });
    };
    signal.addEventListener("abort", leave, { once: true });
    try {
      const { header } = await this.helper.exchange({ op: "video", viewer, offer }, signal);
      signal.throwIfAborted();
      return z.object({ sdp: z.string().min(1).max(65536) }).parse(header).sdp;
    } catch (error) {
      leave();
      throw error;
    }
  }

  execute(action: DesktopAction, operation: SurfaceActionContext) {
    return this.apply(action, operation, (step) => operation.overlay(step), true);
  }

  humanInput(input: SurfaceHumanInput, operation: SurfaceOperation) {
    return this.apply(input, operation, undefined, false);
  }

  releaseInput() {
    if (!this.heldPointer || this.closed) return;
    this.heldPointer = false;
    const run = this.inputTail.then(async () => {
      if (!this.closed) await this.helper.exchange({ op: "up" });
    });
    this.inputTail = run.catch(() => {});
    return run;
  }

  private apply(
    value: DesktopAction,
    op: SurfaceOperation,
    overlay?: (step: SurfaceActionOverlay) => void,
    waitForCapture = false,
  ) {
    const run = this.inputTail.then(async () => {
      op.signal.throwIfAborted();
      op.check();
      if (this.closed) throw Error("Desktop disconnected");
      const input = sanitizeSurfaceHumanInput(value, this.size);
      const step = describe(input);
      overlay?.(step);
      await this.dispatch(input, op, waitForCapture);
      op.signal.throwIfAborted();
      op.check();
    });
    this.inputTail = run.catch(() => {});
    return run;
  }

  private async dispatch(input: DesktopAction, op: SurfaceOperation, waitForCapture: boolean) {
    const send = (request: NativeRequest, targetOp?: SurfaceOperation) =>
      waitForCapture ? this.sendCapture(request, targetOp) : this.sendInput(request, targetOp);
    switch (input.type) {
      case "click":
        await send(
          {
            op: "click",
            x: Math.floor(input.x),
            y: Math.floor(input.y),
            button: input.button ?? "left",
            ...(this.supportsPointerModifiers &&
              input.modifiers?.length && { modifiers: input.modifiers }),
          },
          op,
        );
        break;
      case "down":
        this.heldPointer = true;
        await send(
          {
            op: "down",
            x: Math.floor(input.x),
            y: Math.floor(input.y),
            ...(input.button && input.button !== "left" && { button: input.button }),
            ...(this.supportsPointerModifiers &&
              input.modifiers?.length && { modifiers: input.modifiers }),
          },
          op,
        );
        break;
      case "up":
        try {
          if (input.x !== undefined && input.y !== undefined) {
            await send({ op: "move", x: Math.floor(input.x), y: Math.floor(input.y) }, op);
          }
          await send({ op: "up" });
        } finally {
          this.heldPointer = false;
        }
        break;
      case "move":
        await send({ op: "move", x: Math.floor(input.x), y: Math.floor(input.y) }, op);
        break;
      case "scroll":
        await send(
          {
            op: "scroll",
            x: Math.floor(input.x),
            y: Math.floor(input.y),
            dx: input.deltaX,
            dy: input.deltaY,
            ...(this.supportsPointerModifiers &&
              input.modifiers?.length && { modifiers: input.modifiers }),
          },
          op,
        );
        break;
      case "key":
        await send({ op: "key", key: input.key, modifiers: input.modifiers ?? [] }, op);
        break;
      case "nav": {
        const [modifier, key] = navigation[input.action];
        await send({ op: "key", key, modifiers: [modifier] }, op);
        break;
      }
      case "text": {
        // Bound the amount an already submitted native call can type after
        // revocation. Keep UTF-16 surrogate pairs together.
        const chars = Array.from(input.text.replace(/\r\n?/g, "\n"));
        for (let i = 0; i < chars.length; i += 16)
          await send({ op: "text", text: chars.slice(i, i + 16).join("") }, op);
        break;
      }
      case "swipe": {
        const duration = input.durationMs ?? 300;
        await send(
          {
            op: "down",
            x: Math.floor(input.x1),
            y: Math.floor(input.y1),
            ...(this.supportsPointerModifiers &&
              input.modifiers?.length && { modifiers: input.modifiers }),
          },
          op,
        );
        try {
          const start = performance.now();
          let t = 0;
          while (t < 1) {
            await delay(Math.min(16, duration * (1 - t)), undefined, { signal: op.signal });
            t = Math.min(1, (performance.now() - start) / duration);
            await send(
              {
                op: "move",
                x: Math.floor(input.x1 + (input.x2 - input.x1) * t),
                y: Math.floor(input.y1 + (input.y2 - input.y1) * t),
              },
              op,
            );
          }
        } finally {
          // Always release a pressed button, even if the lease was revoked.
          await send({ op: "up" });
        }
        break;
      }
    }
  }
}
