import type { FingerprintProgressListener, fingerprintRunProgress } from "yoke-wire/protocol/usage";
import { storageLayout } from "../config/storage";
import type { WorkspaceCallbacks } from "../../core/workspace/workspace";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { loadConfig } from "../config/config";
import { makePrivate, writePrivateFile } from "../platform/private-files";
import { directory, read, projectNote } from "../project/local-files";
import { Library, libraryWrites, type LibraryFiles } from "./library";
import { format } from "yoke-wire/protocol/image";
import type { Host } from "yoke-wire/protocol/host";
import { portablePluginRequest } from "yoke-wire/protocol/plugin";
import { usageLibraryRequest } from "yoke-wire/protocol/usage";
import {
  libraryDevices,
  libraryPermissionEnded,
  librarySessionFrame,
  librarySurfaceBinding,
} from "yoke-wire/protocol/library";
import { LibraryDevices } from "./devices";

const reads = new Set([
  "load_messages",
  "load_message_details",
  "load_subagent_events",
  "list_worktrees",
  "search",
  "library_note",
  "library_image",
]);
const mib = 1024 * 1024;
const imageUrl = z
  .string()
  .regex(/^uploads\/[0-9]{1,18}-[A-Za-z0-9]{1,64}\.(?:jpg|jpeg|png|webp|gif)$/i);
const image = z.object({
  url: imageUrl,
  name: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^/\\\p{Cc}]+$/u),
});
const text = z.string().max(4096);
const request = z.object({
  tag: z.string().optional(),
  executionHostId: text.optional(),
  uploads: z.record(imageUrl, z.string().max(4 * Math.ceil((5 * mib) / 3))).optional(),
  body: z.object({
    type: z.string(),
    hostId: z.literal("local").optional(),
    workspaceId: text.optional(),
    projectId: text.nullish(),
    agentId: text.optional(),
    targetAgentId: text.optional(),
    messageId: text.optional(),
    taskId: text.optional(),
    clientId: z.uuid().optional(),
    before: z.number().nullish(),
    limit: z.int().positive().optional(),
    includeAgents: z.boolean().optional(),
    query: text.optional(),
    name: text.optional(),
    path: text.optional(),
    url: imageUrl.optional(),
    projectName: text.optional(),
    archived: z.boolean().optional(),
    reports: z.boolean().optional(),
    model: text.optional(),
    avatar: text.optional(),
    color: text.optional(),
    account: text.nullish(),
    effort: text.optional(),
    content: z.string().max(500000).optional(),
    images: z.array(image).max(8).optional(),
    quote: z.object({ messageId: text, agentId: text.nullable(), content: z.string() }).optional(),
    target: text.optional(),
  }),
});
type Request = z.infer<typeof request>;

function identity(file: string) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) writePrivateFile(file, randomUUID());
  makePrivate(file);
  return z.uuid().parse(fs.readFileSync(file, "utf8"));
}

function mediaType(data: Buffer) {
  const type = format(data);
  if (!type) throw Error("Invalid image");
  return type.mime;
}

function acceptUploads(base: string, { body, uploads }: Request) {
  const images = body.images ?? [];
  if (images.length === 0) return;
  const dir = directory(base, ["uploads"], true);
  const pending = new Map<string, Buffer>();
  let bytes = 0;
  for (const { url } of images) {
    const encoded = uploads?.[url];
    if (!encoded) throw Error("Missing image data");
    const data = Buffer.from(encoded, "base64");
    bytes += data.length;
    if (data.length > 5 * mib || bytes > 8 * mib || data.toString("base64") !== encoded)
      throw Error("Invalid image data");
    mediaType(data);
    const file = path.join(dir, path.basename(url));
    if (fs.lstatSync(file, { throwIfNoEntry: false })) {
      if (!read(file, 5 * mib).equals(data)) throw Error("Image name collision");
    } else pending.set(file, data);
  }
  for (const [file, data] of pending) {
    const fd = fs.openSync(file, "wx", 0o600);
    try {
      makePrivate(file);
      fs.writeFileSync(fd, data);
    } finally {
      fs.closeSync(fd);
    }
  }
}

const hidden =
  /^(?:providerEnv|api_key|oauth_token|access_token|refresh_token|session_secret|password|token|authorization|private_key)$/i;
