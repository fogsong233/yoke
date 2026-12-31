import {
  sanitizeSurfaceHumanInput,
  maxSurfacePeers,
  surfaceClientMessage,
  surfaceDeviceMessage,
  surfaceLeaseActive,
  surfaceLanReply,
  surfaceRegistration,
  surfaceSnapshotReply,
  type SurfaceClientMessage,
  type SurfaceFrameMessage,
  type SurfaceInfo,
  type SurfaceInputReceipt,
  type SurfaceLease,
  type SurfaceListRequest,
  type SurfaceLanGrant,
  type SurfaceLanBinding,
  type SurfaceLanReply,
  type SurfaceListReply,
  type SurfaceNodeNotification,
  type SurfaceOverlayMessage,
  type SurfacePeerBinding,
  type SurfacePeerRef,
  type SurfaceRegistration,
  type SurfaceRouteTier,
  type SurfaceSnapshotMessage,
  type SurfaceSnapshotReply,
  type SurfaceStateMessage,
  type SurfaceTarget,
  type DelegateSurface,
  type SurfaceAgentMessage,
} from "yoke-wire/protocol/surface";

export interface AgentBinding {
  runId: string;
  active(): boolean;
  pending?(cancel: () => void): void;
  connect(
    invoke: (operation: SurfaceAgentMessage["operation"]) => Promise<unknown>,
    stop: () => void,
    expiresAt: number,
  ): void | Promise<void>;
  close(): void;
}

export interface SurfaceClientAccess {
  delegate?(request: DelegateSurface): AgentBinding;
  delegationAllowed?(): boolean;
  canWatch(surface: Readonly<SurfaceRegistration>): boolean;
  canControl(
    surface: Readonly<SurfaceRegistration>,
    holder: SurfaceLease["holder"],
    workspaceId?: string,
  ): boolean;
  state(message: SurfaceStateMessage): void | Promise<void>;
  list?(message: SurfaceListReply): void | Promise<void>;
  receipt?(message: SurfaceInputReceipt): void | Promise<void>;
  grantFailed?(target: SurfaceTarget): void | Promise<void>;
  media?(message: SurfaceFrameMessage | SurfaceOverlayMessage): void | Promise<void>;
  bindPeer?(
    target: SurfaceTarget,
    ref: SurfacePeerRef,
    tier: Exclude<SurfaceRouteTier, "server">,
  ): { binding: SurfacePeerBinding; close(): void };
}

export interface SurfaceDeviceAccess {
  agent?(message: SurfaceAgentMessage): Promise<unknown>;
  hostId: string;
  notify(message: SurfaceNodeNotification): void | Promise<void>;
  grant?(message: Extract<SurfaceNodeNotification, { type: "surface_lease_grant" }>): Promise<void>;
  snapshot(message: SurfaceSnapshotMessage): Promise<SurfaceSnapshotReply>;
  lan?(message: SurfaceLanGrant): Promise<SurfaceLanReply>;
  close(): void;
}

type Client = { access: SurfaceClientAccess; includeStandby?: true };
type Device = { access: SurfaceDeviceAccess; surfaces: Map<string, RegisteredSurface> };
type BoundPeer = NonNullable<ReturnType<NonNullable<SurfaceClientAccess["bindPeer"]>>>;
type Watch = {
  tier: SurfaceRouteTier;
  peer?: BoundPeer;
  candidates?: Map<"direct" | "relay", { ref: SurfacePeerRef; peer: BoundPeer }>;
  lan?: SurfaceLanBinding;
};

function samePeer(a: SurfacePeerRef, b?: SurfacePeerRef) {
  return !!b && a.page === b.page && a.link === b.link && a.channel === b.channel;
}
type Control = {
  binding?: AgentBinding;
  controller?: SurfaceInfo["controller"];
  lease: SurfaceLease;
  owner: Client;
  deadline: number;
  timer: ReturnType<typeof setTimeout>;
  confirmed: boolean;
};

function active(control: Control) {
  return performance.now() < control.deadline && surfaceLeaseActive(control.lease);
}
type RegisteredSurface = {
  info: SurfaceRegistration;
  target: SurfaceTarget;
  device: Device;
  viewers: Map<Client, Watch>;
  geometryEpoch?: number;
  projection?: { pending?: Promise<SurfaceSnapshotReply> };
  tier?: SurfaceRouteTier;
  control?: Control;
  pendingHuman?: { owner: Client; cancelled: boolean };
};

