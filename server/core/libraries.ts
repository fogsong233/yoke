import type { FingerprintProgressListener } from "yoke-wire/protocol/usage";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { RemoteHost } from "./remote";
import { DeviceUnavailable } from "yoke-wire/protocol/channel";
import {
  pluginChanged,
  pluginClientReply,
  pluginClientRequest,
  pluginClientTypes,
  pluginNeedsConfirmation,
  widgetPatch,
  type PluginClientRequest,
} from "yoke-wire/protocol/plugin";
import type { PageCache } from "./cache";
import {
  fingerprintUpdate,
  usageLibraryRequest,
  usageResult,
  type FingerprintSyncOutcome,
  type FingerprintTarget,
  type ProbeOutcome,
  type ProbeTarget,
  type UsageDelivery,
} from "yoke-wire/protocol/usage";
import {
  PROBE_RPC_TIMEOUT_MS,
  SYNC_RPC_TIMEOUT_MS,
  parsePassive,
  followFingerprint,
  requestProbe,
  requestSync,
} from "./usage/panel";
import {
  libraryDevice,
  libraryDeviceId,
  libraryIce,
  libraryPermission,
  libraryRecordId,
  librarySurfaceCall,
} from "yoke-wire/protocol/library";
import { LibraryExecution, libraryExecutionId, type LibraryTarget } from "./library-execution";
import type { Permissions } from "./permissions/service";
import { surfaceAuthorization } from "./surface/delegate";
import type { AgentBinding } from "./surface/router";
import type { DelegateSurface, SurfaceAgentMessage } from "yoke-wire/protocol/surface";

