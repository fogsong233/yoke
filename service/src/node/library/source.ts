import type { WorkspaceCallbacks } from "../../workspace/workspace";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { loadConfig } from "../../config/config";
import { makePrivate, writePrivateFile } from "../platform/private-files";
import { Library, libraryWrites } from "./library";
import { format } from "../../protocol/image";
import type { Host } from "../../protocol/host";

const reads = new Set([
  "load_messages",
  "load_message_details",
  "load_subagent_events",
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

function directory(base: string, parts: string[], create = false) {
  let dir = base;
  for (const name of parts) {
    if (!name || /^[.]+$|[/\\:\p{Cc}]|[. ]$/u.test(name)) throw Error("Invalid library directory");
    dir = path.join(dir, name);
    if (create && !fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) throw Error("Linked library directories are unavailable");
  }
  return dir;
}

function identity(base: string) {
  const file = path.join(directory(base, [".agent-team", "cache"], true), "library-id");
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) writePrivateFile(file, randomUUID());
  makePrivate(file);
  return z.uuid().parse(fs.readFileSync(file, "utf8"));
}

function read(file: string, max: number) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > max) throw Error("Not a library file");
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0),
  );
  try {
    const opened = fs.fstatSync(fd);
    if (
      opened.ino !== stat.ino ||
      opened.dev !== stat.dev ||
      opened.nlink !== 1 ||
      opened.size !== stat.size
    )
      throw Error("Changed library file");
    const data = Buffer.alloc(stat.size);
    if (fs.readSync(fd, data) !== stat.size) throw Error("Incomplete library file");
    return data;
  } finally {
    fs.closeSync(fd);
  }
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

  constructor(
    private base: string,
    publish: (body: Record<string, unknown>) => void,
    host?: Host,
    private subscribed = true,
    noteQuota?: WorkspaceCallbacks["onCodexQuota"],
  ) {
    this.id = identity(base);
    this.rememberSecrets();
    this.library = new Library(
      base,
      (frame) => {
        if (!this.closed && (this.subscribed || frame.type === "default_account"))
          publish(this.clean(frame));
      },
      host,
      this.subscribed,
      noteQuota,
    );
  }

  hasLocalAgents(backend: "agy" | "qoder") {
    return this.library.hasLocalAgents(backend);
  }
  setSubscribed(subscribed: boolean) {
    this.subscribed = subscribed;
    this.library.setGitPolling(subscribed);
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
  snapshot() {
    if (this.closed) throw Error("Library closed");
    return this.clean(this.library.snapshot());
  }
  apply() {
    if (this.closed) return;
    this.rememberSecrets();
    this.library.apply();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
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
    const parts = ref.replace(/\/$/, "").split("/");
    const name = parts.pop()!;
    if (!name || /^[.]+$|[/\\:\p{Cc}]|[. ]$/u.test(name)) throw Error("Invalid note");
    const parent = directory(this.base, [".agent-team", "projects", projectId, ...parts]);
    const target = path.join(parent, name);
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isDirectory()) {
      const entries = fs.readdirSync(target, { withFileTypes: true }).flatMap((item) => {
        if (/[/\\:\p{Cc}]|[. ]$/u.test(item.name)) return [];
        if (item.isDirectory()) return [{ name: item.name, dir: true, size: 0 }];
        if (!item.isFile() || !item.name.endsWith(".md")) return [];
        const file = fs.lstatSync(path.join(target, item.name), { throwIfNoEntry: false });
        return file?.isFile() && file.nlink === 1
          ? [{ name: item.name, dir: false, size: file.size }]
          : [];
      });
      entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
      return { kind: "dir", path: ref, entries, truncated: false };
    }
    if (!name.endsWith(".md")) throw Error("Invalid note");
    return {
      kind: "text",
      path: ref,
      content: read(target, 2 * mib).toString("utf8"),
      truncated: false,
    };
  }
  async request(params: unknown): Promise<{ tag: string; data?: string }> {
    if (this.closed) throw Error("Library closed");
    const input = request.safeParse(params);
    if (!input.success) throw Error("Invalid library request");
    const { body, tag: previous } = input.data;
    const query = reads.has(body.type);
    if (!query && !libraryWrites.has(body.type)) throw Error("Unsupported library action");
    let data: string;
    try {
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
        if (body.type === "send_message") acceptUploads(this.base, input.data);
        data = this.encode(await this.library.request(body));
      }
    } catch (error) {
      if (error instanceof Error && !("code" in error)) throw Error(this.redact(error.message));
      throw Error("Library request failed");
    }
    if (this.closed) throw Error("Library closed");
    const tag = createHash("sha256").update(data).digest("hex");
    return query && tag === previous ? { tag } : { tag, data };
  }
}
