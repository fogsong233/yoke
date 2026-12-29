import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  sanitizeSurfaceHumanInput,
  surfaceTakeoverIdleMs,
  type SurfaceCaptureProfile,
  type SurfaceHumanInput,
  type SurfaceSize,
} from "agent-team-wire/protocol/surface";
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

export interface PixelFrame extends SurfaceSize {
  data: Uint8Array;
}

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
    case "scroll":
      return {
        action: input.type === "move" ? "wait" : input.type,
        label: input.type === "move" ? "Move pointer" : input.type === "click" ? "Click" : "Scroll",
        point: { x: input.x, y: input.y },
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
  private ioTail = Promise.resolve();
  private highRateUntil = 0;

  private constructor(
    private readonly helper: NativeDesktop,
    readonly size: SurfaceSize,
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
      driver = new DesktopDriver(helper, Object.freeze(sizeSchema.parse(header)));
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

  // Only serialize actual native calls. A drag can span several frames, and a
  // queued request may have lost its lease by the time the helper is free.
  private send(request: NativeRequest, operation?: SurfaceOperation) {
    const run = this.ioTail.then(async () => {
      if (this.closed) throw Error("Desktop disconnected");
      operation?.signal.throwIfAborted();
      operation?.check();
      return this.helper.exchange(request);
    });
    this.ioTail = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  private async capture(
    profile: Pick<SurfaceCaptureProfile, "maxWidth" | "quality">,
    operation: SurfaceOperation,
    semantics: boolean,
  ): Promise<DesktopSnapshot> {
    const { header, data } = await this.send(
      {
        op: "capture",
        maxWidth: profile.maxWidth,
        quality: profile.quality,
        semantics,
      },
      operation,
    );
    operation.signal.throwIfAborted();
    operation.check();
    const frame = frameSchema.parse(header);
    if (
      frame.width > Math.min(profile.maxWidth, this.size.width) ||
      frame.height > this.size.height ||
      data.length < 4 ||
      data.length > maxFrameBytes ||
      data.readUInt16BE(0) !== 0xffd8 ||
      data.readUInt16BE(data.length - 2) !== 0xffd9
    )
      throw Error("Invalid desktop frame");
    return { ...frame, mime: "image/jpeg", data, sourceSize: this.size };
  }

  snapshot(operation: SurfaceOperation) {
    return this.capture(aiProfile, operation, true);
  }

  captureFrame(profile: SurfaceCaptureProfile, signal: AbortSignal) {
    return this.capture(profile, { signal, check: () => signal.throwIfAborted() }, false);
  }

  async captureVideo(
    relay: boolean,
    signal: AbortSignal,
    convert: (rgba: PixelFrame, i420: PixelFrame) => void,
  ): Promise<PixelFrame> {
    const { width: w, height: h } = this.size;
    const scale = Math.min(
      1,
      (relay ? 848 : 1280) / Math.max(w, h),
      (relay ? 480 : 800) / Math.min(w, h),
    );
    const width = Math.max(2, Math.floor(w * scale) & ~1);
    const height = Math.max(2, Math.floor(h * scale) & ~1);
    const { header, data } = await this.send(
      { op: "rgba", width, height },
      { signal, check: () => signal.throwIfAborted() },
    );
    signal.throwIfAborted();
    const frame = sizeSchema.parse(header);
    if (frame.width !== width || frame.height !== height || data.length !== width * height * 4)
      throw Error("Invalid desktop video frame");
    const i420 = { width, height, data: new Uint8Array((width * height * 3) / 2) };
    convert({ width, height, data }, i420);
    return i420;
  }

  videoFps(relay: boolean) {
    if (performance.now() < this.highRateUntil) return relay ? 10 : 20;
    return relay ? 4 : 8;
  }

  async startScreencast(
    profile: SurfaceCaptureProfile,
    deliver: (frame: CapturedSurfaceFrame) => void,
    signal: AbortSignal,
    needsJpeg = () => true,
  ) {
    let first = true;
    try {
      while (!signal.aborted && !this.closed) {
        // Always publish initial geometry. Once all peers have active video
        // tracks, only explicit snapshot requests need the JPEG encoder.
        if (!first && !needsJpeg()) {
          await delay(100, undefined, { signal });
          continue;
        }
        first = false;
        const started = performance.now();
        const frame = await this.captureFrame(profile, signal);
        if (signal.aborted || this.closed) return;
        deliver(frame);
        const fps = started < this.highRateUntil ? profile.takeoverFps : profile.watchFps;
        if (!fps) return;
        await delay(Math.max(1, started + 1000 / fps - performance.now()), undefined, { signal });
      }
    } catch (error) {
      if (!signal.aborted && !this.closed) throw error;
    }
  }

  execute(action: DesktopAction, operation: SurfaceActionContext) {
    return this.apply(action, operation, (step) => operation.overlay(step));
  }

  humanInput(input: SurfaceHumanInput, operation: SurfaceOperation) {
    return this.apply(input, operation);
  }

  private apply(
    value: DesktopAction,
    op: SurfaceOperation,
    overlay?: (step: SurfaceActionOverlay) => void,
  ) {
    const run = this.inputTail.then(async () => {
      op.signal.throwIfAborted();
      op.check();
      if (this.closed) throw Error("Desktop disconnected");
      const input = sanitizeSurfaceHumanInput(value, this.size);
      const step = describe(input);
      overlay?.(step);
      this.highRateUntil = performance.now() + surfaceTakeoverIdleMs;
      await this.dispatch(input, op);
      op.signal.throwIfAborted();
      op.check();
    });
    this.inputTail = run.catch(() => {});
    return run;
  }

  private async dispatch(input: DesktopAction, op: SurfaceOperation) {
    switch (input.type) {
      case "click":
        await this.send(
          {
            op: "click",
            x: Math.floor(input.x),
            y: Math.floor(input.y),
            button: input.button ?? "left",
          },
          op,
        );
        break;
      case "move":
        await this.send({ op: "move", x: Math.floor(input.x), y: Math.floor(input.y) }, op);
        break;
      case "scroll":
        await this.send(
          {
            op: "scroll",
            x: Math.floor(input.x),
            y: Math.floor(input.y),
            dx: input.deltaX,
            dy: input.deltaY,
          },
          op,
        );
        break;
      case "key":
        await this.send({ op: "key", key: input.key, modifiers: input.modifiers ?? [] }, op);
        break;
      case "nav": {
        const [modifier, key] = navigation[input.action];
        await this.send({ op: "key", key, modifiers: [modifier] }, op);
        break;
      }
      case "text": {
        // Bound the amount an already submitted native call can type after
        // revocation. Keep UTF-16 surrogate pairs together.
        const chars = Array.from(input.text.replace(/\r\n?/g, "\n"));
        for (let i = 0; i < chars.length; i += 16)
          await this.send({ op: "text", text: chars.slice(i, i + 16).join("") }, op);
        break;
      }
      case "swipe": {
        const duration = input.durationMs ?? 300;
        await this.send({ op: "down", x: Math.floor(input.x1), y: Math.floor(input.y1) }, op);
        try {
          const start = performance.now();
          let t = 0;
          while (t < 1) {
            await delay(Math.min(16, duration * (1 - t)), undefined, { signal: op.signal });
            t = Math.min(1, (performance.now() - start) / duration);
            await this.send(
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
          await this.send({ op: "up" });
        }
        break;
      }
    }
  }
}