export class SurfaceWatchFailure extends Error {
  constructor(
    readonly code: "denied" | "media",
    message: string,
  ) {
    super(message);
  }
}

export class SurfaceRouter {
  private readonly clients = new Set<Client>();
  private readonly devices = new Map<string, Device>();

  connectClient(access: SurfaceClientAccess) {
    const client: Client = { access };
    this.clients.add(client);
    return {
      handle: (message: unknown) => this.handle(client, surfaceClientMessage.parse(message)),
      authorizeAi: (target: SurfaceTarget, leaseId: string) =>
        this.requireControl(client, this.get(target), "ai", leaseId),
      disconnect: () => this.disconnectClient(client),
    };
  }

  connectDevice(access: SurfaceDeviceAccess) {
    const previous = this.devices.get(access.hostId);
    if (previous) this.disconnectDevice(previous);
    const device: Device = { access, surfaces: new Map() };
    this.devices.set(access.hostId, device);
    return {
      register: (info: SurfaceRegistration, geometryEpoch?: number) =>
        this.register(device, info, geometryEpoch),
      receive: (raw: unknown) => this.receive(device, raw),
      endLease: (surfaceId: string, leaseId: string) => {
        if (this.devices.get(access.hostId) !== device) throw Error("Surface disconnected");
        const entry = device.surfaces.get(surfaceId);
        if (entry?.control?.lease.leaseId === leaseId) this.release(entry, "device_revoked");
      },
      viewers: (surfaceId: string) => this.viewers(device, surfaceId),
      disconnect: () => this.disconnectDevice(device),
    };
  }

  available(hostId: string) {
    return [...(this.devices.get(hostId)?.surfaces.values() ?? [])].some(
      (entry) => entry.info.available,
    );
  }

  close() {
    for (const client of this.clients) this.disconnectClient(client);
    for (const device of this.devices.values()) this.disconnectDevice(device);
  }

  private receive(device: Device, value: unknown) {
    const message = surfaceDeviceMessage.parse(value);
    if (message.type === "surface_register") {
      this.register(device, message.surface, message.geometryEpoch);
      return;
    }
    if (message.hostId !== device.access.hostId || this.devices.get(message.hostId) !== device)
      return;
    if (message.type === "surface_input_receipt") {
      const entry = device.surfaces.get(message.surfaceId);
      const control = entry?.control;
      if (
        !entry ||
        !control?.confirmed ||
        control.lease.holder !== "human" ||
        control.lease.leaseId !== message.leaseId ||
        !active(control)
      )
        return;
      const { owner } = control;
      if (!owner.access.canControl(entry.info, "human", control.lease.workspaceId)) {
        this.release(entry, "access_revoked");
        return;
      }
      this.deliver(owner, () => owner.access.receipt?.(message));
      if (message.status === "reset" && entry.control === control)
        this.release(entry, "input_reset");
      return;
    }
    const entry = device.surfaces.get(
      message.type === "surface_frame" ? message.meta.surfaceId : message.overlay.surfaceId,
    );
    if (!entry?.info.available) return;
    if (
      message.type === "surface_frame" &&
      (message.meta.tier === "server" ||
        message.meta.tier !== entry.tier ||
        message.geometryEpoch !== entry.geometryEpoch)
    )
      return;
    this.viewers(device, entry.info.id);
    for (const [client, watch] of entry.viewers) {
      if (watch.peer || (message.type === "surface_frame" && watch.tier === "server")) continue;
      this.deliver(client, () => client.access.media?.(message));
    }
  }

