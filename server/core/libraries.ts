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
} from "yoke-wire/protocol/usage";
import {
  PROBE_RPC_TIMEOUT_MS,
  SYNC_RPC_TIMEOUT_MS,
  parsePassive,
  requestProbe,
  requestSync,
} from "./usage/panel";

type Frame = Record<string, unknown>;
const id = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,180}$/)
  .refine((s) => !Object.hasOwn(Object.prototype, s));
const record = z.record(z.string(), z.unknown());
const workspace = z.looseObject({
  id,
  cwd: z.string(),
  projectLink: z.looseObject({ projectId: id }).optional(),
  agents: z.array(z.looseObject({ id })),
  messages: z.array(z.never()).optional(),
  pr: z.looseObject({ base: z.string().nullish() }).nullish(),
});
const project = z.looseObject({
  id,
  root: z.string(),
  leadWorkspaceId: id.nullish(),
  folders: z
    .array(z.object({ hostId: id, path: z.string().min(1).max(4096) }))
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
  constructor(
    private cache: PageCache,
    private emit: (event: { type: string; [key: string]: unknown }) => void,
    private occupied: (key: string) => boolean,
    private attachments: (images: unknown[]) => Record<string, string>,
  ) {}
  close() {
    this.cache.close?.();
  }
  attach(host: RemoteHost) {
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
    const o = this.owners.get(host.id);
    if (o?.host === host) this.remove(o);
  }
  changed(host: RemoteHost) {
    const o = this.owners.get(host.id);
    if (o?.host === host && host.connected && host.libraryId !== o.library) this.remove(o);
  }
  private remove(o: Owner) {
    this.owners.delete(o.host.id);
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
      x.hostId = host.id;
    }
    const projects = new Set(list.projects.map((p) => p.id));
    // Device-local IDs become center-local IDs just like the lead and workers.
    for (const p of list.projects) for (const folder of p.folders ?? []) folder.hostId = host.id;
    for (const w of list.workspaces) {
      w.portable = true;
      w.messages = [];
      if (w.projectLink && !projects.has(w.projectLink.projectId))
        throw Error("Unknown library project");
    }
    for (const k of Object.keys(list.issues))
      if (!projects.has(k)) throw Error("Unknown issue owner");
    const o: Owner = { host, library, scope: host.id + "/" + library, list };
    this.owners.set(host.id, o);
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
    const hostId = o.host.id;
    if (asProject)
      return { cwd: o.list.projects.find((p) => p.id === key)!.root, projectId: key, hostId };
    const w = o.list.workspaces.find((w) => w.id === key)!;
    const base = w.git ? (w.pr?.base ?? null) : w.pr?.base;
    const archivedAt = typeof w.archivedAt === "number" ? w.archivedAt : undefined;
    return { cwd: w.cwd, projectId: w.projectLink?.projectId, base, hostId, archivedAt };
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

  probe(target: ProbeTarget, runId: string, signal: AbortSignal): Promise<ProbeOutcome> {
    const owner = this.owner(target.workspaceId);
    if (!owner || !this.online(owner)) return Promise.resolve({ status: "offline" });
    return requestProbe(
      () =>
        this.usageRequest(
          owner,
          { type: "fingerprint_run", ...target, runId },
          PROBE_RPC_TIMEOUT_MS,
        ),
      () =>
        owner.host.channel.notify("usage_library", {
          id: owner.library,
          body: { type: "fingerprint_cancel", runId },
        }),
      signal,
    );
  }
  syncFingerprint(
    target: FingerprintTarget,
    force: boolean | undefined,
    runId: string,
    signal: AbortSignal,
  ): Promise<FingerprintSyncOutcome> {
    const owner = this.owner(target.workspaceId);
    if (!owner || !this.online(owner)) return Promise.resolve({ status: "offline" });
    return requestSync(
      () =>
        this.usageRequest(
          owner,
          {
            type: "fingerprint_sync",
            ...target,
            runId,
            ...(force !== undefined && { force }),
          },
          SYNC_RPC_TIMEOUT_MS,
        ),
      () =>
        owner.host.channel.notify("usage_library", {
          id: owner.library,
          body: { type: "fingerprint_cancel", runId },
        }),
      signal,
    );
  }
  private async read(
    o: Owner,
    body: Frame,
    key?: string,
    extra?: { uploads?: Record<string, string>; canConfirm?: true },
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
        (hostId !== undefined && hostId !== o.host.id) ||
        (projectId != null && projectId !== workspace?.projectLink?.projectId)
      )
        throw Error("Workspace belongs to another device or project");
      return this.plugin(o, request, send, access);
    }
    const creating =
      type === "create_task" || type === "create_workspace" || type === "create_project";
    const o = creating
      ? this.owners.get(hostId ?? "")
      : workspaceId
        ? this.owner(workspaceId)
        : projectId
          ? this.owner(projectId, true)
          : undefined;
    if (!o) return;
    const body = record.parse(raw);
    if (
      (type === "create_task" || type === "create_workspace") &&
      projectId &&
      this.owner(projectId, true) !== o
    )
      throw Error("Project belongs to another device");
    if (type === "add_project_folder" || type === "remove_project_folder") {
      if (hostId !== o.host.id) throw Error("Project belongs to another device");
      body.hostId = "local";
    }
    if (creating) body.hostId = "local";
    return this.execute(o, body, send);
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
  private async execute(o: Owner, body: Frame, send: (f: Frame) => void) {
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
      const result = await this.read(o, body, undefined, { uploads });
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