type Frame = Record<string, unknown>;
const id = libraryRecordId;
const record = z.record(z.string(), z.unknown());
const workspace = z.looseObject({
  id,
  cwd: z.string(),
  executionHostId: libraryDeviceId.optional(),
  projectLink: z.looseObject({ projectId: id }).optional(),
  agents: z.array(z.looseObject({ id, executionCwd: z.string().max(4096).optional() })),
  messages: z.array(z.never()).optional(),
  pr: z.looseObject({ base: z.string().nullish() }).nullish(),
});
const project = z.looseObject({
  id,
  root: z.string(),
  leadWorkspaceId: id.nullish(),
  folders: z
    .array(
      z.object({
        hostId: libraryDeviceId,
        executionHostId: libraryDeviceId.optional(),
        path: z.string().min(1).max(4096),
      }),
    )
    .max(64)
    .optional(),
});
const directory = z.object({
  workspaces: z.array(workspace),
  projects: z.array(project),
  issues: z.record(id, z.array(z.unknown())),
});
type Listing = z.infer<typeof directory>;
type Owner = { host: RemoteHost; library: string; scope: string; list: Listing };
type PluginAccess = { authorized: () => boolean; canConfirm: () => boolean };
const hit = z.object({
  workspaceId: id,
  workspaceName: z.string(),
  messageId: z.string(),
  timestamp: z.number(),
  snippet: z.string(),
});
const ack = z.object({ workspaceId: id, clientId: z.uuid() });
const response = z.object({ tag: z.string().regex(/^[0-9a-f]{64}$/), data: z.string().optional() });
const pageTypes = new Map([
  ["load_messages", "workspace_messages"],
  ["load_message_details", "message_details"],
  ["load_subagent_events", "subagent_events"],
]);
const allowedEvents = new Set([
  "workspace_seen",
  "workspace_archived",
  "workspace_unarchived",
  "workspace_git_update",
  "agent_added",
  "agent_removed",
  "agent_updated",
  "agent_busy",
  "agent_idle",
  "agent_state",
  "agent_activity",
  "agent_context",
  "new_message",
  "stream_event",
  "message_done",
  "message_removed",
]);
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const photo = /^uploads\/\d+-[a-z0-9]+\.(?:jpg|jpeg|png|gif|webp)$/i;
const imagePath = /^\/api\/library\/([a-zA-Z0-9_-]+)\/([a-f0-9-]{36})\/(uploads\/[^/]+)$/;
const image = z.object({
  mime: z.enum(["image/jpeg", "image/png", "image/gif", "image/webp"]),
  base64: z.string(),
});
const fields = z.object({
  type: z.string(),
  hostId: z.string().optional(),
  workspaceId: z.string().optional(),
  projectId: z.string().nullish(),
});
export class Libraries {
  private owners = new Map<string, Owner>();
  private executions = new Map<RemoteHost, LibraryExecution>();
  private toolGrants = new Map<RemoteHost, Map<string, () => void>>();
  private surfaceGrants = new Map<
    string,
    {
      owner: Owner;
      active(): boolean;
      stop(): void;
      invoke?: (operation: SurfaceAgentMessage["operation"]) => Promise<unknown>;
    }
  >();
  constructor(
    private cache: PageCache,
    private emit: (event: { type: string; [key: string]: unknown }) => void,
    private occupied: (key: string) => boolean,
    private attachments: (images: unknown[]) => Record<string, string>,
    private devices: () => ReadonlyMap<string, LibraryTarget> = () => new Map(),
    private permissions: () => Permissions | undefined = () => undefined,
  ) {}
  close() {
    for (const grant of this.surfaceGrants.values()) grant.stop();
    for (const execution of this.executions.values()) execution.close();
    this.executions.clear();
    for (const grants of this.toolGrants.values()) for (const release of grants.values()) release();
    this.cache.close?.();
  }
  attach(host: RemoteHost) {
    host.onLibraryUsage = (entry) => this.deliverLibraryUsage(host.id, entry);
    host.onLibraryRequest = (method, payload) => {
      const owner = this.owners.get(host.id);
      if (owner?.host !== host || !this.online(owner) || !host.libraryExecution)
        throw new DeviceUnavailable(503);
      if (method === "library_execute") return this.execution(owner).execute(payload);
      if (method === "library_permission") return this.toolPermission(owner, payload);
      if (method === "library_ice") {
        const { library, route } = libraryIce.parse(payload);
        if (library !== owner.library) throw Error("Unknown library");
        return owner.host.ice?.(route) ?? [];
      }
      const call = librarySurfaceCall.parse(payload);
      const grant = this.surfaceGrants.get(call.runId);
      if (call.library !== owner.library || grant?.owner.host !== host || !grant.active())
        throw Error("Surface delegation ended");
      if (call.type === "ended") return grant.stop();
      if (!grant.invoke) throw Error("Surface delegation pending");
      return grant.invoke(call.operation);
    };
    host.onLibrary = (payload) => {
      const { id: library, frame } = z.object({ id: z.uuid(), frame: record }).parse(payload);
      if (library !== host.libraryId) return false;
      if (frame.type === "library_snapshot") {
        this.update(host, library, directory.parse(frame), true);
        return true;
      }
      const owner = this.owners.get(host.id);
      if (owner?.host !== host || owner.library !== library || !host.connected) return false;
      this.event(owner, frame);
      return false;
    };
    this.safely(() => {
      const saved = this.cache.get("directory", host.id);
      if (saved) {
        const entry = z
          .object({ library: z.uuid(), list: directory })
          .parse(JSON.parse(saved.data));
        this.update(host, entry.library, entry.list, false);
      }
    });
  }
  detach(host: RemoteHost) {
    host.onLibrary = undefined;
    host.onLibraryRequest = undefined;
    host.onLibraryUsage = undefined;
    const o = this.owners.get(host.id);
    if (o?.host === host) this.remove(o);
    this.changed(host);
  }
  changed(host: RemoteHost) {
    const o = this.owners.get(host.id);
    if (o?.host === host && host.connected && host.libraryId !== o.library) this.remove(o);
    if (!o || !this.online(o)) this.closeExecution(host);
    this.revalidateSurfaceGrants();
    this.permissions()?.revalidate();
    for (const execution of this.executions.values()) execution.revalidate();
    const devices = [...this.devices().values()]
      .filter((target) => target.online())
      .map((target) => libraryDevice.parse(target.info()));
    for (const owner of this.owners.values()) {
      if (owner.host.libraryExecution && this.online(owner))
        owner.host.channel.notify("library_devices", {
          library: owner.library,
          devices: devices.filter((device) => device.id !== owner.host.id),
        });
    }
  }
  private closeExecution(host: RemoteHost) {
    this.executions.get(host)?.close();
    this.executions.delete(host);
    for (const release of this.toolGrants.get(host)?.values() ?? []) release();
  }
  private deliverLibraryUsage(hostId: string, entry: UsageDelivery) {
    for (const owner of this.owners.values()) {
      for (const workspace of owner.list.workspaces) {
        if (workspace.executionHostId !== hostId) continue;
        const agent = workspace.agents.find(
          (a) => libraryExecutionId(owner.library, a.id) === entry.agentId,
        );
        if (!agent) continue;
        if (!this.online(owner)) return { id: entry.turn.id, status: "retry" };
        return owner.host.channel.call("library_session", {
          library: owner.library,
          hostId,
          method: "node_sync_usage",
          payload: { ...entry, id: agent.id, agentId: agent.id },
        });
      }
    }
  }
  private execution(o: Owner) {
    let execution = this.executions.get(o.host);
    if (!execution) {
      execution = new LibraryExecution(
        {
          host: o.host,
          library: o.library,
          online: () => this.online(o),
          owns: (workspaceId, hostId, agentId, cwd) => {
            const current = this.owners
              .get(o.host.id)
              ?.list.workspaces.find((w) => w.id === workspaceId);
            return (
              !!current &&
              current.hostId === hostId &&
              !current.archivedAt &&
              current.agents.some(
                (a) => a.id === agentId && (cwd === undefined || a.executionCwd === cwd),
              )
            );
          },
        },
        (id) => this.devices().get(id),
      );
      this.executions.set(o.host, execution);
    }
    return execution;
  }
  private remove(o: Owner) {
    this.owners.delete(o.host.id);
    this.closeExecution(o.host);
    this.revalidateSurfaceGrants();
    this.permissions()?.revalidate();
    this.safely(() => {
      this.cache.remove("directory", o.host.id);
      this.cache.clear(o.scope);
    });
    for (const w of o.list.workspaces) this.emit({ type: "workspace_deleted", workspaceId: w.id });
    for (const p of o.list.projects) this.emit({ type: "project_deleted", projectId: p.id });
  }
  private safely<T>(fn: () => T): T | undefined {
    try {
      return fn();
    } catch {
      console.warn("Device page cache unavailable");
      return;
    }
  }
  private update(host: RemoteHost, library: string, list: Listing, live: boolean) {
    let previous = this.owners.get(host.id);
    if (previous && previous.library !== library) {
      this.remove(previous);
      previous = undefined;
    }
    const keys = new Set<string>();
    for (const x of [...list.workspaces, ...list.projects]) {
      if (
        keys.has(x.id) ||
        this.occupied(x.id) ||
        [...this.owners.values()].some(
          (o) =>
            o !== previous &&
            (o.list.workspaces.some((w) => w.id === x.id) ||
              o.list.projects.some((p) => p.id === x.id)),
        )
      )
        throw Error("Duplicate library identity");
      keys.add(x.id);
      x.libraryHostId = host.id;
    }
    const projects = new Set(list.projects.map((p) => p.id));
    // Only the library's own execution alias maps to the storage device.
    for (const p of list.projects) {
      p.hostId = host.id;
      for (const folder of p.folders ?? []) folder.hostId = folder.executionHostId ?? host.id;
    }
    for (const w of list.workspaces) {
      w.hostId = w.executionHostId ?? host.id;
      w.portable = true;
      w.messages = [];
      if (w.projectLink && !projects.has(w.projectLink.projectId))
        throw Error("Unknown library project");
    }
    for (const k of Object.keys(list.issues))
      if (!projects.has(k)) throw Error("Unknown issue owner");
    const o: Owner = { host, library, scope: host.id + "/" + library, list };
    this.owners.set(host.id, o);
    this.executions.get(host)?.revalidate();
    this.revalidateSurfaceGrants();
    if (!live) return;
    const prior = previous?.list;
    const entry = JSON.stringify({ library, list });
    this.safely(() => this.cache.put("directory", host.id, digest(entry), entry));
    for (const w of prior?.workspaces ?? [])
      if (!list.workspaces.some((x) => x.id === w.id))
        this.emit({ type: "workspace_deleted", workspaceId: w.id });
    for (const p of prior?.projects ?? [])
      if (!projects.has(p.id)) this.emit({ type: "project_deleted", projectId: p.id });
    for (const p of list.projects) {
      const old = prior?.projects.find((x) => x.id === p.id);
      if (JSON.stringify(p) !== JSON.stringify(old))
        this.emit({ type: "project_updated", project: p });
      const modules = list.issues[p.id] ?? [];
      if (JSON.stringify(modules) !== JSON.stringify(prior?.issues[p.id] ?? []))
        this.emit({ type: "project_issues", projectId: p.id, modules });
    }
    for (const w of list.workspaces) {
      const old = prior?.workspaces.find((x) => x.id === w.id);
      if (JSON.stringify(w) !== JSON.stringify(old))
        this.emit({ type: old ? "workspace_updated" : "workspace_created", workspace: w });
    }
  }
  private owner(key: unknown, project = false) {
    return [...this.owners.values()].find((o) =>
      (project ? o.list.projects : o.list.workspaces).some((w) => w.id === key),
    );
  }
  resource(key: string, asProject: boolean) {
    const o = this.owner(key, asProject);
    if (!o) return;
    const libraryHostId = o.host.id;
    if (asProject)
      return {
        cwd: o.list.projects.find((p) => p.id === key)!.root,
        projectId: key,
        hostId: libraryHostId,
        libraryHostId,
      };
    const w = o.list.workspaces.find((w) => w.id === key)!;
    const base = w.git ? (w.pr?.base ?? null) : w.pr?.base;
    const archivedAt = typeof w.archivedAt === "number" ? w.archivedAt : undefined;
    return {
      cwd: w.cwd,
      projectId: w.projectLink?.projectId,
      base,
      hostId: w.executionHostId ?? libraryHostId,
      libraryHostId,
      archivedAt,
    };
  }
  view() {
    const listings = [...this.owners.values()].map((o) => o.list);
    return {
      workspaces: listings.flatMap((l) => l.workspaces),
      projects: listings.flatMap((l) => l.projects),
      issues: Object.fromEntries(listings.flatMap((l) => Object.entries(l.issues))),
    };
  }
  private rewrite(o: Owner, frame: Frame) {
    const adjust = (m: unknown) => {
      const item = m as { images?: { url: string }[] };
      if (!item.images) return;
      item.images = item.images.filter((a) => photo.test(a.url));
      for (const a of item.images) {
        a.url = "api/library/" + o.scope + "/" + a.url;
      }
    };
    if (frame.message) adjust(frame.message);
    if (Array.isArray(frame.messages)) for (const item of frame.messages) adjust(item);
    return frame;
  }
  private event(o: Owner, frame: Frame) {
    const type = frame.type;
    if (type === "fingerprint_passive") {
      const change = fingerprintUpdate.safeParse(frame).data;
      if (
        change &&
        this.owner(change.workspaceId) === o &&
        o.list.workspaces
          .find((w) => w.id === change.workspaceId)
          ?.agents.some((a) => a.id === change.agentId)
      )
        this.emit(change);
      return;
    }
    if (type === "plugin_changed") {
      const change = pluginChanged.safeParse(frame).data;
      if (!change) return;
      const owner =
        "workspaceId" in change
          ? this.owner(change.workspaceId)
          : this.owner(change.projectId, true);
      if (owner === o) this.emit(change);
      return;
    }
    if (type === "widget_patch") {
      const patch = widgetPatch.safeParse(frame).data;
      if (patch && this.owner(patch.workspaceId) === o) this.emit(patch);
      return;
    }
    if (typeof type !== "string" || !allowedEvents.has(type) || this.owner(frame.workspaceId) !== o)
      return;
    this.emit({ ...this.rewrite(o, frame), type });
  }
  private online(o: Owner) {
    const current = this.owners.get(o.host.id);
    return (
      o.host.connected &&
      o.host.libraryId === o.library &&
      current?.host === o.host &&
      current.library === o.library
    );
  }
  private revalidateSurfaceGrants() {
    for (const grant of this.surfaceGrants.values()) if (!grant.active()) grant.stop();
  }