  private register(device: Device, value: SurfaceRegistration, geometryEpoch?: number) {
    const info = surfaceRegistration.parse(value);
    if (info.hostId !== device.access.hostId || this.devices.get(info.hostId) !== device)
      throw Error("Surface device disconnected or mismatched");
    const current = device.surfaces.get(info.id);
    if (current) {
      if (current.info.kind !== info.kind) throw Error("Surface kind cannot change");
      if (
        current.geometryEpoch !== undefined &&
        (geometryEpoch === undefined ||
          geometryEpoch < current.geometryEpoch ||
          (geometryEpoch === current.geometryEpoch &&
            (info.width !== current.info.width || info.height !== current.info.height)))
      )
        throw Error("Invalid surface geometry epoch");
      const becameStandby = info.standby && !current.info.standby;
      if (info.projection !== "active" || !info.available) current.projection = undefined;
      else if (current.geometryEpoch !== geometryEpoch) current.projection = {};
      current.info = info;
      current.geometryEpoch = geometryEpoch;
      if (!info.available) {
        const former = current.control?.owner;
        this.release(current, "surface_unavailable", false);
        for (const client of current.viewers.keys()) this.removeWatch(current, client);
        this.syncTier(current);
        this.publish(current, former);
      } else {
        this.viewers(device, info.id);
        this.publish(current, undefined, becameStandby ? "hidden" : undefined);
      }
      return;
    }
    const entry: RegisteredSurface = {
      info,
      target: { hostId: info.hostId, surfaceId: info.id },
      device,
      viewers: new Map(),
      geometryEpoch,
    };
    device.surfaces.set(info.id, entry);
    this.publish(entry);
  }

  private get(target: SurfaceTarget) {
    const entry = this.devices.get(target.hostId)?.surfaces.get(target.surfaceId);
    if (!entry?.info.available) throw Error("Surface unavailable");
    return entry;
  }

  private view(entry: RegisteredSurface, client: Client): SurfaceInfo {
    const control = entry.control;
    const lease = control?.confirmed && active(control) ? control.lease : undefined;
    const { approval, ...info } = entry.info;
    const awaitingThisClient =
      approval?.kind === "control" &&
      control?.owner === client &&
      !control.confirmed &&
      approval.leaseId === control.lease.leaseId;
    return {
      ...info,
      ...(info.standby && !entry.viewers.has(client) && { available: false }),
      ...(approval &&
        (approval.kind === "projection" || awaitingThisClient) && {
          approval,
        }),
      controlMode: lease?.holder ?? "idle",
      ...(lease && control?.controller && { controller: control.controller }),
      ...(lease && { leaseExpiresAt: lease.expiresAt }),
      ...(entry.geometryEpoch === undefined ? {} : { geometryEpoch: entry.geometryEpoch }),
      ...(lease && control?.owner === client && { lease: { ...lease } }),
    };
  }

  private deliver(client: Client, send: () => void | Promise<void>) {
    if (!this.clients.has(client)) return;
    try {
      void send()?.catch(() => this.disconnectClient(client));
    } catch {
      this.disconnectClient(client);
    }
  }

  private sendState(entry: RegisteredSurface, client: Client) {
    this.deliver(client, () =>
      client.access.state({
        type: "surface_state",
        surface: this.view(entry, client),
        ...(entry.geometryEpoch === undefined ? {} : { geometryEpoch: entry.geometryEpoch }),
      }),
    );
  }

  private list(
    client: Client,
    { hostId, includeStandby, requestId }: Omit<SurfaceListRequest, "type">,
  ): SurfaceListReply {
    const surfaces: SurfaceInfo[] = [];
    for (const [id, device] of this.devices) {
      if (hostId && hostId !== id) continue;
      for (const entry of device.surfaces.values())
        if ((!entry.info.standby || includeStandby) && client.access.canWatch(entry.info))
          surfaces.push(this.view(entry, client));
    }
    return {
      type: "surface_list",
      surfaces,
      ...(hostId === undefined ? {} : { hostId }),
      ...(requestId === undefined ? {} : { requestId }),
    };
  }

  private publish(entry: RegisteredSurface, former?: Client, standbyChange?: "hidden" | "removed") {
    for (const client of this.clients) {
      if (
        client !== former &&
        client !== entry.control?.owner &&
        !client.access.canWatch(entry.info)
      )
        continue;
      if (!client.includeStandby && (entry.info.standby || standbyChange === "removed")) {
        if (standbyChange === undefined) continue;
        if (standbyChange === "hidden") this.sendState(entry, client);
        // Older clients cache a state's row even when available is false.
        this.deliver(client, () =>
          client.access.list?.(this.list(client, { hostId: entry.target.hostId })),
        );
        continue;
      }
      this.sendState(entry, client);
    }
  }

