import { createHash, randomBytes } from "node:crypto";
import type {
  DurableObjectState,
  Request as WorkerRequest,
  Response as WorkerResponse,
  Response as ResponseClass,
} from "@cloudflare/workers-types";
import { z } from "zod";
import type { RemoteHost } from "../service/src/session/remote";
import type { MessageImage } from "../service/src/workspace/workspace";
import { json, limitedBody } from "./http";

declare const Response: typeof ResponseClass;

const mib = 1024 * 1024;
const partSize = 512 * 1024;
const lifetime = 24 * 60 * 60 * 1000;
const urlPattern = /^uploads\/\d+-[a-f0-9]{32}\.(?:png|jpg|gif|webp)$/;
const image = z.object({ url: z.string().regex(urlPattern), name: z.string() });

type Metadata = {
  url: string;
  name: string;
  mime: string;
  sha256: string;
  bytes: number;
  expires: number | null;
};

function format(data: Buffer) {
  if (
    data.length >= 45 &&
    data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
    data.readUInt32BE(8) === 13 &&
    data.toString("latin1", 12, 16) === "IHDR" &&
    data.toString("latin1", data.length - 8, data.length - 4) === "IEND"
  )
    return { mime: "image/png", ext: "png" };
  if (
    data.length >= 12 &&
    data.readUInt16BE() === 0xffd8 &&
    data[2] === 0xff &&
    data.includes(Buffer.from([0xff, 0xda])) &&
    data.readUInt16BE(data.length - 2) === 0xffd9
  )
    return { mime: "image/jpeg", ext: "jpg" };
  if (
    data.length >= 14 &&
    /^GIF8[79]a$/.test(data.toString("latin1", 0, 6)) &&
    data.at(-1) === 0x3b
  )
    return { mime: "image/gif", ext: "gif" };
  if (
    data.length >= 20 &&
    data.toString("latin1", 0, 4) === "RIFF" &&
    data.readUInt32LE(4) === data.length - 8 &&
    /^WEBPVP8[ LX]$/.test(data.toString("latin1", 8, 16))
  )
    return { mime: "image/webp", ext: "webp" };
}

function originalName(value: string | null, ext: string) {
  if (!value) return "image." + ext;
  try {
    const name = decodeURIComponent(value);
    if (
      name.trim() &&
      name !== "." &&
      name !== ".." &&
      !/[/\\\p{Cc}\p{Zl}\p{Zp}]/u.test(name) &&
      Buffer.byteLength(name) <= 255
    )
      return name;
  } catch {
    return;
  }
}

function digest(data: Buffer) {
  return createHash("sha256").update(data).digest("hex");
}