  private async toolPermission(owner: Owner, raw: unknown) {
    const request = libraryPermission.parse(raw);
    if (request.library !== owner.library) throw Error("Unknown library");
    let grants = this.toolGrants.get(owner.host);
    if (request.type === "release") return grants?.get(request.id)?.();
    if (!grants) this.toolGrants.set(owner.host, (grants = new Map<string, () => void>()));
    if (grants.size >= 256 || grants.has(request.id)) throw Error("Too many library requests");
    const { id, workspaceId, agentId, action, target } = request;
    const find = () =>
      this.owners.get(owner.host.id)?.list.workspaces.find((w) => w.id === workspaceId);
    const projectId = find()?.projectLink?.projectId;
    const hostId = request.hostId ?? owner.host.id;
    const scope = new AbortController();
    const member = () => find()?.agents.find((agent) => agent.id === agentId);
    const valid = () => {
      const w = find();
      return (
        !scope.signal.aborted &&
        this.online(owner) &&
        !!w &&
        !w.archivedAt &&
        w.projectLink?.projectId === projectId &&
        !!member() &&
        (hostId === owner.host.id || this.devices().get(hostId)?.online() === true)
      );
    };
    if (!valid()) throw Error("Session or target unavailable");
    const agent = member();
    let unobserve: (() => void) | undefined;
    const release = () => {
      scope.abort();
      unobserve?.();
      grants.delete(id);
      if (!grants.size) this.toolGrants.delete(owner.host);
    };
    grants.set(id, release);
    try {
      const permissions = this.permissions();
      if (!permissions) throw Error("Permissions unavailable");
      const allowed = await permissions.authorize(
        {
          workspaceId,
          projectId,
          agentId,
          hostId,
          action,
          target,
          agentName: typeof agent?.name === "string" ? agent.name : agentId,
          valid,
        },
        scope.signal,
      );
      if (!allowed()) throw Error("Permission no longer active");
      unobserve = permissions.observe(allowed, () => {
        release();
        if (this.online(owner))
          owner.host.channel.notify("library_permission_ended", { library: owner.library, id });
      });
      return true;
    } catch (error) {
      release();
      throw error;
    }
  }