  private notify(entry: RegisteredSurface, message: SurfaceNodeNotification) {
    if (this.devices.get(entry.target.hostId) !== entry.device) return false;
    try {
      void entry.device.access.notify(message)?.catch(() => this.disconnectDevice(entry.device));
      return this.devices.get(entry.target.hostId) === entry.device;
    } catch {
      this.disconnectDevice(entry.device);
      return false;
    }
  }

  private delegationAllowed(client: Client, entry: RegisteredSurface) {
    return (
      client.access.delegationAllowed?.() ??
      (client.access.canWatch(entry.info) && client.access.canControl(entry.info, "human"))
    );
  }

  revalidateDelegations() {
    for (const device of this.devices.values())
      for (const entry of device.surfaces.values()) {
        const control = entry.control;
        if (control?.binding && !this.delegationAllowed(control.owner, entry))
          this.release(entry, "access_revoked");
        this.viewers(device, entry.target.surfaceId);
      }
  }

  private disconnectClient(client: Client) {
    if (!this.clients.delete(client)) return;
    for (const { surfaces } of this.devices.values()) {
      for (const entry of surfaces.values()) {
        if (
          entry.control?.owner === client &&
          (!entry.control.binding ||
            !entry.control.confirmed ||
            !this.delegationAllowed(client, entry))
        )
          this.release(entry, "controller_disconnected");
        if (entry.pendingHuman?.owner === client) entry.pendingHuman.cancelled = true;
        const removed = this.removeWatch(entry, client);
        if (removed)
          this.syncTier(entry, !!removed.peer || !!removed.candidates?.size || !!removed.lan);
      }
    }
  }

  private disconnectDevice(device: Device) {
    if (this.devices.get(device.access.hostId) !== device) return;
    this.devices.delete(device.access.hostId);
    try {
      device.access.close();
    } catch {
      // A failed transport can already be closed.
    }
    for (const entry of device.surfaces.values()) {
      const former = entry.control?.owner;
      const standby = entry.info.standby;
      this.release(entry, "device_disconnected", false);
      entry.info = { ...entry.info, available: false, standby: undefined };
      for (const client of entry.viewers.keys()) this.removeWatch(entry, client);
      this.publish(entry, former, standby ? "removed" : undefined);
    }
    device.surfaces.clear();
  }

  private syncTier(entry: RegisteredSurface, needsFrame = false) {
    const watches = [...entry.viewers.values()];
    const tiers = new Set(
      watches.flatMap((watch) => [watch.tier, ...(watch.candidates?.keys() ?? [])]),
    );
    const tier = (["relay", "direct", "server"] as const).find((tier) => tiers.has(tier));
    if (tier === entry.tier && !needsFrame) return true;
    entry.tier = tier;
    const peers = watches.flatMap(({ peer, candidates }) => [
      ...(peer ? [peer.binding] : []),
      ...Array.from(candidates?.values() ?? [], (candidate) => candidate.peer.binding),
    ]);
    const lan = watches.flatMap((watch) => (watch.lan ? [watch.lan] : []));
    return this.notify(
      entry,
      tier
        ? {
            type: "surface_watch",
            ...entry.target,
            tier,
            ...(peers.length && { peers }),
            ...(lan.length && { lan }),
          }
        : { type: "surface_unwatch", ...entry.target },
    );
  }

  private removeWatch(entry: RegisteredSurface, client: Client, keep?: BoundPeer) {
    const watch = entry.viewers.get(client);
    if (watch) {
      entry.viewers.delete(client);
      if (watch.peer !== keep) watch.peer?.close();
      for (const { peer } of watch.candidates?.values() ?? []) if (peer !== keep) peer.close();
    }
    return watch;
  }

  private hasPeerCapacity(entry: RegisteredSurface) {
    return (
      [...entry.viewers.values()].reduce(
        (used, watch) => used + Number(!!watch.peer) + (watch.candidates?.size ?? 0),
        0,
      ) < maxSurfacePeers
    );
  }

  private viewers(device: Device, surfaceId: string) {
    const entry = device.surfaces.get(surfaceId);
    if (!entry?.info.available) return [];
    let removedPeer = false;
    for (const [client, watch] of entry.viewers) {
      if (client.access.canWatch(entry.info)) continue;
      if (entry.control?.owner === client) this.release(entry, "access_revoked");
      this.removeWatch(entry, client);
      removedPeer ||= !!watch.peer || !!watch.candidates?.size || !!watch.lan;
    }
    if (!this.syncTier(entry, removedPeer)) return [];
    return [...entry.viewers].map(([client, { tier }]) => ({ client: client.access, tier }));
  }