export class Uploads {
  private readonly sql;
  constructor(private readonly state: DurableObjectState) {
    this.sql = state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS uploads (
      url TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL, sha256 TEXT NOT NULL,
      bytes INTEGER NOT NULL, expires INTEGER
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS upload_parts (
      url TEXT NOT NULL REFERENCES uploads(url) ON DELETE CASCADE,
      part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(url, part)
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS upload_refs (
      workspace TEXT NOT NULL, message TEXT NOT NULL, url TEXT NOT NULL REFERENCES uploads(url),
      PRIMARY KEY(workspace, message, url)
    )`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS upload_refs_url ON upload_refs(url)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS uploads_expiry ON uploads(expires)");
    this.expire();
  }

  private expire() {
    this.sql.exec("DELETE FROM uploads WHERE expires<=?", Date.now());
  }

  private lookup(url: string) {
    if (!urlPattern.test(url)) return;
    return this.sql
      .exec<Metadata>(
        "SELECT * FROM uploads WHERE url=? AND (expires IS NULL OR expires>?)",
        url,
        Date.now(),
      )
      .toArray()[0];
  }

  private read(meta: Metadata) {
    const bytes = Buffer.alloc(meta.bytes);
    let offset = 0;
    for (const { part, data } of this.sql.exec<{ part: number; data: ArrayBuffer }>(
      "SELECT part,data FROM upload_parts WHERE url=? ORDER BY part",
      meta.url,
    )) {
      if (part * partSize !== offset || data.byteLength !== Math.min(partSize, meta.bytes - offset))
        throw Error("Invalid image fragment");
      bytes.set(Buffer.from(data), offset);
      offset += data.byteLength;
    }
    if (offset !== meta.bytes || digest(bytes) !== meta.sha256) throw Error("Damaged image upload");
    return bytes;
  }

  private async upload(request: WorkerRequest) {
    const mime = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (!mime || !/^image\/(png|jpeg|gif|webp)$/.test(mime))
      return json({ error: "Expected a PNG, JPEG, GIF or WebP image." }, 415);
    const data = await limitedBody(request, 5 * mib);
    if (!data) return json({ error: "Expected an image of at most 5 MiB." }, 413);
    const file = format(data);
    if (file?.mime !== mime) return json({ error: "Image does not match its content type." }, 415);
    const name = originalName(request.headers.get("x-filename"), file.ext);
    if (!name) return json({ error: "Invalid image name." }, 400);
    const now = Date.now();
    const url = "uploads/" + now + "-" + randomBytes(16).toString("hex") + "." + file.ext;
    const stored = this.state.storage.transactionSync(() => {
      this.expire();
      const { count, total } = this.sql
        .exec<{ count: number; total: number }>(
          "SELECT COUNT(*) AS count,COALESCE(SUM(bytes),0) AS total FROM uploads",
        )
        .toArray()[0];
      if (count >= 10000 || total + data.length > 256 * mib) return false;
      this.sql.exec(
        "INSERT INTO uploads(url,name,mime,sha256,bytes,expires) VALUES(?,?,?,?,?,?)",
        url,
        name,
        mime,
        digest(data),
        data.length,
        now + lifetime,
      );
      for (let offset = 0; offset < data.length; offset += partSize)
        this.sql.exec(
          "INSERT INTO upload_parts(url,part,data) VALUES(?,?,?)",
          url,
          offset / partSize,
          data.subarray(offset, offset + partSize),
        );
      return true;
    });
    return stored ? json({ name, url }) : json({ error: "Image storage is full." }, 507);
  }

  async handle(request: WorkerRequest): Promise<WorkerResponse> {
    const { pathname: path, origin } = new URL(request.url);
    const source = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    if (
      (source !== null && source !== origin) ||
      (site && site !== "same-origin" && site !== "none")
    )
      return json({ error: "Same-origin requests only." }, 403);
    if (path === "/upload" && request.method === "POST") return this.upload(request);
    if (request.method !== "GET" && request.method !== "HEAD")
      return json({ error: "Method not allowed." }, 405);
    const meta = this.lookup(path.slice(1));
    if (!meta) return json({ error: "Image not found." }, 404);
    return new Response(request.method === "HEAD" ? null : this.read(meta), {
      headers: {
        "Content-Type": meta.mime,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cross-Origin-Resource-Policy": "same-origin",
      },
    });
  }

  private batch<T>(items: T[], resolve: (item: T) => Metadata | undefined) {
    if (items.length > 8) throw Error("Attach at most 8 images.");
    let bytes = 0;
    return items.map((item) => {
      const meta = resolve(item);
      if (!meta) throw Error("Unknown or expired image.");
      bytes += meta.bytes;
      if (bytes > 8 * mib) throw Error("Attachments exceed 8 MiB.");
      return meta;
    });
  }

  resolve(items?: unknown[]) {
    if (!items?.length) return;
    return this.batch(items, (item) => {
      const { url, name } = image.parse(item);
      const meta = this.lookup(url);
      return name === meta?.name ? meta : undefined;
    }).map(({ name, url, sha256 }) => ({
      name,
      url,
      sha256,
      path: "/" + url,
    }));
  }

  enable(host: RemoteHost) {
    host.readUploads = (paths) => {
      const files: Record<string, string> = {};
      const images = this.batch(paths, (path) => {
        if (!path.startsWith("/")) return;
        const meta = this.lookup(path.slice(1));
        return meta?.expires === null ? meta : undefined;
      });
      for (const meta of images) files["/" + meta.url] ??= this.read(meta).toString("base64");
      return files;
    };
  }

  // The history writer owns the transaction for all reference changes.
  bind(workspace: string, message: string, images?: MessageImage[]) {
    for (const { url } of this.resolve(images) ?? []) {
      this.sql.exec("UPDATE uploads SET expires=NULL WHERE url=? AND expires IS NOT NULL", url);
      this.sql.exec(
        "INSERT OR IGNORE INTO upload_refs(workspace,message,url) VALUES(?,?,?)",
        workspace,
        message,
        url,
      );
    }
  }

  cancel(workspace: string, message: string) {
    this.release(workspace, message);
  }

  delete(workspace: string) {
    this.release(workspace);
  }

  private release(workspace: string, message?: string) {
    const removed = this.sql
      .exec<{ url: string }>(
        "DELETE FROM upload_refs WHERE workspace=?" +
          (message === undefined ? "" : " AND message=?") +
          " RETURNING url",
        workspace,
        ...(message === undefined ? [] : [message]),
      )
      .toArray();
    for (const url of new Set(removed.map((r) => r.url)))
      this.sql.exec(
        "DELETE FROM uploads WHERE url=? AND NOT EXISTS(SELECT 1 FROM upload_refs WHERE url=?)",
        url,
        url,
      );
  }
}