  bindSurface(request: DelegateSurface, permissions: Permissions): AgentBinding | undefined {
    const { workspaceId, agentId, hostId, surfaceId } = request;
    const owner = this.owner(workspaceId);
    if (!owner) return;
    const find = () =>
      this.owners.get(owner.host.id)?.list.workspaces.find((w) => w.id === workspaceId);
    const workspace = find();
    const projectId = workspace?.projectLink?.projectId;
    const agent = workspace?.agents.find((a) => a.id === agentId);
    const active = () => {
      const w = find();
      return (
        owner.host.libraryExecution &&
        this.online(owner) &&
        !!w &&
        !w.archivedAt &&
        w.projectLink?.isolated !== true &&
        w.projectLink?.projectId === projectId &&
        (w.hostId === owner.host.id ||
          (typeof w.hostId === "string" && this.devices().get(w.hostId)?.online() === true)) &&
        w.agents.some((a) => a.id === agentId)
      );
    };
    if (!agent || agent.busy || !active()) throw Error("Select an available idle agent.");
    const runId = crypto.randomUUID();
    const access = surfaceAuthorization(
      permissions,
      {
        workspaceId,
        projectId,
        agentId,
        hostId,
        agentName: typeof agent.name === "string" ? agent.name : agentId,
        action: "view",
        target: surfaceId,
        valid: active,
      },
      request.readOnly === true,
    );
    let dismiss: (() => void) | undefined;
    let untrack: (() => void) | undefined;
    let installed = false;
    let ended = false;
    return {
      runId,
      active: () => !ended && active(),
      pending: (cancel) => {
        dismiss = access.pending(cancel);
        this.surfaceGrants.set(runId, { owner, active, stop: cancel });
      },
      connect: async (invoke, stop, expiresAt) => {
        dismiss?.();
        untrack = access.track(expiresAt, stop);
        this.surfaceGrants.set(runId, {
          owner,
          active,
          stop,
          invoke: async (operation) => {
            access.check(operation);
            const reply = await invoke(operation);
            access.check(operation);
            return reply;
          },
        });
        installed = true;
        await owner.host.channel.call(
          "library_surface_bind",
          {
            library: owner.library,
            runId,
            type: "bind",
            request: { ...request, readOnly: access.readOnly },
            durationMs: expiresAt - Date.now(),
          },
          10000,
        );
      },
      close: () => {
        if (ended) return;
        ended = true;
        this.surfaceGrants.delete(runId);
        dismiss?.();
        untrack?.();
        if (installed && this.online(owner))
          owner.host.channel.notify("library_surface_bind", {
            library: owner.library,
            runId,
            type: "release",
          });
      },
    };
  }
  private async usageRequest(
    o: Owner,
    body: ReturnType<typeof usageLibraryRequest.parse>,
    timeoutMs?: number,
  ) {
    if (!this.online(o)) throw new DeviceUnavailable(503);
    const response = await o.host.request("usage_library", { id: o.library, body }, timeoutMs);
    if (!this.online(o)) throw new DeviceUnavailable(503);
    return response;
  }