  private release(entry: RegisteredSurface, reason: string, publish = true) {
    const control = entry.control;
    if (!control) return true;
    entry.control = undefined;
    clearTimeout(control.timer);
    const notified = this.notify(entry, {
      type: "surface_lease_revoke",
      ...entry.target,
      leaseId: control.lease.leaseId,
      reason,
    });
    try {
      control.binding?.close();
    } catch {
      /* The target is already revoked. */
    }
    if (publish) this.publish(entry, control.owner);
    return notified;
  }

  private liveControl(entry: RegisteredSurface, publish = true) {
    const control = entry.control;
    if (!control || active(control)) return control;
    this.release(entry, "expired", publish);
  }

  private requireControl(
    client: Client,
    entry: RegisteredSurface,
    holder: SurfaceLease["holder"],
    leaseId: string,
  ) {
    const control = this.liveControl(entry);
    if (
      !this.clients.has(client) ||
      control?.owner !== client ||
      !control.confirmed ||
      control.lease.holder !== holder ||
      control.lease.leaseId !== leaseId
    )
      throw Error("Surface control lease required");
    if (!client.access.canControl(entry.info, holder, control.lease.workspaceId)) {
      this.release(entry, "access_revoked");
      throw Error("Surface control access denied");
    }
    return { ...control.lease };
  }

  private grant(
    client: Client,
    entry: RegisteredSurface,
    request: Extract<SurfaceClientMessage, { type: "surface_lease_grant" }>,
    delegation?: { binding: AgentBinding; request: DelegateSurface },
  ) {
    const { holder, workspaceId, ttlMs } = request;
    if (entry.info.kind === "android" && holder === "ai" && !workspaceId)
      throw Error("Android AI control requires a workspace");
    const permitted = () =>
      delegation
        ? client.access.canWatch(entry.info) &&
          client.access.canControl(entry.info, "human") &&
          delegation.binding.active()
        : client.access.canControl(entry.info, holder, workspaceId);
    if (!permitted()) throw Error("Surface control access denied");
    if (entry.pendingHuman?.cancelled) throw Error("Surface control lease revoked");
    const former = entry.control?.owner;
    const current = this.liveControl(entry, false);
    if (current) {
      if (
        !delegation &&
        !current.binding &&
        current.owner === client &&
        current.lease.holder === holder &&
        current.lease.workspaceId === workspaceId
      )
        return { ...current.lease };
      if (current.lease.holder === "human" || holder === "ai")
        throw Error("Surface already controlled");
      if (!this.release(entry, "human_takeover", false)) throw Error("Surface device disconnected");
    }
    if (!this.clients.has(client)) throw Error("Surface client disconnected");
    if (this.devices.get(entry.target.hostId) !== entry.device || !entry.info.available)
      throw Error("Surface device disconnected");
    if (entry.pendingHuman?.cancelled) {
      this.publish(entry, former);
      throw Error("Surface control lease revoked");
    }
    if (entry.control) throw Error("Surface already controlled");
    const grantedAt = Date.now();
    const lease: SurfaceLease = {
      leaseId: crypto.randomUUID(),
      ...(delegation && { runId: delegation.binding.runId }),
      holder,
      workspaceId,
      grantedAt,
      expiresAt: grantedAt + ttlMs,
    };
    const expire = () => {
      if (entry.control?.lease !== lease) return;
      if (active(entry.control)) {
        const remaining = Math.min(
          entry.control.deadline - performance.now(),
          lease.expiresAt - Date.now(),
        );
        entry.control.timer = setTimeout(expire, Math.max(1, Math.ceil(remaining)));
      } else {
        this.release(entry, "expired");
      }
    };
    const sendGrant = entry.device.access.grant?.bind(entry.device.access);
    const control: Control = (entry.control = {
      ...(delegation && {
        binding: delegation.binding,
        controller: {
          workspaceId: delegation.request.workspaceId,
          agentId: delegation.request.agentId,
          runId: delegation.binding.runId,
        },
      }),
      lease,
      owner: client,
      deadline: performance.now() + ttlMs,
      timer: setTimeout(expire, ttlMs),
      confirmed: !sendGrant && !delegation,
    });
    const message = { ...request, lease: { ...lease } };
    const install = () => {
      if (!delegation) return;
      const check = () => {
        if (entry.control === control && !this.delegationAllowed(client, entry))
          this.release(entry, "access_revoked");
        if (
          entry.control !== control ||
          !control.confirmed ||
          !active(control) ||
          !delegation.binding.active() ||
          this.devices.get(entry.target.hostId) !== entry.device
        )
          throw Error("Surface delegation ended");
      };
      let geometry: number | undefined;
      return delegation.binding.connect(
        async (operation) => {
          check();
          if (operation.type !== "observe" && geometry !== entry.geometryEpoch)
            throw Error("Surface geometry changed. Observe again.");
          const reply = await entry.device.access.agent!({
            type: "surface_agent",
            ...entry.target,
            leaseId: lease.leaseId,
            geometryEpoch: entry.geometryEpoch,
            operation,
          });
          check();
          geometry = entry.geometryEpoch;
          if (JSON.stringify(reply ?? null).length > 2_000_000)
            throw Error("Surface result too large");
          return reply;
        },
        () => {
          if (entry.control === control) this.release(entry, "agent_ended");
        },
        lease.expiresAt,
      );
    };
    const failed = () => {
      if (entry.control !== control) return;
      this.release(entry, "grant_failed");
      this.deliver(client, () => client.access.grantFailed?.(entry.target));
    };
    const confirm = () => {
      if (entry.control !== control || !active(control)) return;
      if (!permitted() || !this.clients.has(client)) {
        this.release(entry, "access_revoked");
        return;
      }
      const finish = () => {
        if (entry.control !== control || !active(control)) return;
        if (!permitted() || !this.clients.has(client)) {
          this.release(entry, "access_revoked");
          return;
        }
        control.confirmed = true;
        this.publish(entry);
      };
      const installing = install();
      if (installing) void installing.then(finish, failed);
      else finish();
    };
    if (sendGrant) {
      try {
        delegation?.binding.pending?.(failed);
        void sendGrant(message).then(() => {
          try {
            confirm();
          } catch {
            failed();
          }
        }, failed);
      } catch {
        failed();
        throw Error("Surface grant delivery failed");
      }
    } else {
      if (!this.notify(entry, message)) throw Error("Surface device disconnected");
      try {
        if (delegation) confirm();
      } catch (error) {
        if (entry.control === control) this.release(entry, "grant_failed");
        throw error;
      }
    }
    this.publish(entry, former);
    if (entry.pendingHuman?.cancelled || entry.control?.lease !== lease)
      throw Error("Surface control lease revoked");
    return { ...lease };
  }

