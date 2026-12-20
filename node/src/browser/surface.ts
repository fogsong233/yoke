import type { LiveBrowserConfig } from "agent-team-wire/config";
import {
  surfaceNodeMessage,
  surfacePeerInputMessage,
  type SurfaceNodeMessage,
  type SurfacePeerBinding,
  type SurfaceRegistration,
} from "agent-team-wire/protocol/surface";
import type { PoolLinkCommand } from "agent-team-wire/transport/pool-signal";
import { decodePeerPacket, encodePeerPacket } from "agent-team-wire/transport/peer-packet";
import { untilAborted } from "agent-team-wire/transport/pool";
import type { DeviceLink } from "agent-team-wire/transport/device-pool";
import { devicePeerPool } from "../transfer";
import { SurfaceManager, type SurfaceDriver } from "../surface";
import { BrowserDriver, type BrowserAction, type BrowserSnapshot } from "./driver";

type SurfaceStream = ReturnType<DeviceLink["stream"]>;

class SurfaceMedia {
  private frame?: Uint8Array;
  private overlay?: Uint8Array;
  private sending = false;
  private closed = false;
  private readonly deadline: ReturnType<typeof setTimeout>;
  private readonly ready: SurfaceStream["ready"];

  constructor(private readonly stream: SurfaceStream) {
    this.deadline = setTimeout(() => this.close(), 6000);
    this.deadline.unref();
    this.ready = stream.ready.then((channel) => {
      clearTimeout(this.deadline);
      return channel;
    });
    void this.ready.catch(() => this.close());
  }

  push(packet: Uint8Array, frame: boolean) {
    if (this.closed) return;
    if (frame) this.frame = packet;
    else this.overlay = packet;
    if (!this.sending) void this.flush();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.deadline);
    this.frame = this.overlay = undefined;
    this.stream.close();
  }

  private async flush() {
    this.sending = true;
    try {
      const channel = await this.ready;
      while (!this.closed) {
        const packet = this.overlay ?? this.frame;
        if (!packet) break;
        if (this.overlay) this.overlay = undefined;
        else this.frame = undefined;
        const receipt = await channel.exchange(0, packet);
        if (receipt.data.length || receipt.tag) {
          this.close();
          return;
        }
      }
    } catch {
      this.close();
    } finally {
      this.sending = false;
    }
  }
}

export class DesktopSurface {
  private readonly manager;
  private readonly control;
  private readonly pool;
  private readonly media = new Map<string, SurfaceMedia>();
  private browser?: Promise<BrowserDriver>;
  private closing: Promise<void> = Promise.resolve();
  private configuredPeers = false;
  private registration: SurfaceRegistration;

  constructor(
    baseDir: string,
    hostId: string,
    config: LiveBrowserConfig,
    signal: AbortSignal,
    private readonly publish: (event: { type: string } & Record<string, unknown>) => void,
    failed: () => void,
    restrictDirectory: (path: string) => void,
  ) {
    this.registration = {
      id: "browser:default",
      hostId,
      kind: "browser",
      title: "Browser",
      width: 1280,
      height: 720,
      available: true,
    };
    this.pool = devicePeerPool(signal);
    const options =
      config.mode === "attach"
        ? {
            baseDir,
            mode: config.mode,
            wsEndpoint: config.ws_endpoint,
            token: config.token,
            userDataDir: config.user_data_dir,
          }
        : { baseDir, mode: config.mode, executablePath: config.executable_path };
    const get = (signal: AbortSignal) => {
      signal.throwIfAborted();
      if (!this.browser) {
        const opening = this.closing.then(() => {
          if (this.browser !== opening) throw Error("Browser surface disconnected");
          return BrowserDriver.open({ ...options, restrictDirectory });
        });
        this.browser = opening;
        void opening.then(
          (driver) => {
            driver.onDisconnect(() => {
              if (this.browser === opening) failed();
            });
          },
          () => {
            if (this.browser === opening) {
              this.browser = undefined;
              for (const stream of this.media.values()) stream.close();
            }
          },
        );
      }
      return untilAborted(this.browser, signal);
    };
    const driver: SurfaceDriver<
      BrowserAction,
      BrowserSnapshot,
      Awaited<ReturnType<BrowserDriver["execute"]>>
    > = {
      snapshot: async (op) => (await get(op.signal)).snapshot(op),
      execute: async (action, op) => (await get(op.signal)).execute(action, op),
      humanInput: async (input, op) => (await get(op.signal)).humanInput(input, op),
      captureFrame: async (profile, signal) => (await get(signal)).captureFrame(profile, signal),
      startScreencast: async (profile, deliver, signal) =>
        (await get(signal)).startScreencast(profile, deliver, signal),
    };
    this.manager = new SurfaceManager(this.registration, driver, {
      geometry: (size, geometryEpoch) => {
        this.registration = { ...this.registration, ...size };
        this.announce(geometryEpoch);
      },
      frame: (meta, bytes, geometryEpoch) => {
        const packet = { type: "surface_frame", hostId, meta, geometryEpoch };
        this.push(packet, bytes);
        if (!this.configuredPeers)
          this.publish({ ...packet, data: Buffer.from(bytes).toString("base64") });
      },
      overlay: (overlay) => {
        const packet = { type: "surface_overlay", hostId, overlay };
        this.push(packet);
        this.publish(packet);
      },
    });
    this.control = this.manager.connect();
  }