  async usage(
    body: Extract<ReturnType<typeof usageLibraryRequest.parse>, { type: "usage_query" }>,
  ) {
    const { scope } = body;
    const selected =
      scope.kind === "all"
        ? [...this.owners.values()]
        : [
            scope.kind === "project"
              ? this.owner(scope.projectId, true)
              : this.owner(scope.workspaceId),
          ].filter((owner) => owner !== undefined);
    const responses = await Promise.all(
      selected.map(async (owner) => {
        try {
          return { result: usageResult.parse(await this.usageRequest(owner, body)) };
        } catch {
          return { unavailable: owner.host.id };
        }
      }),
    );
    return {
      results: responses.flatMap(({ result }) => (result ? [result] : [])),
      unavailable: responses.flatMap(({ unavailable }) => (unavailable ? [unavailable] : [])),
    };
  }

  async fingerprint(target: FingerprintTarget) {
    const owner = this.owner(target.workspaceId);
    if (!owner) return null;
    return parsePassive(
      await this.usageRequest(owner, { type: "fingerprint_get", ...target }),
      target,
    );
  }

  probe(
    target: ProbeTarget,
    runId: string,
    signal: AbortSignal,
    onProgress?: FingerprintProgressListener,
  ): Promise<ProbeOutcome> {
    const owner = this.owner(target.workspaceId);
    if (!owner || !this.online(owner)) return Promise.resolve({ status: "offline" });
    return followFingerprint(owner.host, runId, signal, onProgress, () =>
      requestProbe(
        () =>
          this.usageRequest(
            owner,
            { type: "fingerprint_run", ...target, runId },
            PROBE_RPC_TIMEOUT_MS + 5_000,
          ),
        () =>
          owner.host.channel.notify("usage_library", {
            id: owner.library,
            body: { type: "fingerprint_cancel", runId },
          }),
        signal,
      ),
    );
  }
  syncFingerprint(
    target: FingerprintTarget,
    force: boolean | undefined,
    runId: string,
    signal: AbortSignal,
    onProgress?: FingerprintProgressListener,
  ): Promise<FingerprintSyncOutcome> {
    const owner = this.owner(target.workspaceId);
    if (!owner || !this.online(owner)) return Promise.resolve({ status: "offline" });
    return followFingerprint(owner.host, runId, signal, onProgress, () =>
      requestSync(
        () =>
          this.usageRequest(
            owner,
            {
              type: "fingerprint_sync",
              ...target,
              runId,
              ...(force !== undefined && { force }),
            },
            SYNC_RPC_TIMEOUT_MS + 5_000,
          ),
        () =>
          owner.host.channel.notify("usage_library", {
            id: owner.library,
            body: { type: "fingerprint_cancel", runId },
          }),
        signal,
      ),
    );
  }
  private async read(
    o: Owner,
    body: Frame,
    key?: string,
    extra?: { uploads?: Record<string, string>; canConfirm?: true; executionHostId?: string },
  ): Promise<unknown> {
    const old = key ? this.safely(() => this.cache.get(o.scope, key)) : undefined;
    if (!this.online(o)) {
      if (old) return JSON.parse(old.data) as unknown;
      throw new DeviceUnavailable(503);
    }
    const result = response.parse(
      await o.host.request("library", { id: o.library, body, tag: old?.tag, ...extra }),
    );
    if (!this.online(o)) throw new DeviceUnavailable(503);
    const data = result.data ?? old?.data;
    if (data === undefined || digest(data) !== result.tag) throw Error("Invalid library response");
    const value: unknown = JSON.parse(data);
    if (key && result.data !== undefined) {
      const volatile =
        body.type === "load_messages" &&
        (value as { messages?: { status: string }[] })?.messages?.some(
          (m) => m.status === "streaming" || m.status === "queued",
        );
      if (volatile) this.safely(() => this.cache.remove(o.scope, key));
      else if (body.type === "load_messages" && body.includeAgents === true) {
        // Agent snapshots are live. Only the history page belongs in the shared offline cache.
        const history = { ...record.parse(value) };
        delete history.agents;
        const page = JSON.stringify(history);
        this.safely(() => this.cache.put(o.scope, key, digest(page), page));
      } else this.safely(() => this.cache.put(o.scope, key, result.tag, data));
    }
    return value;
  }
  async picture(path: string) {
    const m = imagePath.exec(path);
    if (!m || !photo.test(m[3])) return;
    const o = this.owners.get(m[1]);
    if (!o || o.library !== m[2]) return;
    return image.parse(await this.read(o, { type: "library_image", url: m[3] }, m[3]));
  }
  async note(projectId: string, path: string) {
    const o = this.owner(projectId, true);
    if (!o) return null;
    const v = await this.read(
      o,
      { type: "library_note", projectId, path },
      JSON.stringify(["note", projectId, path]),
    );
    if (!v) return null;
    return z
      .discriminatedUnion("kind", [
        z.object({
          kind: z.literal("text"),
          path: z.string(),
          content: z.string(),
          truncated: z.literal(false),
        }),
        z.object({
          kind: z.literal("dir"),
          path: z.string(),
          entries: z.array(z.object({ name: z.string(), dir: z.boolean(), size: z.number() })),
          truncated: z.literal(false),
        }),
      ])
      .parse(v);
  }
  async search(query: string) {
    const matches = await Promise.all(
      [...this.owners.values()]
        .filter((o) => this.online(o))
        .map(async (o) => {
          try {
            const result = z
              .object({ hits: z.array(hit) })
              .parse(await this.read(o, { type: "search", query }));
            return result.hits.filter((h) => this.owner(h.workspaceId)?.scope === o.scope);
          } catch {
            return [];
          }
        }),
    );
    return matches.flat();
  }
  route(raw: unknown, send: (f: Frame) => void, access?: PluginAccess) {
    const parsed = fields.safeParse(raw);
    if (!parsed.success) return;
    const { type, workspaceId, projectId, hostId } = parsed.data;
    if (pluginClientTypes.has(type)) {
      const request = pluginClientRequest.parse(raw);
      const o = this.owner(request.workspaceId);
      if (!o) return;
      const workspace = o.list.workspaces.find((w) => w.id === request.workspaceId);
      if (
        (hostId !== undefined && hostId !== workspace?.hostId) ||
        (projectId != null && projectId !== workspace?.projectLink?.projectId)
      )
        throw Error("Workspace belongs to another device or project");
      return this.plugin(o, request, send, access);
    }
    const creating =
      type === "create_task" || type === "create_workspace" || type === "create_project";
    const o =
      projectId && creating
        ? this.owner(projectId, true)
        : creating
          ? this.owners.get(hostId ?? "")
          : workspaceId
            ? this.owner(workspaceId)
            : projectId
              ? this.owner(projectId, true)
              : undefined;
    if (!o) return;
    const body = record.parse(raw);
    const targetsDevice =
      creating || type === "add_project_folder" || type === "remove_project_folder";
    let executionHostId: string | undefined;
    if (targetsDevice) {
      if (hostId !== undefined && hostId !== o.host.id) {
        if (!o.host.libraryExecution) throw Error("Library does not support remote execution");
        executionHostId = hostId;
        delete body.hostId;
      } else body.hostId = "local";
    }
    return this.execute(o, body, send, executionHostId);
  }
  private async plugin(
    o: Owner,
    request: PluginClientRequest,
    send: (f: Frame) => void,
    access?: PluginAccess,
  ) {
    if (!access?.authorized()) throw Error("Plugin requests require an authenticated human client");
    const confirmed = pluginNeedsConfirmation(request);
    if (confirmed && !access.canConfirm())
      throw Error(
        "Sign in to manage plugin triggers, approve changes or confirm sensitive actions",
      );
    const result = await this.read(o, request, undefined, {
      canConfirm: confirmed ? true : undefined,
    });
    if (!access.authorized() || (confirmed && !access.canConfirm())) return;
    if (this.owner(request.workspaceId)?.scope !== o.scope) throw new DeviceUnavailable(503);
    if (result === null) return;
    const reply = pluginClientReply.parse(result);
    if (reply.workspaceId !== request.workspaceId) throw Error("Invalid library plugin response");
    const expected =
      reply.type === "plugin_state"
        ? request.type === "plugin_state" || request.type === "plugin_trigger"
        : reply.type === "plugin_web_app"
          ? request.type === "plugin_web_app" &&
            reply.widgetId === request.widgetId &&
            reply.hash === request.hash
          : reply.type === "plugin_fetch_reply" || reply.type === "plugin_fetch_error"
            ? request.type === "plugin_fetch" && reply.requestId === request.requestId
            : request.type === "widget_action" && reply.actionId === request.actionId;
    if (!expected) throw Error("Invalid library plugin response");
    send(reply);
  }
  private async execute(o: Owner, body: Frame, send: (f: Frame) => void, executionHostId?: string) {
    const type = String(body.type);
    const expected = pageTypes.get(type);
    if (expected) {
      const key = JSON.stringify([
        type,
        body.workspaceId,
        body.messageId,
        body.taskId,
        body.before ?? null,
        body.limit ?? 50,
      ]);
      const value = record.parse(await this.read(o, body, key));
      if (
        value.type !== expected ||
        value.workspaceId !== body.workspaceId ||
        this.owner(body.workspaceId)?.scope !== o.scope
      )
        throw Error("Invalid library page");
      send(this.rewrite(o, value));
      return;
    }
    const receipt = type === "send_message" ? ack.safeParse(body) : null;
    try {
      const uploads =
        type === "send_message" && Array.isArray(body.images) && body.images.length
          ? this.attachments(body.images)
          : undefined;
      const result = await this.read(o, body, undefined, { uploads, executionHostId });
      if (receipt?.success) send({ type: "send_ack", ...receipt.data, ok: true });
      else if (result) send(record.parse(result));
    } catch (e) {
      if (!receipt?.success) throw e;
      send({
        type: "send_ack",
        ...receipt.data,
        ok: false,
        error: e instanceof Error ? e.message : "Device unavailable",
      });
    }
  }
}