  private async pull(client: Client, entry: RegisteredSurface, request: SurfaceSnapshotMessage) {
    const watch = entry.viewers.get(client);
    const viewport = entry.info.viewport && request.viewport;
    if (!watch || (watch.tier !== "server" && !viewport) || !client.access.canWatch(entry.info))
      throw Error("Surface snapshot requires a server watch");
    // All authorized viewers ask at once when the phone accepts projection.
    // Share just that in-flight capture, never a cached frame from an older grant.
    const projection = entry.info.projection === "active" ? (entry.projection ??= {}) : undefined;
    const pull = projection?.pending ?? entry.device.access.snapshot(request);
    if (projection) projection.pending = pull;
    let reply: SurfaceSnapshotReply;
    try {
      reply = surfaceSnapshotReply.parse(await pull);
    } finally {
      if (projection?.pending === pull) projection.pending = undefined;
    }
    if (projection && projection !== entry.projection) throw Error("Phone projection ended");
    if (entry.viewers.get(client) !== watch || !client.access.canWatch(entry.info))
      throw Error("Surface snapshot watch ended");
    if (
      reply.hostId !== request.hostId ||
      reply.meta.surfaceId !== request.surfaceId ||
      reply.meta.tier !== "server" ||
      (reply.meta.region &&
        (!viewport ||
          reply.meta.region.x + reply.meta.region.width > entry.info.width ||
          reply.meta.region.y + reply.meta.region.height > entry.info.height)) ||
      reply.geometryEpoch !== entry.geometryEpoch
    )
      throw Error("Invalid surface snapshot");
    delete reply.requestId;
    return {
      ...reply,
      ...(request.requestId === undefined ? {} : { requestId: request.requestId }),
    };
  }

