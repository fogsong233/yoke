import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { DeviceUnavailable, type Channel } from "yoke-wire/protocol/channel";
import type { LibraryDevice, librarySessionFrame } from "yoke-wire/protocol/library";
import { iceServers, type IceProvider } from "yoke-wire/transport/signal";
import { RemoteHost } from "../../core/remote";
import type { PermissionSubject } from "../../core/permissions/service";
import { loadConfig } from "../config/config";
import { writePrivateFile } from "../platform/private-files";
import { localUploads } from "../uploads";

const binding = z.object({ id: z.string(), hostId: z.string(), center: z.string() });
type Binding = z.infer<typeof binding>;
type Call = (method: string, payload: unknown, timeoutMs?: number) => Promise<unknown>;

export class LibraryDevices {
  private readonly bindings = new Map<string, Binding>();
  private readonly hosts = new Map<string, RemoteHost>();
  private readonly file: string;
  private center = "";
  private call?: Call;
  private readonly grants = new Set<string>();

  constructor(
    base: string,
    identityFile: string,
    private readonly library: string,
  ) {
    this.file = join(dirname(identityFile), "library-devices.json");
    this.setCenter(loadConfig(base).node.url);
    let data: string;
    try {
      data = readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const item of z.array(binding).parse(JSON.parse(data))) this.bindings.set(item.id, item);
  }

  setCenter(url: string) {
    const center = createHash("sha256").update(url).digest("hex");
    if (center === this.center) return;
    this.disconnect();
    this.center = center;
  }

  has(id: string) {
    return this.bindings.has(id);
  }
  get(id: string) {
    return this.hosts.get(id);
  }
  private current(hostId: string) {
    return [...this.bindings.values()].find(
      (item) => item.hostId === hostId && item.center === this.center,
    );
  }
  resolve(hostId: string) {
    const item = this.current(hostId);
    if (!item) throw new DeviceUnavailable(503);
    return item.id;
  }
  resolveFolderRemoval(hostId: string) {
    return this.bindings.has(hostId) ? hostId : this.resolve(hostId);
  }
  lookup(id: string) {
    return this.current(id)?.id ?? id;
  }
  published(id: string) {
    const item = this.bindings.get(id);
    return item?.center === this.center ? item.hostId : id;
  }
  host(id: string, uploadsDir: string) {
    const existing = this.hosts.get(id);
    if (existing) return existing;
    const item = this.bindings.get(id);
    if (!item) throw Error("Unknown library device");
    const connected = () => !!this.call && item.center === this.center;
    const transport: Pick<Channel, "call" | "notify" | "connected"> = {
      get connected() {
        return connected();
      },
      call: async <T>(method: string, payload: unknown, timeoutMs?: number) => {
        // A workspace announces its persisted membership before the executor
        // sees its session registration, including an agent added mid-project.
        const call = this.call;
        await Promise.resolve();
        if (!call || call !== this.call || !host.connected) throw new DeviceUnavailable(503);
        return (await call(
          "library_execute",
          {
            library: this.library,
            hostId: item.hostId,
            command: { method, payload },
            ...(timeoutMs !== undefined && { timeoutMs }),
          },
          timeoutMs === undefined ? undefined : timeoutMs + 2_000,
        )) as T;
      },
      notify(method, payload) {
        void transport.call(method, payload).catch(() => {});
      },
    };
    const host = new RemoteHost(id, item.hostId, localUploads(uploadsDir), () => {}, transport);
    host.ice = (route) => this.ice(route);
    this.hosts.set(id, host);
    return host;
  }

  async ice(route: Parameters<IceProvider>[0], fallback?: IceProvider) {
    if (this.call)
      return iceServers.parse(await this.call("library_ice", { library: this.library, route }));
    return fallback?.(route) ?? [];
  }

  update(
    devices: LibraryDevice[],
    call: Call,
    uploads: string,
    register: (host: RemoteHost) => void,
  ) {
    this.call ??= call;
    const fresh = new Map(this.bindings);
    const online = new Map<string, LibraryDevice>();
    for (const device of devices) {
      let item = this.current(device.id);
      if (!item) {
        const id = randomUUID();
        item = { id, hostId: device.id, center: this.center };
        fresh.set(id, item);
      }
      online.set(item.id, device);
    }
    if (fresh.size !== this.bindings.size) {
      writePrivateFile(this.file, JSON.stringify([...fresh.values()]));
      for (const [id, item] of fresh) this.bindings.set(id, item);
    }
    for (const id of online.keys()) register(this.host(id, uploads));
    for (const [id, host] of this.hosts) host.updateRelay(online.get(id));
  }

  receive({ hostId, method, payload }: ReturnType<typeof librarySessionFrame.parse>) {
    const host = this.hosts.get(this.resolve(hostId));
    if (!host?.connected) throw new DeviceUnavailable(503);
    return host.receiveSession(method, payload);
  }
  async authorize(subject: PermissionSubject, signal?: AbortSignal) {
    const call = this.call;
    if (!call) return subject.valid;
    signal?.throwIfAborted();
    if (!subject.valid()) throw Error("Permission no longer active");
    const id = randomUUID();
    this.grants.add(id);
    const release = () => {
      if (this.grants.delete(id) && this.call === call)
        void call("library_permission", { type: "release", library: this.library, id }).catch(
          () => {},
        );
    };
    signal?.addEventListener("abort", release, { once: true });
    try {
      const { workspaceId, agentId, hostId, action, target } = subject;
      const approved = await call("library_permission", {
        type: "authorize",
        library: this.library,
        id,
        workspaceId,
        agentId,
        hostId: hostId === "local" ? undefined : this.published(hostId),
        action,
        target,
      });
      if (approved !== true || !this.grants.has(id)) throw Error("Permission no longer active");
      return () => this.grants.has(id) && subject.valid();
    } catch (error) {
      signal?.removeEventListener("abort", release);
      release();
      throw error;
    }
  }
  revoke(id: string) {
    this.grants.delete(id);
  }
  disconnect() {
    this.call = undefined;
    this.grants.clear();
    for (const host of this.hosts.values()) host.updateRelay();
  }
}
