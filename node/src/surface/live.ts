import type { DirectSurfaceConfig, LiveBrowserConfig } from "yoke-wire/config";
import {
  surfaceCaptureProfiles,
  surfaceNodeMessage,
  surfaceAgentMessage,
  surfaceLanGrant,
  type SurfaceAgentMessage,
  surfacePeerInputMessage,
  type SurfaceNodeMessage,
  type SurfaceInputReceipt,
  type SurfacePeerBinding,
  type SurfaceRegistration,
} from "yoke-wire/protocol/surface";
import type { PoolLinkCommand } from "yoke-wire/transport/pool-signal";
import type { BrowserOwner } from "yoke-wire/transport/peer-owner";
import { decodePeerPacket, encodePeerPacket } from "yoke-wire/transport/peer-packet";
import { untilAborted } from "yoke-wire/transport/pool";
import { devicePeerPool } from "../transport/device-pool";
import { SurfaceManager, type SurfaceDriver } from "./manager";
import { InputFailure } from "./ordered-input";
import { SurfaceMedia } from "./media";
import { BrowserDriver } from "../browser/driver";
import { DesktopDriver, desktopAction } from "../desktop/driver";
import { DesktopVideo } from "../desktop/video";
import { LanDesktop } from "./lan";

export class LiveSurface {
  private readonly manager;
  private control;
  private readonly pool;
  private readonly media = new Map<string, SurfaceMedia>();
  private readonly video?: DesktopVideo;
  private readonly lan?: LanDesktop;
  private driver?: Promise<BrowserDriver | DesktopDriver>;
  private desktopLifetime?: AbortController;
  private readonly lifetime = new AbortController();
  private idleTimer?: ReturnType<typeof setTimeout>;
  private readonly idleMs: number;
  private readonly managedBrowser: boolean;
  private watching = false;
  private lease?: { leaseId: string; expiresAt: number };
  private geometryEpoch = 0;
  private closing: Promise<void> = Promise.resolve();
  private driverClosed: Promise<void> = this.closing;
  private configuredPeers = false;
  private registration: SurfaceRegistration;