  private handle(client: Client, message: SurfaceClientMessage) {
    if (!this.clients.has(client)) throw Error("Surface client disconnected");
    if (message.type === "surface_list") {
      if (message.includeStandby) client.includeStandby = true;
      return this.list(client, message);
    }
    const entry = this.get(message);
    switch (message.type) {
      case "surface_lan":
        return this.openLan(client, entry, message);
      case "surface_delegate": {
        if (
          !entry.info.agentControl ||
          !entry.device.access.agent ||
          !client.access.delegate ||
          !client.access.canWatch(entry.info) ||
          !client.access.canControl(entry.info, "human") ||
          !entry.viewers.has(client) ||
          entry.pendingHuman
        )
          throw Error("Open this surface and choose a supported agent.");
        const current = this.liveControl(entry);
        if (message.release) {
          this.requireControl(client, entry, "human", message.release);
        } else if (current) throw Error("Surface already controlled");
        const binding = client.access.delegate(message);
        if (message.release && !this.release(entry, "agent_handoff")) {
          binding.close();
          throw Error("Surface disconnected");
        }
        try {
          return this.grant(
            client,
            entry,
            {
              ...entry.target,
              type: "surface_lease_grant",
              holder: "ai",
              workspaceId: message.workspaceId,
              ttlMs: message.ttlMs,
            },
            { binding, request: message },
          );
        } catch (error) {
          binding.close();
          throw error;
        }
      }
      case "surface_watch": {
        if (!client.access.canWatch(entry.info))
          throw new SurfaceWatchFailure("denied", "Surface watch access denied");
        if (!this.clients.has(client)) throw Error("Surface client disconnected");
        const current = entry.viewers.get(client);
        if (
          message.lan &&
          (message.candidate ||
            message.peer ||
            message.tier !== "direct" ||
            message.lan !== current?.lan?.session)
        )
          throw new SurfaceWatchFailure("media", "Surface LAN session is unavailable");
        if (message.lan && current?.lan?.active) {
          current.lan.renewal++;
          if (!this.syncTier(entry, true)) throw Error("Surface device disconnected");
          return;
        }
        if (message.candidate) {
          if (message.tier === "server" || !message.peer)
            throw new SurfaceWatchFailure("media", "Invalid surface candidate");
          const watch: Watch = current ?? { tier: "server" };
          const candidates = (watch.candidates ??= new Map<
            "direct" | "relay",
            { ref: SurfacePeerRef; peer: BoundPeer }
          >());
          const previous = candidates.get(message.tier);
          if (previous && samePeer(previous.ref, message.peer)) return;
          if (!previous && !this.hasPeerCapacity(entry))
            throw new SurfaceWatchFailure("media", "Surface peer capacity exhausted");
          const peer = client.access.bindPeer?.(entry.target, message.peer, message.tier);
          if (!peer) throw new SurfaceWatchFailure("media", "Surface candidate is unavailable");
          previous?.peer.close();
          candidates.set(message.tier, { ref: message.peer, peer });
          entry.viewers.set(client, watch);
          if (!this.syncTier(entry, true)) throw Error("Surface device disconnected");
          this.sendState(entry, client);
          return;
        }
        // A denied phone prompt leaves other viewers subscribed at the same tier.
        // Only an explicit new watch may ask again, never a state broadcast.
        const retryProjection = message.tier === "server" && entry.info.projection === "idle";
        if (
          !retryProjection &&
          !current?.candidates?.size &&
          current?.lan?.session === message.lan &&
          current?.tier === message.tier &&
          current.peer?.binding.link === message.peer?.link &&
          current.peer?.binding.channel === message.peer?.channel
        )
          return;
        const candidate =
          message.tier === "server" ? undefined : current?.candidates?.get(message.tier);
        if (
          message.peer &&
          !candidate &&
          !current?.peer &&
          !current?.candidates?.size &&
          !this.hasPeerCapacity(entry)
        )
          throw new SurfaceWatchFailure("media", "Surface peer capacity exhausted");
        const peer =
          candidate && samePeer(candidate.ref, message.peer)
            ? candidate.peer
            : message.peer && message.tier !== "server"
              ? client.access.bindPeer?.(entry.target, message.peer, message.tier)
              : undefined;
        if (message.peer && !peer)
          throw new SurfaceWatchFailure("media", "Surface peer is unavailable");
        this.removeWatch(entry, client, peer);
        const lan = message.lan ? { session: message.lan, active: true, renewal: 1 } : undefined;
        entry.viewers.set(client, { tier: message.tier, peer, lan });
        if (
          !this.syncTier(
            entry,
            retryProjection ||
              message.tier !== "server" ||
              !!current?.peer ||
              !!current?.candidates?.size ||
              !!current?.lan,
          )
        )
          throw Error("Surface device disconnected");
        this.sendState(entry, client);
        return;
      }
      case "surface_unwatch": {
        const watched = this.removeWatch(entry, client);
        if (entry.pendingHuman?.owner === client) entry.pendingHuman.cancelled = true;
        if (
          entry.control?.owner === client &&
          entry.control.lease.holder === "human" &&
          !this.release(entry, "viewer_unwatched")
        )
          throw Error("Surface device disconnected");
        if (watched)
          this.syncTier(entry, !!watched.peer || !!watched.candidates?.size || !!watched.lan);
        return;
      }
      case "surface_lease_grant":
        if (entry.pendingHuman) throw Error("Surface grant in progress");
        if (message.holder === "ai") return this.grant(client, entry, message);
        entry.pendingHuman = { owner: client, cancelled: false };
        try {
          return this.grant(client, entry, message);
        } finally {
          entry.pendingHuman = undefined;
        }
      case "surface_lease_revoke": {
        if (!message.leaseId && entry.pendingHuman?.owner === client)
          entry.pendingHuman.cancelled = true;
        const control = this.liveControl(entry);
        if (!control) {
          if (client.access.canWatch(entry.info) || client.access.canControl(entry.info, "human"))
            this.sendState(entry, client);
          return;
        }
        if (
          control.owner !== client &&
          !client.access.canControl(
            entry.info,
            "human",
            control.binding ? undefined : control.lease.workspaceId,
          )
        )
          throw Error("Surface revoke access denied");
        if (message.leaseId && message.leaseId !== control.lease.leaseId)
          throw Error("Surface control lease changed");
        if (!this.release(entry, message.reason)) throw Error("Surface device disconnected");
        return;
      }
      case "surface_human_input":
        this.requireControl(client, entry, "human", message.leaseId);
        if (
          !this.notify(
            entry,
            message.geometryEpoch !== undefined && message.geometryEpoch !== entry.geometryEpoch
              ? { ...message, staleGeometry: true }
              : { ...message, input: sanitizeSurfaceHumanInput(message.input, entry.info) },
          )
        )
          throw Error("Surface device disconnected");
        return;
      case "surface_snapshot":
        return this.pull(client, entry, message);
    }
  }