  announce(geometryEpoch = 0) {
    this.publish({ type: "surface_register", surface: this.registration, geometryEpoch });
  }

  signal(owner: string, command: PoolLinkCommand) {
    return this.pool.negotiate(owner, command);
  }

  handle(raw: unknown) {
    const message: SurfaceNodeMessage = surfaceNodeMessage.parse(raw);
    if (message.hostId !== this.registration.hostId || message.surfaceId !== this.registration.id)
      throw Error("Wrong browser surface");
    if (message.type === "surface_watch") this.reconcile(message.peers ?? []);
    const reply = this.control.handle(message);
    if (message.type === "surface_unwatch") {
      this.reconcile([]);
      this.closeBrowser();
    }
    return reply;
  }

  private push(header: object, bytes?: Uint8Array) {
    if (!this.media.size) return;
    const packet = encodePeerPacket(header, bytes);
    if (packet) for (const stream of this.media.values()) stream.push(packet, !!bytes);
  }

  handlePeerInput(channel: string, sender: SurfaceMedia, packet: Uint8Array) {
    if (this.media.get(channel) !== sender) return;
    const decoded = decodePeerPacket(packet);
    if (!decoded || decoded.payload) return;
    const parsed = surfacePeerInputMessage.safeParse(decoded.header);
    if (
      !parsed.success ||
      parsed.data.hostId !== this.registration.hostId ||
      parsed.data.surfaceId !== this.registration.id
    )
      return;
    try {
      void Promise.resolve(this.control.handle(parsed.data)).catch(() => {});
    } catch {
      // Stale, expired, or unauthorized DataChannel inputs are rejected silently.
    }
  }

  private reconcile(peers: SurfacePeerBinding[]) {
    this.configuredPeers = peers.length > 0;
    const labels = new Set(peers.map((peer) => peer.channel));
    for (const [channel, stream] of this.media) if (!labels.has(channel)) stream.close();
    for (const { owner, link, channel } of peers) {
      if (this.media.has(channel)) continue;
      try {
        const holder: { entry?: SurfaceMedia } = {};
        const stream = this.pool.link(link, owner).stream(
          channel,
          () => this.media.delete(channel),
          (data) => {
            if (holder.entry) this.handlePeerInput(channel, holder.entry, data);
          },
        );
        holder.entry = new SurfaceMedia(stream);
        this.media.set(channel, holder.entry);
      } catch {
        // A peer may have closed before the device receives its watch update.
      }
    }
  }

  private closeBrowser() {
    if (!this.browser) return;
    this.closing = this.browser.then((driver) => driver.close()).catch(() => {});
    this.browser = undefined;
  }

  close() {
    this.manager.close();
    this.reconcile([]);
    this.closeBrowser();
  }
}