  constructor(
    baseDir: string,
    hostId: string,
    config: LiveBrowserConfig,
    signal: AbortSignal,
    private readonly publish: (event: { type: string } & Record<string, unknown>) => void,
    restrictDirectory: (path: string) => void,
    resource?: {
      id: string;
      title: string;
      onEmergencyStop(): void;
      direct?: { config: DirectSurfaceConfig; origin: string };
    },
  ) {
    const desktop = resource?.id === "desktop:primary";
    this.managedBrowser = !desktop && config.mode === "isolated";
    this.idleMs = desktop ? 0 : (config.idle_seconds ?? 300) * 1000;
    this.registration = {
      id: resource?.id ?? "browser:default",
      hostId,
      kind: desktop ? "desktop" : "browser",
      title: resource?.title ?? "Browser",
      agentControl: true,
      liveDrag: true as const,
      ...(desktop && { stream: "video" as const, viewport: true as const }),
      ...(desktop && resource.direct && { lan: true as const }),
      width: 1280,
      height: 720,
      available: true,
      ...(this.managedBrowser && { standby: true as const }),
    };
    this.pool = devicePeerPool(signal);
    const options =
      config.mode === "attach"
        ? {
            baseDir,
            mode: config.mode,
            wsEndpoint: config.ws_endpoint,
            targetId: config.target_id,
            token: config.token,
            userDataDir: config.user_data_dir,
          }
        : { baseDir, mode: config.mode, executablePath: config.executable_path };
    const get = (signal: AbortSignal) => {
      this.lifetime.signal.throwIfAborted();
      signal.throwIfAborted();
      if (!this.driver) {
        const desktopLifetime = desktop ? new AbortController() : undefined;
        this.desktopLifetime = desktopLifetime;
        const opening: Promise<DesktopDriver | BrowserDriver> = this.closing.then<
          DesktopDriver | BrowserDriver
        >(() => {
          if (this.driver !== opening) throw Error("Surface disconnected");
          if (desktop && desktopLifetime)
            return DesktopDriver.open({
              signal: desktopLifetime.signal,
              onEmergencyStop: () => resource.onEmergencyStop(),
            });
          return BrowserDriver.open({ ...options, restrictDirectory });
        });
        this.driver = opening;
        this.checkIdle();
        void opening.then(
          (driver) => {
            if (this.driver === opening && driver instanceof DesktopDriver)
              this.manager.updateGeometry({ sourceSize: driver.size });
            driver.onDisconnect(() => {
              if (this.driver === opening) {
                if (desktop || (config.mode === "attach" && config.target_id)) this.disable();
                else this.resetDriver();
              }
            });
            if (this.driver === opening && this.registration.standby) {
              this.registration = { ...this.registration, standby: undefined };
              this.announce();
            }
          },
          () => {
            if (this.driver === opening) {
              // A declined portal picker must not reopen through snapshot fallback.
              if (desktop) return this.disable();
              this.driver = undefined;
              for (const stream of this.media.values()) stream.close();
            }
          },
        );
      }
      return untilAborted(this.driver, signal);
    };
    if (desktop) {
      this.video = new DesktopVideo(async (signal) => {
        const host = await get(signal);
        if (!(host instanceof DesktopDriver)) throw Error("Desktop driver unavailable");
        return host;
      });
    }
    const driver: SurfaceDriver<SurfaceAgentMessage["operation"], unknown, unknown> = {
      snapshot: async (op, screenshot) => {
        const driver = await get(op.signal);
        if (driver instanceof BrowserDriver) {
          const observation = await driver.snapshot(op);
          if (!screenshot) return observation;
          const { data, ...frame } = await driver.captureFrame(
            surfaceCaptureProfiles.server,
            op.signal,
          );
          driver.checkObservation();
          return { ...observation, ...frame, image: Buffer.from(data).toString("base64") };
        }
        const { data, ...frame } = await driver.snapshot(op);
        return { ...frame, image: Buffer.from(data).toString("base64") };
      },
      execute: async (action, op) => {
        const driver = await get(op.signal);
        op.check();
        if (driver instanceof BrowserDriver) {
          driver.checkObservation();
          switch (action.type) {
            case "read":
              return driver.execute(
                { type: "eval", query: { read: "text", selector: action.selector } },
                op,
              );
            case "activate":
              return driver.execute({ type: "click", ref: action.ref }, op);
            case "fill":
              return driver.execute({ type: "type", ref: action.ref, text: action.text }, op);
            case "input": {
              if (action.input.type === "navigate") return driver.execute(action.input, op);
              op.overlay({ action: "wait", label: "Browser input" });
              return driver.humanInput(action.input, op);
            }
          }
        } else if (action.type === "input")
          return driver.execute(desktopAction.parse(action.input), op);
        throw Error("Unsupported surface action");
      },
      humanInput: async (input, op) => {
        const driver = await get(op.signal);
        op.check();
        if (driver instanceof BrowserDriver) return driver.humanInput(input, op);
        return driver.humanInput(desktopAction.parse(input), op);
      },
      releaseInput: () => {
        if (this.driver)
          void this.driver.then(
            (driver) => driver.releaseInput?.(),
            () => {},
          );
      },
      captureFrame: async (profile, signal, viewport) => {
        const host = await get(signal);
        return host instanceof DesktopDriver
          ? host.captureFrame(profile, signal, viewport)
          : host.captureFrame(profile, signal);
      },
      startScreencast: async (profile, deliver, signal) => {
        if (this.video && this.media.size > 0 && [...this.media.values()].every((m) => m.isVideo))
          return;
        const host = await get(signal);
        return host.startScreencast(profile, deliver, signal);
      },
    };
    this.manager = new SurfaceManager(this.registration, driver, {
      geometry: (size, geometryEpoch) => {
        this.geometryEpoch = geometryEpoch;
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
    if (desktop && resource.direct) {
      this.lan = new LanDesktop(
        resource.direct.config,
        resource.direct.origin,
        { hostId, surfaceId: this.registration.id },
        (signal, viewport) => this.manager.captureStill("direct", signal, viewport),
        (message) => {
          void this.input(message);
        },
      );
    }
  }

  announce(geometryEpoch = this.geometryEpoch) {
    this.publish({ type: "surface_register", surface: this.registration, geometryEpoch });
  }

  signal(owner: BrowserOwner, command: PoolLinkCommand) {
    return this.pool.negotiate(owner, command);
  }

  handle(raw: unknown) {
    if (raw && typeof raw === "object" && "type" in raw && raw.type === "surface_agent")
      return this.agent(surfaceAgentMessage.parse(raw));
    if (raw && typeof raw === "object" && "type" in raw && raw.type === "surface_lan") {
      const request = surfaceLanGrant.parse(raw);
      if (
        !this.lan ||
        !this.watching ||
        request.hostId !== this.registration.hostId ||
        request.surfaceId !== this.registration.id
      )
        throw Error("Surface LAN unavailable");
      return this.lan.grant(request);
    }
    const message: SurfaceNodeMessage = surfaceNodeMessage.parse(raw);
    if (message.hostId !== this.registration.hostId || message.surfaceId !== this.registration.id)
      throw Error("Wrong device surface");
    if (
      this.lifetime.signal.aborted &&
      (message.type === "surface_unwatch" || message.type === "surface_lease_revoke")
    )
      return;
    if (message.type === "surface_human_input") return this.input(message);
    if (message.type === "surface_watch") {
      this.lifetime.signal.throwIfAborted();
      this.watching = true;
      this.reconcile(message.peers ?? []);
      this.lan?.update(message.lan ?? []);
      if (message.lan?.length) this.configuredPeers = true;
    }
    const reply = this.control.handle(message);
    if (message.type === "surface_lease_grant") this.lease = message.lease;
    if (message.type === "surface_lease_revoke" && message.leaseId === this.lease?.leaseId)
      this.lease = undefined;
    if (message.type === "surface_unwatch") {
      this.watching = false;
      this.reconcile([]);
      this.lan?.update([]);
    }
    this.checkIdle();
    return reply;
  }

  private async input(
    message: Extract<SurfaceNodeMessage, { type: "surface_human_input" }>,
    sender?: SurfaceMedia,
  ) {
    const { hostId, surfaceId, leaseId, inputSeq } = message;
    if (this.lease?.leaseId !== leaseId) return;
    let status: SurfaceInputReceipt["status"] = "applied";
    try {
      await this.control.handle(message);
    } catch (error) {
      if (error instanceof InputFailure) {
        if (error.status === "duplicate") return;
        status = error.status;
      } else status = "failed";
    }
    if (this.lease?.leaseId !== leaseId) return;
    if (status === "reset") {
      this.lease = undefined;
      this.checkIdle();
    }
    const receipt = {
      type: "surface_input_receipt",
      hostId,
      surfaceId,
      leaseId,
      inputSeq,
      status,
    } as const;
    if (sender) {
      const encoded = encodePeerPacket(receipt);
      if (encoded) sender.pushReceipt(encoded, status === "applied" ? leaseId : undefined);
    }
    this.publish(receipt);
  }

  private async agent(message: SurfaceAgentMessage) {
    const { leaseId, operation, hostId, surfaceId, geometryEpoch } = message;
    if (hostId !== this.registration.hostId || surfaceId !== this.registration.id)
      throw Error("Wrong agent surface");
    if (operation.type === "observe") return this.manager.snapshotAi(leaseId, operation.screenshot);
    if (geometryEpoch !== undefined && geometryEpoch !== this.geometryEpoch)
      throw Error("Surface geometry changed");
    const { result } = await this.manager.executeAi(leaseId, operation);
    return { ok: true, result };
  }

  private checkIdle() {
    clearTimeout(this.idleTimer);
    if (this.watching || !this.driver) return;
    const remaining = (this.lease?.expiresAt ?? 0) - Date.now();
    this.idleTimer = setTimeout(
      () => {
        if (this.watching) return;
        if ((this.lease?.expiresAt ?? 0) > Date.now()) return this.checkIdle();
        this.closeDriver();
        if (this.managedBrowser && !this.registration.standby) {
          this.registration = { ...this.registration, standby: true };
          this.announce();
        }
      },
      Math.max(remaining, 0) + this.idleMs,
    );
    this.idleTimer.unref();
  }

  private resetDriver() {
    // Terminate this target's leases and viewers without disconnecting other agents.
    clearTimeout(this.idleTimer);
    this.driver = undefined;
    this.watching = false;
    this.lease = undefined;
    this.reconcile([]);
    this.control = this.manager.connect();
    this.registration = { ...this.registration, available: false, standby: undefined };
    this.announce();
    if (this.lifetime.signal.aborted) return;
    this.registration = {
      ...this.registration,
      available: true,
      ...(this.managedBrowser && { standby: true as const }),
    };
    this.announce();
  }

  disable() {
    this.close();
    this.registration = { ...this.registration, available: false, standby: undefined };
    this.announce();
  }

  revoke() {
    this.disable();
    return Promise.all([this.driverClosed, this.lan?.close()]).then(() => {});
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
    void this.input(parsed.data, sender);
  }

  private reconcile(peers: SurfacePeerBinding[]) {
    this.configuredPeers = peers.length > 0;
    const labels = new Map(peers.map((peer) => [peer.channel, peer]));
    for (const [channel, stream] of this.media)
      if (!stream.matches(labels.get(channel))) stream.close();
    for (const binding of peers) {
      const { owner, link, channel } = binding;
      if (this.media.has(channel)) continue;
      try {
        const holder: { entry?: SurfaceMedia } = {};
        const peer = this.pool.link(link, owner);
        const stream = peer.stream(
          channel,
          () => {
            if (this.media.get(channel) === holder.entry) this.media.delete(channel);
            holder.entry?.close();
          },
          (data) => {
            if (holder.entry) this.handlePeerInput(channel, holder.entry, data);
          },
        );
        const video = this.video;
        holder.entry = new SurfaceMedia(
          stream,
          binding,
          video && peer.media === "video" && peer.videoSurface === this.registration.id
            ? (channel, signal) => video.start(peer, channel, signal)
            : undefined,
        );
        this.media.set(channel, holder.entry);
      } catch {
        // A peer may have closed before the device receives its watch update.
      }
    }
  }

  private closeDriver() {
    if (!this.driver) return;
    this.driverClosed = this.driver.then(
      (driver) => driver.close(),
      () => {},
    );
    this.closing = this.driverClosed.catch(() => {});
    this.driver = undefined;
    this.desktopLifetime?.abort();
    this.desktopLifetime = undefined;
  }

  close() {
    clearTimeout(this.idleTimer);
    this.manager.close();
    this.reconcile([]);
    void this.lan?.close();
    this.closeDriver();
    this.lifetime.abort();
  }
}