  private async openLan(
    client: Client,
    entry: RegisteredSurface,
    request: Omit<SurfaceLanGrant, "session">,
  ) {
    if (!client.access.canWatch(entry.info))
      throw new SurfaceWatchFailure("denied", "Surface watch access denied");
    if (
      !entry.info.lan ||
      !entry.device.access.lan ||
      ([...entry.viewers.values()].filter((watch) => watch.lan).length >= maxSurfacePeers &&
        !entry.viewers.get(client)?.lan)
    )
      throw new SurfaceWatchFailure("media", "Surface LAN is unavailable");
    const watch = entry.viewers.get(client) ?? { tier: "server" };
    const binding = { session: crypto.randomUUID(), active: false, renewal: 0 };
    watch.lan = binding;
    entry.viewers.set(client, watch);
    if (!this.syncTier(entry, true)) throw Error("Surface device disconnected");
    try {
      const reply = surfaceLanReply.parse(
        await entry.device.access.lan({ ...request, session: binding.session }),
      );
      if (
        entry.viewers.get(client) !== watch ||
        watch.lan !== binding ||
        !client.access.canWatch(entry.info) ||
        reply.session !== binding.session ||
        reply.hostId !== request.hostId ||
        reply.surfaceId !== request.surfaceId ||
        reply.requestId !== request.requestId
      )
        throw new SurfaceWatchFailure("media", "Surface LAN watch ended");
      return reply;
    } catch (error) {
      if (entry.viewers.get(client) === watch && watch.lan === binding) {
        delete watch.lan;
        this.syncTier(entry, true);
      }
      throw error;
    }
  }
}