const mask = (value: string) => "*".repeat(value.length);
const credential =
  /\b(?:sk-[a-z0-9_-]{24,}|gh[pousr]_[a-z0-9_-]{25,}|github_pat_[\w-]{28,}|(?:basic|bearer) [\w./+=-]{24,}|cf(?:ut|at)_[\w-]{24,}|eyJ[\w-]{15,}\.[\w.-]{15,})|-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[a-z0-9+/=\r\n]{64,}-----END (?:[A-Z ]+ )?PRIVATE KEY-----/gi;

export class Source {
  readonly id: string;
  private library: Library;
  private closed = false;
  private secrets = new Set<string>();
  private readonly devices: LibraryDevices;
  private readonly surfaceGrants = new Map<string, () => void>();

  constructor(
    private base: string,
    publish: (body: Record<string, unknown>) => void,
    host: Host,
    files: LibraryFiles,
    private subscribed = true,
    noteQuota?: WorkspaceCallbacks["onCodexQuota"],
  ) {
    const file = path.join(
      directory(base, [storageLayout(base).name, "cache"], true),
      "library-id",
    );
    this.id = identity(file);
    this.devices = new LibraryDevices(base, file, this.id);
    this.rememberSecrets();
    this.library = new Library(
      base,
      (frame) => {
        if (!this.closed && (this.subscribed || frame.type === "default_account"))
          publish(this.clean(frame));
      },
      host,
      files,
      this.devices,
      this.id,
      this.subscribed,
      noteQuota,
    );
  }

