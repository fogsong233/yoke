import { setTimeout as delay } from "node:timers/promises";
import type { DeviceLink, DevicePool } from "agent-team-wire/transport/device-pool";
import type { DesktopDriver, PixelFrame } from "./driver";

interface Track {
  enabled: boolean;
  stop(): void;
}

interface Source {
  createTrack(): Track;
  onFrame(frame: PixelFrame): void;
}

interface NativeVideo {
  RTCVideoSource: new (options: { isScreencast: boolean; needsDenoising: boolean }) => Source;
  rgbaToI420: (rgba: PixelFrame, i420: PixelFrame) => void;
}

type DesktopCapture = Pick<DesktopDriver, "captureVideo" | "videoFps">;
type Link = Pick<DeviceLink, "videoSurface" | "addVideoTrack"> & {
  peer: Pick<DeviceLink["peer"], "route" | "available">;
};

type Sender = {
  link: Link;
  source: Source;
  track: Track;
  // Each channel has its own lifetime, even if the peer is reused.
  viewers: Set<DesktopVideoBinding>;
  active: boolean;
};

export type DesktopVideoBinding = { readonly active: boolean; close(): void };

async function loadNative() {
  const { nonstandard } = (await import("@roamhq/wrtc")).default as unknown as {
    nonstandard: NativeVideo;
  };
  if (
    typeof nonstandard?.RTCVideoSource !== "function" ||
    typeof nonstandard.rgbaToI420 !== "function"
  )
    throw Error("Native WebRTC video is unavailable");
  return nonstandard;
}

/** An SDP offer creates a silent track. Only a confirmed surface_watch and a
 * ready channel can start capture. Revoking a channel takes effect before the
 * next native frame, including a frame already in flight. */
export class DesktopVideo {
  private readonly senders = new Map<Link, Sender>();
  private readonly unregister: () => void;
  private capture?: AbortController;
  private native?: NativeVideo;
  private closed = false;

  constructor(
    pool: Pick<DevicePool, "registerVideo">,
    private readonly surfaceId: string,
    private readonly getDriver: (signal: AbortSignal) => Promise<DesktopCapture>,
    load = loadNative,
  ) {
    this.unregister = pool.registerVideo(surfaceId, async (link) => {
      const native = (this.native ??= await load());
      if (
        this.closed ||
        !link.peer.available ||
        link.videoSurface !== surfaceId ||
        this.senders.has(link)
      )
        throw Error("Desktop video link unavailable");
      const source = new native.RTCVideoSource({ isScreencast: true, needsDenoising: false });
      const track = source.createTrack();
      track.enabled = false;
      try {
        link.addVideoTrack(track);
      } catch (error) {
        track.stop();
        throw error;
      }
      const sender: Sender = { link, source, track, viewers: new Set(), active: false };
      this.senders.set(link, sender);
      return () => this.release(sender);
    });
  }

  bind(link: Link): DesktopVideoBinding | undefined {
    const sender = this.senders.get(link);
    if (!sender || !link.peer.available || this.closed || link.videoSurface !== this.surfaceId)
      return;
    const binding: DesktopVideoBinding = {
      get active() {
        return sender.active && sender.viewers.has(binding);
      },
      close: () => {
        if (!sender.viewers.delete(binding) || sender.viewers.size) return;
        sender.active = false;
        sender.track.enabled = false;
        this.reconcile();
      },
    };
    sender.viewers.add(binding);
    sender.track.enabled = true;
    this.reconcile();
    return binding;
  }

  private release(sender: Sender) {
    if (this.senders.get(sender.link) !== sender) return;
    this.senders.delete(sender.link);
    sender.viewers.clear();
    sender.active = false;
    sender.track.enabled = false;
    sender.track.stop();
    this.reconcile();
  }

  private subscribed() {
    return [...this.senders.values()].filter((s) => s.viewers.size && s.link.peer.available);
  }

  private reconcile() {
    if (this.closed || !this.subscribed().length) {
      this.capture?.abort();
      this.capture = undefined;
      return;
    }
    if (this.capture || !this.native) return;
    const controller = (this.capture = new AbortController());
    void this.stream(controller.signal, this.native).catch(() => {
      if (controller.signal.aborted) return;
      // Keep the data channels live. Their next preview will be JPEG.
      for (const sender of this.subscribed()) this.release(sender);
    });
  }

  private async stream(signal: AbortSignal, native: NativeVideo) {
    const driver = await this.getDriver(signal);
    while (!signal.aborted) {
      const viewers = this.subscribed().map((sender) => ({
        sender,
        channels: [...sender.viewers],
      }));
      if (!viewers.length) return;
      const relay = viewers.some(({ sender }) => sender.link.peer.route === "relay");
      const start = performance.now();
      // A single native capture and conversion serve all authorized viewers.
      const frame = await driver.captureVideo(relay, signal, native.rgbaToI420);
      if (signal.aborted) return;
      for (const { sender, channels } of viewers) {
        if (!sender.link.peer.available || !channels.some((id) => sender.viewers.has(id))) continue;
        try {
          sender.source.onFrame(frame);
          sender.active = true;
        } catch {
          this.release(sender);
        }
      }
      await delay(
        Math.max(1, start + 1000 / driver.videoFps(relay) - performance.now()),
        undefined,
        { signal },
      );
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.capture?.abort();
    this.unregister();
    for (const sender of this.senders.values()) this.release(sender);
  }
}
