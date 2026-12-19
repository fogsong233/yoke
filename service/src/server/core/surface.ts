import {
  sanitizeSurfaceHumanInput,
  surfaceClientMessage,
  surfaceLeaseActive,
  surfaceRegistration,
  type SurfaceClientMessage,
  type SurfaceInfo,
  type SurfaceLease,
  type SurfaceListReply,
  type SurfaceNodeNotification,
  type SurfaceRegistration,
  type SurfaceRouteTier,
  type SurfaceSnapshotMessage,
  type SurfaceSnapshotReply,
  type SurfaceStateMessage,
  type SurfaceTarget,
} from "../../protocol/surface";

export interface SurfaceClientAccess {
  canWatch(surface: Readonly<SurfaceRegistration>): boolean;
  canControl(
    surface: Readonly<SurfaceRegistration>,
    holder: SurfaceLease["holder"],
    workspaceId?: string,
  ): boolean;
  state(message: SurfaceStateMessage): void;
}

export interface SurfaceDeviceAccess {
  hostId: string;
  notify(message: SurfaceNodeNotification): void;
  snapshot(message: SurfaceSnapshotMessage): Promise<SurfaceSnapshotReply>;
  close(): void;
}

type Client = { access: SurfaceClientAccess };
type Device = { access: SurfaceDeviceAccess; surfaces: Map<string, RegisteredSurface> };
type Watch = { tier: SurfaceRouteTier };
type Control = {
  lease: SurfaceLease;
  owner: Client;
  deadline: number;
  timer: ReturnType<typeof setTimeout>;
};