  hasLocalAgents(backend: "agy" | "qoder") {
    return this.library.hasLocalAgents(backend);
  }
  setSubscribed(subscribed: boolean) {
    this.subscribed = subscribed;
    if (!subscribed) {
      for (const close of this.surfaceGrants.values()) close();
      this.library.disconnectDevices();
    }
    this.library.setGitPolling(subscribed);
  }
  connectDevices(
    input: unknown,
    call: (method: string, payload: unknown, timeoutMs?: number) => Promise<unknown>,
  ) {
    const { library, devices } = libraryDevices.parse(input);
    if (this.closed || !this.subscribed || library !== this.id) throw Error("Library unavailable");
    this.library.connectDevices(devices, (method, payload, timeoutMs) =>
      call(method, this.clean(payload), timeoutMs),
    );
  }
  async session(input: unknown) {
    const frame = librarySessionFrame.parse(input);
    if (this.closed || !this.subscribed || frame.library !== this.id)
      throw Error("Library unavailable");
    const reply = await this.library.session(frame);
    return reply === undefined ? undefined : this.clean(reply);
  }
  permissionEnded(input: unknown) {
    const { id, library } = libraryPermissionEnded.parse(input);
    if (library === this.id) this.devices.revoke(id);
  }
  async surface(input: unknown, call: (method: string, payload: unknown) => Promise<unknown>) {
    const grant = librarySurfaceBinding.parse(input);
    if (this.closed || !this.subscribed || grant.library !== this.id)
      throw Error("Library unavailable");
    const { runId } = grant;
    if (grant.type === "release") return this.surfaceGrants.get(runId)?.();
    const duration = grant.durationMs;
    if (duration > grant.request.ttlMs || this.surfaceGrants.has(runId))
      throw Error("Surface delegation ended");
    const binding = this.library.bindSurface(grant.request, runId);
    const close = () => {
      clearTimeout(timer);
      this.surfaceGrants.delete(runId);
      binding.close();
    };
    const ended = () => {
      close();
      void call("library_surface_call", { type: "ended", library: this.id, runId }).catch(() => {});
    };
    const timer = setTimeout(ended, duration).unref();
    this.surfaceGrants.set(runId, close);
    try {
      await binding.connect(
        (operation) =>
          call("library_surface_call", { type: "invoke", library: this.id, runId, operation }),
        ended,
        Date.now() + duration,
      );
    } catch (error) {
      close();
      throw error;
    }
  }
  async usage(
    input: unknown,
    signal: AbortSignal,
    sendProgress?: (frame: ReturnType<typeof fingerprintRunProgress.parse>) => void,
  ) {
    if (this.closed || !this.subscribed) throw Error("Library unavailable");
    const { body } = z.object({ body: usageLibraryRequest }).parse(input);
    const onProgress: FingerprintProgressListener | undefined =
      sendProgress && (body.type === "fingerprint_run" || body.type === "fingerprint_sync")
        ? (progress) => {
            if (!signal.aborted && this.subscribed && !this.closed)
              sendProgress(this.clean({ runId: body.runId, progress }));
          }
        : undefined;
    return this.clean(await this.library.readUsage(body, signal, onProgress));
  }
  private rememberSecrets() {
    const cfg = loadConfig(this.base);
    for (const value of [
      cfg.auth?.password,
      cfg.auth?.session_secret,
      cfg.node.token,
      cfg.cursor?.api_key,
      cfg.browser?.token,
      cfg.browser?.ws_endpoint,
      ...Object.values(cfg.accounts).map((a) => a.oauth_token),
      ...Object.values(cfg.providers).map((p) => p.api_key),
    ])
      if (value) this.secrets.add(value);
  }
  private redact(value: string) {
    let text = value.replace(credential, mask);
    for (const secret of this.secrets)
      if (secret.length >= 6 || text === secret) text = text.replaceAll(secret, mask(secret));
    return text;
  }
  private encode(value: unknown) {
    return JSON.stringify(value, (key, v: unknown) => {
      if (hidden.test(key)) return undefined;
      if (
        typeof v !== "string" ||
        key === "id" ||
        key.endsWith("Id") ||
        key === "type" ||
        key === "kind"
      )
        return v;
      return this.redact(v);
    });
  }
  private clean<T>(v: T): T {
    return JSON.parse(this.encode(v)) as T;
  }
  bindSearch(...args: Parameters<Library["bindSearch"]>) {
    return this.library.bindSearch(...args);
  }
  snapshot() {
    if (this.closed) throw Error("Library closed");
    return this.clean(this.library.snapshot());
  }
  apply() {
    if (this.closed) return;
    this.rememberSecrets();
    this.devices.setCenter(loadConfig(this.base).node.url);
    this.library.apply();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.setSubscribed(false);
    this.library.close();
  }
  private note({ projectId, path: ref }: Request["body"]) {
    if (
      !projectId ||
      !this.library.snapshot().projects.some((p) => p.id === projectId) ||
      !ref ||
      !/^notes(\/|$)/.test(ref)
    )
      throw Error("Unknown note");
    return projectNote(this.base, projectId, ref);
  }
  async request(params: unknown): Promise<{ tag: string; data?: string }> {
    if (this.closed) throw Error("Library closed");
    try {
      const plugin = portablePluginRequest.safeParse(params).data;
      if (plugin) {
        const result = await this.library.pluginRequest(
          plugin.body,
          () => !this.closed && this.subscribed,
          () => plugin.canConfirm === true,
        );
        if (result?.type === "plugin_web_app") {
          for (const asset of Object.values(result.bundle.assets)) {
            const text = Buffer.from(asset, "base64").toString("utf8");
            if (this.redact(text) !== text) throw Error("Web app contains a device credential");
          }
          return this.response(JSON.stringify(result));
        }
        return this.response(this.encode(result));
      }
      const input = request.safeParse(params);
      if (!input.success) throw Error("Invalid library request");
      const { body, tag: previous } = input.data;
      const query = reads.has(body.type);
      if (!query && !libraryWrites.has(body.type)) throw Error("Unsupported library action");
      let data: string;
      if (body.type === "library_image") {
        if (!body.url) throw Error("Unknown image");
        const bytes = read(
          path.join(directory(this.base, ["uploads"]), path.basename(body.url)),
          5 * mib,
        );
        data = JSON.stringify({
          mime: mediaType(bytes),
          base64: bytes.toString("base64"),
        });
      } else if (body.type === "library_note") {
        data = this.encode(this.note(body));
      } else {
        if (body.type === "send_message" && body.images?.length) {
          acceptUploads(this.base, input.data);
        }
        data = this.encode(await this.library.request(body, input.data.executionHostId));
      }
      return this.response(data, query ? previous : undefined);
    } catch (error) {
      if (error instanceof Error && !("code" in error)) throw Error(this.redact(error.message));
      throw Error("Library request failed");
    }
  }
  private response(data: string, previous?: string) {
    if (this.closed) throw Error("Library closed");
    const tag = createHash("sha256").update(data).digest("hex");
    return tag === previous ? { tag } : { tag, data };
  }
}