function active(control: Control) {
  return performance.now() < control.deadline && surfaceLeaseActive(control.lease);
}
type RegisteredSurface = {
  info: SurfaceRegistration;
  target: SurfaceTarget;
  device: Device;
  viewers: Map<Client, Watch>;
  tier?: SurfaceRouteTier;
  control?: Control;
  pendingHuman?: { owner: Client; cancelled: boolean };
};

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
      register: (info: SurfaceRegistration) => this.register(device, info),
      viewers: (surfaceId: string) => this.viewers(device, surfaceId),
      disconnect: () => this.disconnectDevice(device),
    };
  }

  close() {
    for (const client of this.clients) this.disconnectClient(client);
    for (const device of this.devices.values()) this.disconnectDevice(device);
  }

  private register(device: Device, value: SurfaceRegistration) {
    const info = surfaceRegistration.parse(value);
    if (info.hostId !== device.access.hostId || this.devices.get(info.hostId) !== device)
      throw Error("Surface device disconnected or mismatched");
    const current = device.surfaces.get(info.id);
    if (current) {
      if (current.info.kind !== info.kind) throw Error("Surface kind cannot change");
      current.info = info;
      if (!info.available) {
        const former = current.control?.owner;
        this.release(current, "surface_unavailable", false);
        current.viewers.clear();
        this.syncTier(current);
        this.publish(current, former);
      } else {
        this.viewers(device, info.id);
        this.publish(current);
      }
      return;
    }
    const entry: RegisteredSurface = {
      info,
      target: { hostId: info.hostId, surfaceId: info.id },
      device,
      viewers: new Map(),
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
    const lease = control && active(control) ? control.lease : undefined;
    return {
      ...entry.info,
      controlMode: lease?.holder ?? "idle",
      ...(lease && control?.owner === client && { lease: { ...lease } }),
    };
  }

  private sendState(entry: RegisteredSurface, client: Client) {
    if (!this.clients.has(client)) return;
    try {
      client.access.state({ type: "surface_state", surface: this.view(entry, client) });
    } catch {
      this.disconnectClient(client);
    }
  }

  private publish(entry: RegisteredSurface, former?: Client) {
    for (const client of this.clients) {
      if (
        client !== former &&
        client !== entry.control?.owner &&
        !client.access.canWatch(entry.info)
      )
        continue;
      this.sendState(entry, client);
    }
  }

  private notify(entry: RegisteredSurface, message: SurfaceNodeNotification) {
    if (this.devices.get(entry.target.hostId) !== entry.device) return false;
    try {
      entry.device.access.notify(message);
      return this.devices.get(entry.target.hostId) === entry.device;
    } catch {
      this.disconnectDevice(entry.device);
      return false;
    }
  }

  private disconnectClient(client: Client) {
    if (!this.clients.delete(client)) return;
    for (const { surfaces } of this.devices.values()) {
      for (const entry of surfaces.values()) {
        if (entry.control?.owner === client) this.release(entry, "controller_disconnected");
        if (entry.viewers.delete(client)) this.syncTier(entry);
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
      if (entry.control) clearTimeout(entry.control.timer);
      entry.control = undefined;
      entry.info = { ...entry.info, available: false };
      entry.viewers.clear();
      this.publish(entry, former);
    }
    device.surfaces.clear();
  }

  private syncTier(entry: RegisteredSurface, needsFrame = false) {
    const tiers = new Set([...entry.viewers.values()].map((watch) => watch.tier));
    const tier = (["relay", "direct", "server"] as const).find((tier) => tiers.has(tier));
    if (tier === entry.tier && !needsFrame) return true;
    entry.tier = tier;
    return this.notify(
      entry,
      tier
        ? { type: "surface_watch", ...entry.target, tier }
        : { type: "surface_unwatch", ...entry.target },
    );
  }

  private viewers(device: Device, surfaceId: string) {
    const entry = device.surfaces.get(surfaceId);
    if (!entry?.info.available) return [];
    for (const [client] of entry.viewers)
      if (!client.access.canWatch(entry.info)) entry.viewers.delete(client);
    if (!this.syncTier(entry)) return [];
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
  ) {
    const { holder, workspaceId, ttlMs } = request;
    if (!client.access.canControl(entry.info, holder, workspaceId))
      throw Error("Surface control access denied");
    if (entry.pendingHuman?.cancelled) throw Error("Surface control lease revoked");
    const former = entry.control?.owner;
    const current = this.liveControl(entry, false);
    if (current) {
      if (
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
    entry.control = {
      lease,
      owner: client,
      deadline: performance.now() + ttlMs,
      timer: setTimeout(expire, ttlMs),
    };
    if (!this.notify(entry, { ...request, lease: { ...lease } }))
      throw Error("Surface device disconnected");
    this.publish(entry, former);
    if (entry.pendingHuman?.cancelled || entry.control?.lease !== lease)
      throw Error("Surface control lease revoked");
    return { ...lease };
  }

  private async pull(client: Client, entry: RegisteredSurface, request: SurfaceSnapshotMessage) {
    const watch = entry.viewers.get(client);
    if (watch?.tier !== "server" || !client.access.canWatch(entry.info))
      throw Error("Surface snapshot requires a server watch");
    const reply = await entry.device.access.snapshot(request);
    if (entry.viewers.get(client) !== watch || !client.access.canWatch(entry.info))
      throw Error("Surface snapshot watch ended");
    if (
      reply.hostId !== request.hostId ||
      reply.meta.surfaceId !== request.surfaceId ||
      reply.meta.tier !== "server"
    )
      throw Error("Invalid surface snapshot");
    return reply;
  }

  private handle(client: Client, message: SurfaceClientMessage) {
    if (!this.clients.has(client)) throw Error("Surface client disconnected");
    if (message.type === "surface_list") {
      const surfaces: SurfaceInfo[] = [];
      for (const [hostId, device] of this.devices) {
        if (message.hostId && message.hostId !== hostId) continue;
        for (const entry of device.surfaces.values())
          if (client.access.canWatch(entry.info)) surfaces.push(this.view(entry, client));
      }
      return { type: "surface_list", surfaces } satisfies SurfaceListReply;
    }
    const entry = this.get(message);
    switch (message.type) {
      case "surface_watch":
        if (!client.access.canWatch(entry.info)) throw Error("Surface watch access denied");
        if (!this.clients.has(client)) throw Error("Surface client disconnected");
        if (entry.viewers.get(client)?.tier === message.tier) return;
        entry.viewers.set(client, { tier: message.tier });
        if (!this.syncTier(entry, message.tier !== "server"))
          throw Error("Surface device disconnected");
        return;
      case "surface_unwatch": {
        const watched = entry.viewers.delete(client);
        if (entry.pendingHuman?.owner === client) entry.pendingHuman.cancelled = true;
        if (
          entry.control?.owner === client &&
          entry.control.lease.holder === "human" &&
          !this.release(entry, "viewer_unwatched")
        )
          throw Error("Surface device disconnected");
        if (watched) this.syncTier(entry);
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
          !client.access.canControl(entry.info, "human", control.lease.workspaceId)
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
          !this.notify(entry, {
            ...message,
            input: sanitizeSurfaceHumanInput(message.input, entry.info),
          })
        )
          throw Error("Surface device disconnected");
        return;
      case "surface_snapshot":
        return this.pull(client, entry, message);
    }
  }
}
