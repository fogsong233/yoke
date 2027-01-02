import { statePath } from "./config/storage";
import { TransferFailure } from "yoke-wire/protocol/failure";
import { projectNote } from "./project/local-files";
import { handleTransfer, transferBodyLimit, shareRequest } from "../core/transfer/http";
import type { BrowserPeers } from "../core/transport/browser-peers";
import { browserAccess } from "../core/transport/browser-access";
import { peerClientHeader, surfacePeerHeader } from "yoke-wire/transport/pool-signal";
import { DeviceUnavailable } from "yoke-wire/protocol/channel";
import { webAppFrameHeaders, webAppFramePath } from "yoke-wire/protocol/web-app-frame";
import type { Libraries } from "../core/libraries";
import { requestFile, etagMatches, parseRangeRequestHeader } from "../core/transfer/files";
import { installFiles } from "../core/login-brand";
import {
  PDF_RAW_LIMIT,
  RAW_LIMIT,
  RAW_TOO_LARGE,
  fileEtag,
  isPdfBytes,
  parseByteRange,
  type FileQuery,
} from "yoke-wire/protocol/files";
import type { RemoteHost } from "../core/remote";
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import type * as http from "http";
import * as path from "path";
import { pipeline } from "stream";
import { promisify } from "util";
import * as zlib from "zlib";
import type { Auth } from "./auth";
import { handleSettings } from "./settings";
import { NotRegularFile, readFileView, resolveFilePath } from "./repo/files";
import { changes, fileDiff, NotARepository } from "./repo/diff";
import { openInVSCode, VSCodeUnavailable } from "./repo/vscode";
import { boardRef, findBySuffix, resolveProjectPath } from "./project/paths";

// Where a project's board paths lead: its repository and its notes.
export interface ProjectPaths {
  root: string;
  notesDir: string;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".pdf": "application/pdf",
  ".bmp": "image/bmp",
};

const GZIP_EXTS = new Set([".js", ".mjs", ".css", ".html", ".json", ".svg", ".webmanifest"]);
const EXPOSED_RANGE_HEADERS =
  "Accept-Ranges, Content-Range, Content-Length, ETag, X-File-Size, X-File-Mtime";
const gzip = promisify(zlib.gzip);

// Everything that is not the WebSocket: login, the app bundle, uploads,
// file previews and layout debug snapshots.
export class HttpHandler {
  // Pre-compressed static assets (the JS bundle is ~600 KB raw; gzip is
  // roughly a quarter of that). Cached by path + mtime.
  private gzipCache = new Map<string, { mtimeMs: number; size: number; data: Promise<Buffer> }>();
  private cachedBuildId: string | null = null;

  constructor(
    private auth: Auth,
    private webDir: string,
    private uploadsDir: string,
    private baseDir: string,
    // A workspace's folder, for file paths relative to it.
    private cwdOf: (workspaceId: string) => string | undefined = () => undefined,
    // The base branch of the workspace's pull request, if it has one.
    private prBaseOf: (
      workspaceId: string,
    ) => string | null | undefined | Promise<string | null | undefined> = () => undefined,
    private projectOf: (projectId: string) => ProjectPaths | undefined = () => undefined,
    private openFile: (file: string, line: number | undefined) => Promise<void> = openInVSCode,
    // The notes of the project a workspace belongs to.
    private notesOf: (workspaceId: string) => string | undefined = () => undefined,
    private device?: (id: string, project: boolean) => RemoteHost | undefined,
    private settings?: (host: string | null, body?: unknown) => Promise<unknown>,
    private libraries?: () => Libraries | undefined,
    private cachedPrBaseOf: (workspaceId: string) => string | null | undefined = () => undefined,
    private peers?: BrowserPeers,
  ) {}

  private async transfer(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    if (req.method !== "POST") return json(res, 405, { error: "Use POST." });
    const { origin, host } = req.headers;
    if (
      !host ||
      (origin !== undefined && !["https://", "http://"].some((s) => origin === s + host)) ||
      (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")
    )
      return json(res, 403, { error: "Same-origin requests only." });
    if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
      return json(res, 415, { error: "Expected JSON." });
    const chunks: Buffer[] = [];
    let total = 0;
    let oversized = false;
    for await (const part of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
      total += part.length;
      if (total > transferBodyLimit) {
        oversized = true;
        break;
      }
      chunks.push(part);
    }
    if (oversized) {
      req.resume();
      return json(res, 413, { error: "Transfer request too large." });
    }
    const session = this.auth.transferSession(req);
    if (!session) return json(res, 401, { error: "Sign in again." });
    let access;
    try {
      access = browserAccess(session, req.headers[peerClientHeader.toLowerCase()]);
    } catch {
      return json(res, 400, { error: "Invalid peer page identifier" });
    }
    const raw = Buffer.concat(chunks);
    const response =
      url.pathname === "/api/peer" && this.peers
        ? await this.peers.handle(url, raw, access, req.headers[surfacePeerHeader.toLowerCase()])
        : await handleTransfer(url, raw, (id) => this.peers?.filesAt(id, access));
    json(res, response.status, response.body);
  }

  handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    void this.route(req, res);
  }

  private async route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      // Normalised before the auth check: "/icons/..%2findex.html" must not
      // count as a public icon.
      const pathname = path.posix.normalize(decodeURIComponent(url.pathname));

      if (this.auth.enabled) {
        if (pathname === "/login") {
          this.auth.handleLogin(req, res);
          return;
        }
        // Install metadata must be fetchable without a session: iOS reads the
        // manifest and icons when adding to the home screen.
        const publicAsset = installFiles.has(pathname) || pathname.startsWith("/icons/");
        if (!publicAsset && !this.auth.isAuthenticated(req)) {
          res.statusCode = 302;
          res.setHeader("Location", "login");
          res.end();
          return;
        }
      }

      if (pathname.startsWith("/api/library/") && (req.method === "GET" || req.method === "HEAD")) {
        const library = this.libraries?.();
        if (!library) return json(res, 404, { error: "Unknown device" });
        void library
          .picture(pathname)
          .then((item) => {
            if (!item) return json(res, 404, { error: "Unknown attachment" });
            res.writeHead(200, {
              "Content-Type": item.mime,
              "Cache-Control": "private, no-store",
              "X-Content-Type-Options": "nosniff",
              "Content-Security-Policy": "default-src 'none'; sandbox",
            });
            res.end(Buffer.from(item.base64, "base64"));
          })
          .catch(() => json(res, 503, { error: "Attachment unavailable" }));
        return;
      }
      if (pathname === "/api/transfer" || pathname === "/api/peer") {
        void this.transfer(req, res, url).catch(() => {
          if (!res.headersSent) json(res, 500, { error: "File transfer failed." });
        });
        return;
      }

      if (pathname === "/api/settings") {
        void handleSettings(
          req,
          res,
          this.baseDir,
          this.auth,
          this.settings ? (body) => this.settings!(url.searchParams.get("host"), body) : undefined,
        );
        return;
      }

      if (req.method === "POST" && pathname === "/debug/snapshot") {
        await this.handleSnapshot(req, res);
        return;
      }

      const isHead = req.method === "HEAD";
      if (
        (req.method === "GET" || (isHead && pathname === "/api/file/raw")) &&
        ["/api/file", "/api/file/raw", "/api/diff", "/api/diff/file"].includes(pathname)
      ) {
        const rangeHeader = typeof req.headers.range === "string" ? req.headers.range : undefined;
        const ifNoneMatch =
          typeof req.headers["if-none-match"] === "string"
            ? req.headers["if-none-match"]
            : undefined;
        if (shareRequest(url)) {
          const session = this.auth.transferSession(req);
          if (!session || !this.peers || req.headers["sec-fetch-site"] === "cross-site")
            return json(res, 403, { error: "Shared file unavailable." });
          res.setHeader("Cache-Control", "private, no-store");
          void this.peers
            .preview(url, session)
            .then((response) => {
              if (!("bytes" in response) || !response.bytes)
                return json(res, response.status, response.body);
              const bytes = response.bytes;
              const ext = path.win32.extname(response.name).toLowerCase();
              const validPdf = ext === ".pdf" && isPdfBytes(bytes);
              res.setHeader("Accept-Ranges", "bytes");
              res.setHeader("Access-Control-Expose-Headers", EXPOSED_RANGE_HEADERS);
              res.setHeader("X-File-Size", String(bytes.byteLength));
              if (validPdf) {
                const name = encodeURIComponent(
                  path.win32.basename(response.name) || "document.pdf",
                );
                res.setHeader("Content-Type", "application/pdf");
                res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${name}`);
                res.setHeader("Content-Security-Policy", "frame-ancestors 'self'");
              } else {
                const type = MIME[ext];
                res.setHeader(
                  "Content-Type",
                  type?.startsWith("image/") ? type : "application/octet-stream",
                );
                res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
              }
              res.setHeader("X-Content-Type-Options", "nosniff");
              if (isHead) {
                res.setHeader("Content-Length", String(bytes.byteLength));
                res.end();
                return;
              }
              if (rangeHeader) {
                const sliced = parseByteRange(rangeHeader, bytes.byteLength);
                if (sliced === "unsatisfiable") {
                  res.statusCode = 416;
                  res.setHeader("Content-Range", `bytes */${bytes.byteLength}`);
                  res.end();
                  return;
                }
                if (sliced) {
                  const chunk = bytes.subarray(sliced.start, sliced.end + 1);
                  res.statusCode = 206;
                  res.setHeader(
                    "Content-Range",
                    `bytes ${sliced.start}-${sliced.end}/${bytes.byteLength}`,
                  );
                  res.setHeader("Content-Length", String(chunk.byteLength));
                  res.end(chunk);
                  return;
                }
              }
              res.end(bytes);
            })
            .catch(() => json(res, 500, { error: "Shared file unavailable." }));
          return;
        }
        const project = url.searchParams.has("project") && !pathname.startsWith("/api/diff");
        const id = url.searchParams.get(project ? "project" : "ws") ?? "";
        const input = url.searchParams.get("path") ?? "";
        const library = this.libraries?.();
        const source = library?.resource(id, project);
        const cwd = (project ? this.projectOf(id)?.root : this.cwdOf(id)) ?? source?.cwd;
        if (cwd === "") {
          if (!project || pathname !== "/api/file" || !/^notes(\/|$)/.test(input))
            return json(res, 404, { error: "Unknown file location" });
          const read = async () =>
            source ? library?.note(id, input) : projectNote(this.baseDir, id, input);
          void read()
            .then((data) =>
              data
                ? json(res, 200, { ...data, ref: input })
                : json(res, 404, { error: "Unknown note" }),
            )
            .catch(() => json(res, 404, { error: "Note unavailable" }));
          return;
        }
        const remote = this.device?.(id, project);
        if (remote) {
          if (!cwd) return json(res, 404, { error: "Unknown workspace" });
          const rawRemote = pathname === "/api/file/raw";
          const parsedRange = rawRemote ? parseRangeRequestHeader(rangeHeader) : null;
          const request: FileQuery = {
            cwd,
            project,
            op: pathname,
            query: Object.fromEntries(url.searchParams),
            ...(pathname === "/api/diff" && {
              base: source ? source.base : this.cachedPrBaseOf(id),
            }),
            ...(rawRemote && isHead && { head: true }),
            ...(rawRemote && !isHead && parsedRange?.kind === "range"
              ? { range: { start: parsedRange.start, end: parsedRange.end } }
              : {}),
            ...(rawRemote && !isHead && parsedRange?.kind === "suffix" ? { head: true } : {}),
          };
          const ref = input.trim().replaceAll("\\", "/");
          const projectId = source?.projectId;
          if (library && projectId && /^notes(\/|$)/.test(ref) && pathname === "/api/file") {
            const read = async () => {
              if (!project && remote.connected) {
                const file = await remote.request<{ missing?: boolean }>("file", request);
                if (!file.missing) return file;
              }
              const data = await library.note(projectId, ref);
              return data && { ...data, ref };
            };
            void read()
              .then((data) =>
                data ? json(res, 200, data) : json(res, 404, { error: "Unknown note" }),
              )
              .catch(() => json(res, 503, { error: "Note unavailable" }));
            return;
          }
          const notes = project ? this.projectOf(id)?.notesDir : this.notesOf(id);
          void (async () => {
            let found = await this.remoteFile(remote, request, notes);
            if (
              !("error" in found) &&
              !("note" in found) &&
              rawRemote &&
              !isHead &&
              parsedRange?.kind === "suffix" &&
              found.body.head &&
              found.body.size !== undefined
            ) {
              const sliced = parseByteRange(rangeHeader, found.body.size);
              if (sliced === "unsatisfiable") {
                res.statusCode = 416;
                res.setHeader("Accept-Ranges", "bytes");
                res.setHeader("Content-Range", `bytes */${found.body.size}`);
                res.setHeader("Access-Control-Expose-Headers", EXPOSED_RANGE_HEADERS);
                res.end();
                return;
              }
              if (sliced) {
                found = await this.remoteFile(
                  remote,
                  { ...request, head: undefined, range: sliced },
                  notes,
                );
              }
            }
            if ("error" in found) return json(res, 404, found);
            if ("note" in found)
              return this.sendFile(
                found.note,
                pathname.endsWith("/raw"),
                res,
                undefined,
                found.ref,
                { isHead, rangeHeader, ifNoneMatch },
              );
            const { body } = found;
            const resolvedName = found.ref ?? input;
            res.setHeader("Cache-Control", "no-store");
            if (!pathname.endsWith("/raw")) return json(res, 200, body);
            const ext = path.win32.extname(resolvedName).toLowerCase();
            res.setHeader("Accept-Ranges", "bytes");
            res.setHeader("Access-Control-Expose-Headers", EXPOSED_RANGE_HEADERS);
            res.setHeader("X-Content-Type-Options", "nosniff");
            if (body.etag) res.setHeader("ETag", body.etag);
            if (body.size !== undefined) res.setHeader("X-File-Size", String(body.size));
            if (body.mtimeMs !== undefined) res.setHeader("X-File-Mtime", String(body.mtimeMs));
            const setRawType = (validPdf: boolean) => {
              if (validPdf) {
                const name = encodeURIComponent(
                  path.win32.basename(resolvedName) || "document.pdf",
                );
                res.setHeader("Content-Type", "application/pdf");
                res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${name}`);
                res.setHeader("Content-Security-Policy", "frame-ancestors 'self'");
              } else {
                res.setHeader(
                  "Content-Type",
                  ext === ".pdf"
                    ? "application/octet-stream"
                    : (MIME[ext] ?? "application/octet-stream"),
                );
                res.setHeader("Content-Security-Policy", "sandbox");
              }
            };
            if (etagMatches(ifNoneMatch, body.etag)) {
              res.statusCode = 304;
              res.end();
              return;
            }
            if (body.rangeUnsatisfiable && body.size !== undefined) {
              res.statusCode = 416;
              res.setHeader("Content-Range", `bytes */${body.size}`);
              res.end();
              return;
            }
            if (body.head && body.size !== undefined) {
              setRawType(Boolean(body.isPdf));
              res.setHeader("Content-Length", String(body.size));
              res.end();
              return;
            }
            const rawBytes = Buffer.from(body.raw ?? "", "base64");
            if (body.start !== undefined && body.end !== undefined && body.size !== undefined) {
              setRawType(Boolean(body.isPdf));
              res.statusCode = 206;
              res.setHeader("Content-Range", `bytes ${body.start}-${body.end}/${body.size}`);
              res.setHeader("Content-Length", String(rawBytes.byteLength));
              res.end(rawBytes);
              return;
            }
            const validPdf = ext === ".pdf" && isPdfBytes(rawBytes);
            setRawType(validPdf);
            if (!body.size) res.setHeader("X-File-Size", String(rawBytes.byteLength));
            if (isHead) {
              res.setHeader("Content-Length", String(rawBytes.byteLength));
              res.end();
              return;
            }
            if (rangeHeader) {
              const sliced = parseByteRange(rangeHeader, rawBytes.byteLength);
              if (sliced === "unsatisfiable") {
                res.statusCode = 416;
                res.setHeader("Content-Range", `bytes */${rawBytes.byteLength}`);
                res.end();
                return;
              }
              if (sliced) {
                const chunk = rawBytes.subarray(sliced.start, sliced.end + 1);
                res.statusCode = 206;
                res.setHeader(
                  "Content-Range",
                  `bytes ${sliced.start}-${sliced.end}/${rawBytes.byteLength}`,
                );
                res.setHeader("Content-Length", String(chunk.byteLength));
                res.end(chunk);
                return;
              }
            }
            res.end(rawBytes);
          })().catch((e: unknown) => {
            if (e instanceof DeviceUnavailable) return json(res, e.status, { error: e.message });
            if (e instanceof TransferFailure && e.code === "raw_too_large")
              return json(res, 413, { code: e.code, error: e.message });
            return json(res, remote.connected ? 404 : 503, {
              error: remote.connected ? "File unavailable" : "Device offline",
            });
          });
          return;
        }
      }
      if (
        (req.method === "GET" || (isHead && pathname === "/api/file/raw")) &&
        (pathname === "/api/file" || pathname === "/api/file/raw")
      ) {
        this.handleFile(url, pathname === "/api/file/raw", res, {
          isHead,
          rangeHeader: typeof req.headers.range === "string" ? req.headers.range : undefined,
          ifNoneMatch:
            typeof req.headers["if-none-match"] === "string"
              ? req.headers["if-none-match"]
              : undefined,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/open") {
        this.handleOpen(req, res);
        return;
      }

      if (req.method === "GET" && (pathname === "/api/diff" || pathname === "/api/diff/file")) {
        this.handleDiff(url, pathname === "/api/diff/file", res);
        return;
      }

      if (req.method === "POST" && pathname === "/upload") {
        await this.handleUpload(req, res);
        return;
      }

      if (pathname.startsWith("/uploads/")) {
        const target = path.normalize(
          path.join(this.uploadsDir, pathname.slice("/uploads/".length)),
        );
        if (!target.startsWith(this.uploadsDir + path.sep) && target !== this.uploadsDir) {
          res.statusCode = 403;
          res.end("Forbidden");
          return;
        }
        if (
          path.basename(target).toLowerCase().startsWith(".partial-") ||
          !fs.statSync(target, { throwIfNoEntry: false })?.isFile()
        ) {
          res.statusCode = 404;
          res.end("Not found");
          return;
        }
        const ext = path.extname(target);
        res.setHeader("Content-Type", MIME[ext] ?? "application/octet-stream");
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        // Uploaded .html/.svg would otherwise run script on the app's origin.
        res.setHeader("Content-Security-Policy", "sandbox");
        res.setHeader("X-Content-Type-Options", "nosniff");
        pipeline(fs.createReadStream(target), res, () => {});
        return;
      }

      let filePath = pathname;
      if (filePath === "/") filePath = "/index.html";
      const target = path.normalize(path.join(this.webDir, filePath));
      if (!target.startsWith(this.webDir + path.sep) && target !== this.webDir) {
        res.statusCode = 403;
        res.end("Forbidden");
        return;
      }
      const stat = await fs.promises.stat(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      });
      if (!stat?.isFile()) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      const ext = path.extname(target);
      const encoding = assetEncoding(req.headers["accept-encoding"], GZIP_EXTS.has(ext));
      res.setHeader("Vary", "Accept-Encoding");
      if (!encoding) {
        res.statusCode = 406;
        res.end();
        return;
      }
      res.setHeader("Content-Type", MIME[ext] ?? "application/octet-stream");
      // Everything under assets/ is content-hashed by Vite (JS, CSS, fonts).
      if (pathname === webAppFramePath) {
        for (const [name, value] of Object.entries(webAppFrameHeaders)) res.setHeader(name, value);
      } else if (pathname.startsWith("/assets/")) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else if (
        pathname.startsWith("/avatars/") ||
        pathname.startsWith("/icons/") ||
        pathname.startsWith("/file-icons/")
      ) {
        // Not content-hashed, so not immutable; a day spares the home-screen
        // app a re-download on every cold start.
        res.setHeader("Cache-Control", "public, max-age=86400");
      }
      if (encoding === "gzip") {
        const gz = await this.gzipped(target, stat);
        res.setHeader("Content-Encoding", "gzip");
        res.end(gz);
        return;
      }
      pipeline(fs.createReadStream(target), res, () => {});
    } catch (e) {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      req.resume();
      res.removeHeader("Cache-Control");
      res.statusCode = 500;
      res.end(String(e));
    }
  }

  // Identifies the served bundle; a client that reconnects and sees a
  // different id reloads itself (home-screen apps never reload on their own).
  buildId(): string {
    if (this.cachedBuildId) return this.cachedBuildId;
    try {
      const html = fs.readFileSync(path.join(this.webDir, "index.html"), "utf-8");
      this.cachedBuildId = crypto.createHash("sha1").update(html).digest("hex").slice(0, 12);
    } catch {
      this.cachedBuildId = String(process.pid);
    }
    return this.cachedBuildId;
  }

  // File preview: a view (listing, text, or what kind of file it is) as JSON,
  // or the raw bytes for images and downloads. Relative paths are resolved
  // against the workspace directory.
  // With a project instead of a workspace, the path is one its board wrote,
  // and only its notes and repository are read.
  private async remoteFile(remote: RemoteHost, request: FileQuery, notes?: string) {
    const { project, op, query } = request;
    const input = query.path ?? "";
    const ref = input.trim().replaceAll("\\", "/");
    const shared = notes && /^notes(\/|$)/.test(ref) && !op.startsWith("/api/diff");
    const note = (dir: string) => {
      const abs = resolveProjectPath(ref, dir, dir);
      if (!abs) throw Error("Outside notes");
      return { note: abs, ref };
    };
    if (project && shared) return note(notes);
    const body = await requestFile(remote, request);
    if (!body.missing) return { body };
    if (shared && !project) return note(notes);
    const local = notes ? await findBySuffix(input, undefined, notes) : [];
    const candidates = [...new Set([...(body.candidates ?? []), ...local.map((m) => m.ref)])].sort(
      (a, b) => a.localeCompare(b),
    );
    if (candidates.length === 1) {
      if (local.length) return { note: local[0].abs, ref: local[0].ref };
      const exact = await requestFile(remote, {
        ...request,
        query: { ...query, path: candidates[0] },
      });
      if (!exact.missing) return { body: exact, ref: candidates[0] };
    }
    return {
      error: "No such file or directory",
      ...(candidates.length > 1 && { candidates: candidates.slice(0, 20) }),
    };
  }

  private handleFile(
    url: URL,
    raw: boolean,
    res: http.ServerResponse,
    opts?: { isHead?: boolean; rangeHeader?: string; ifNoneMatch?: string },
  ): void {
    const input = url.searchParams.get("path") ?? "";
    const project = url.searchParams.get("project");
    if (project === null) {
      this.workspaceFile(url.searchParams.get("ws") ?? "", input).then(
        (found) => this.sendFile(found.abs, raw, res, found.candidates, found.ref, opts),
        (e: unknown) => json(res, 500, { error: e instanceof Error ? e.message : String(e) }),
      );
      return;
    }
    this.projectPath(project, input).then(
      (found) =>
        "status" in found
          ? json(res, found.status, { error: found.error })
          : this.sendFile(found.abs, raw, res, found.candidates, found.ref, opts),
      (e: unknown) => json(res, 500, { error: e instanceof Error ? e.message : String(e) }),
    );
  }

  private async workspaceFile(
    ws: string,
    input: string,
  ): Promise<{ abs: string; ref?: string; candidates?: string[] }> {
    const found = this.workspacePath(ws, input);
    if (fs.existsSync(found.abs)) return found;
    const cwd = this.cwdOf(ws);
    if (!cwd) return found;
    const matches = await findBySuffix(input, cwd, this.notesOf(ws));
    if (matches.length === 1) return { abs: matches[0].abs, ref: matches[0].ref };
    return matches.length > 1
      ? { ...found, candidates: matches.slice(0, 20).map((m) => m.ref) }
      : found;
  }

  // Sessions of a project write notes/... for its notes, as its board does;
  // a file at that path in the workspace's own folder comes first. A note
  // comes with `ref`, its notes/... path, for the notes/... links in it.
  private workspacePath(ws: string, input: string): { abs: string; ref?: string } {
    const own = resolveFilePath(this.cwdOf(ws) ?? os.homedir(), input || ".");
    const notes = this.notesOf(ws);
    if (!notes) return { abs: own };
    const p = input.trim().replaceAll(path.sep, "/");
    const abs =
      /^notes(\/|$)/.test(p) && !fs.existsSync(own)
        ? path.resolve(notes, p.slice("notes".length).replace(/^\/+/, "") || ".")
        : own;
    const rel = path.relative(notes, abs).replaceAll(path.sep, "/");
    if (rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) return { abs };
    return { abs, ref: rel ? `notes/${rel}` : "notes" };
  }

  // For a project's board: `ref`, the path as it writes it (the one found
  // for a shorthand), and `candidates`, what a path not there may mean.
  private sendFile(
    abs: string,
    raw: boolean,
    res: http.ServerResponse,
    candidates?: string[],
    ref?: string,
    opts?: { isHead?: boolean; rangeHeader?: string; ifNoneMatch?: string },
  ): void {
    const fail = (e: unknown) => {
      const code = (e as NodeJS.ErrnoException).code;
      const [status, error] =
        e instanceof NotRegularFile
          ? [400, e.message]
          : code === "ENOENT" || code === "ENOTDIR"
            ? [404, "No such file or directory"]
            : code === "ENAMETOOLONG" || code === "ELOOP"
              ? [400, "Not a path that can be opened"]
              : code === "EACCES" || code === "EPERM"
                ? [403, "Permission denied"]
                : [500, e instanceof Error ? e.message : String(e)];
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(
        JSON.stringify({ error, path: abs, ...(status === 404 && candidates && { candidates }) }),
      );
    };
    if (raw) {
      this.sendRaw(abs, res, fail, opts);
      return;
    }
    readFileView(abs).then((view) => {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(JSON.stringify(ref === undefined ? view : { ...view, ref }));
    }, fail);
  }

  private async projectPath(
    projectId: string,
    input: string,
  ): Promise<
    { abs: string; ref: string; candidates?: string[] } | { status: number; error: string }
  > {
    const paths = this.projectOf(projectId);
    if (!paths?.root) return { status: 404, error: "No such project" };
    if (input.length > 4096) return { status: 400, error: "Not a path that can be opened" };
    const abs = resolveProjectPath(input || ".", paths.root, paths.notesDir);
    if (!abs) return { status: 403, error: "Outside the project's repository and notes" };
    const ref = (p: string) => boardRef(p, paths.root, paths.notesDir);
    if (fs.existsSync(abs)) return { abs, ref: ref(abs) };
    const found = await findBySuffix(input, paths.root, paths.notesDir);
    if (found.length === 1) return { abs: found[0].abs, ref: found[0].ref };
    return {
      abs,
      ref: ref(abs),
      ...(found.length > 0 && { candidates: found.slice(0, 20).map((f) => f.ref) }),
    };
  }

  // A file of a project's board opened in the user's VS Code. JSON only, so
  // another site's form cannot post it.
  private handleOpen(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) {
      return json(res, 415, { error: "Send JSON" });
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= 64 * 1024) chunks.push(c);
    });
    req.on("end", () => {
      if (size > 64 * 1024) return json(res, 413, { error: "Too large" });
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString());
      } catch {
        return json(res, 400, { error: "Not JSON" });
      }
      const { project, path: input, line } = (body ?? {}) as Record<string, unknown>;
      if (typeof project !== "string" || typeof input !== "string") {
        return json(res, 400, { error: "Give the project and the path" });
      }
      this.open(project, input, typeof line === "number" && line > 0 ? line : undefined).then(
        ([status, reply]) => json(res, status, reply),
        (e: unknown) => json(res, 500, { error: e instanceof Error ? e.message : String(e) }),
      );
    });
  }

  // Only an existing file: VS Code opens a folder as a new window, and a
  // missing file as an empty editor that saving would create.
  private async open(project: string, input: string, line: number | undefined) {
    const remote = this.device?.(project, true);
    if (remote) {
      const paths = this.projectOf(project);
      const cwd = paths?.root ?? this.libraries?.()?.resource(project, true)?.cwd;
      if (!cwd) return [404, { error: "Unknown project" }] as const;
      const found = await this.remoteFile(
        remote,
        { cwd, project: true, op: "/api/open", query: { path: input }, line },
        paths?.notesDir,
      );
      if ("note" in found) return [400, { error: "Shared notes are on the center" }] as const;
      if ("error" in found) return [404, found] as const;
      return [200, found.body] as const;
    }
    const found = await this.projectPath(project, input);
    if ("status" in found) return [found.status, { error: found.error }] as const;
    const stat = await fs.promises.stat(found.abs).catch(() => null);
    if (!stat) return [404, { error: "No such file or directory" }] as const;
    if (!stat.isFile()) return [400, { error: "Not a file" }] as const;
    try {
      await this.openFile(found.abs, line);
      return [200, { opened: found.abs }] as const;
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      return [e instanceof VSCodeUnavailable ? 503 : 500, { error }] as const;
    }
  }

  // The changes of the repository holding `dir` (the workspace's folder by
  // default) against its base branch, or one file's diff.
  private handleDiff(url: URL, one: boolean, res: http.ServerResponse): void {
    const ws = url.searchParams.get("ws") ?? "";
    const cwd = this.cwdOf(ws) ?? os.homedir();
    const dir = resolveFilePath(cwd, url.searchParams.get("dir") || ".");
    const reply = (status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(JSON.stringify(body));
    };
    const q = (k: string) => url.searchParams.get(k) ?? "";
    const work = one
      ? fileDiff(
          dir,
          {
            path: q("path"),
            ...(q("old") && { oldPath: q("old") }),
            untracked: q("untracked") === "1",
          },
          q("against"),
        )
      : Promise.resolve(dir === cwd ? this.prBaseOf(ws) : null).then((base) => changes(dir, base));
    work.then(
      (body) => reply(200, body),
      (e: unknown) =>
        reply(e instanceof NotARepository ? 404 : 400, {
          error: e instanceof Error ? e.message : String(e),
        }),
    );
  }

  // Headers go out only once the file is open, so an unreadable file is
  // still an error response; a cancelled download closes the file.
  private sendRaw(
    abs: string,
    res: http.ServerResponse,
    fail: (e: unknown) => void,
    opts?: { isHead?: boolean; rangeHeader?: string; ifNoneMatch?: string },
  ): void {
    fs.promises.stat(abs).then(async (stat) => {
      if (!stat.isFile()) return fail(new NotRegularFile());
      const isHead = Boolean(opts?.isHead);
      const rangeHeader = opts?.rangeHeader;
      const mtimeMs = Math.trunc(stat.mtimeMs);
      const etag = fileEtag(stat.size, mtimeMs);
      if (etagMatches(opts?.ifNoneMatch, etag)) {
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("ETag", etag);
        res.setHeader("X-File-Size", String(stat.size));
        res.setHeader("X-File-Mtime", String(mtimeMs));
        res.setHeader("Access-Control-Expose-Headers", EXPOSED_RANGE_HEADERS);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "no-store");
        res.statusCode = 304;
        res.end();
        return;
      }
      const maxLimit = isHead || rangeHeader ? PDF_RAW_LIMIT : RAW_LIMIT;
      if (isHead || rangeHeader ? stat.size > maxLimit : stat.size >= maxLimit)
        return json(res, 413, { code: "raw_too_large", error: RAW_TOO_LARGE });
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("ETag", etag);
      res.setHeader("X-File-Size", String(stat.size));
      res.setHeader("X-File-Mtime", String(mtimeMs));
      res.setHeader("Access-Control-Expose-Headers", EXPOSED_RANGE_HEADERS);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "no-store");
      const ext = path.extname(abs).toLowerCase();
      const validPdf =
        ext === ".pdf" &&
        (await fs.promises
          .open(abs, "r")
          .then(async (fh) => {
            try {
              const head = Buffer.alloc(Math.min(stat.size, 1024));
              const { bytesRead } = await fh.read(head, 0, head.length, 0);
              return isPdfBytes(head.subarray(0, bytesRead));
            } finally {
              await fh.close();
            }
          })
          .catch(() => false));
      const setTypeHeaders = () => {
        if (validPdf) {
          res.setHeader("Content-Type", "application/pdf");
          res.setHeader("Content-Security-Policy", "frame-ancestors 'self'");
        } else {
          res.setHeader(
            "Content-Type",
            ext === ".pdf" ? "application/octet-stream" : (MIME[ext] ?? "application/octet-stream"),
          );
          // A previewed .html/.svg must not run script on the app's origin; a
          // sandboxed PDF would not render at all.
          res.setHeader("Content-Security-Policy", "sandbox");
        }
        const name = encodeURIComponent(path.basename(abs));
        res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${name}`);
      };
      if (isHead) {
        setTypeHeaders();
        res.setHeader("Content-Length", String(stat.size));
        res.end();
        return;
      }
      const sliced = rangeHeader ? parseByteRange(rangeHeader, stat.size) : null;
      if (sliced === "unsatisfiable") {
        res.statusCode = 416;
        res.setHeader("Content-Range", `bytes */${stat.size}`);
        res.end();
        return;
      }
      const start = sliced ? sliced.start : 0;
      const end = sliced ? sliced.end : Math.max(0, stat.size - 1);
      const stream =
        stat.size === 0
          ? fs.createReadStream(abs, { start: 0, end: 0 })
          : fs.createReadStream(abs, { start, end });
      stream.once("error", (e) => {
        if (!res.headersSent) fail(e);
      });
      stream.once("open", () => {
        setTypeHeaders();
        if (sliced) {
          res.statusCode = 206;
          res.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
          res.setHeader("Content-Length", String(end - start + 1));
        }
        pipeline(stream, res, () => {});
      });
    }, fail);
  }

  private async handleUpload(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const rawName = (req.headers["x-filename"] as string) || "image.jpg";
    const suffix = path.extname(rawName).slice(1).toLowerCase();
    const mime = req.headers["content-type"]?.split(";")[0].trim().toLowerCase();
    const ext = /^[a-z0-9]{1,8}$/.test(suffix)
      ? "." + suffix
      : (Object.keys(MIME).find((ext) => MIME[ext].split(";")[0] === mime) ?? ".jpg");
    const filename = `${Date.now()}-${crypto.randomBytes(8).toString("hex")}${ext}`;
    const size = await saveBody(req, res, path.join(this.uploadsDir, filename), 50 * 1024 * 1024);
    if (size === undefined) return;
    console.log(`[upload] saved ${rawName} → ${filename} (${size} bytes)`);
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.end(JSON.stringify({ url: `uploads/${filename}`, name: rawName }));
  }

  // Layout debug snapshots from the webview (see debugSnapshot.ts) land in
  // .yoke/debug/ so they can be inspected with the repo tools.
  private async handleSnapshot(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const dir = statePath(this.baseDir, "debug");
    await fs.promises.mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join(dir, `snapshot-${stamp}-${crypto.randomUUID()}.json`);
    const size = await saveBody(req, res, file, 8 * 1024 * 1024);
    if (size === undefined) return;
    const rel = path.relative(this.baseDir, file).replaceAll(path.sep, "/");
    console.log(`[debug] snapshot saved ${rel} (${size} bytes)`);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ path: rel }));
  }

  private gzipped(file: string, { mtimeMs, size }: fs.Stats): Promise<Buffer> {
    const cached = this.gzipCache.get(file);
    if (cached?.mtimeMs === mtimeMs && cached.size === size) return cached.data;
    const data = fs.promises
      .readFile(file)
      .then((buffer) => gzip(buffer, { level: 6 }))
      .catch((error: unknown) => {
        if (this.gzipCache.get(file)?.data === data) this.gzipCache.delete(file);
        throw error;
      });
    this.gzipCache.set(file, { mtimeMs, size, data });
    return data;
  }
}

function assetEncoding(
  header: string | undefined,
  compressible: boolean,
): "gzip" | "identity" | null {
  const weights = new Map<string, number>();
  for (const item of (header ?? "").toLowerCase().split(",")) {
    const [coding, ...params] = item.split(";").map((part) => part.trim());
    if (!coding) continue;
    const quality = /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(params.join(";"));
    weights.set(coding, params.length === 0 ? 1 : Number(quality?.[1] ?? 0));
  }
  const wildcard = weights.get("*");
  const gzip = weights.get("gzip") ?? wildcard ?? 0;
  const identity = weights.get("identity");
  if (compressible && gzip > 0 && gzip >= (identity ?? 0)) return "gzip";
  if (identity === 0 || (identity === undefined && wildcard === 0)) return null;
  return "identity";
}

async function saveBody(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  file: string,
  limit: number,
): Promise<number | undefined> {
  const temp = path.join(path.dirname(file), `.partial-${crypto.randomUUID()}`);
  const handle = await fs.promises.open(temp, "wx", 0o600);
  let size = 0;
  let published = false;
  try {
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > limit) break;
        await handle.writeFile(chunk);
      }
    } finally {
      await handle.close();
    }
    if (size <= limit && req.complete && !res.destroyed) {
      await fs.promises.rename(temp, file);
      published = true;
      return size;
    }
  } finally {
    if (!published) await fs.promises.rm(temp, { force: true });
  }
  if (size > limit && !res.destroyed) {
    req.resume();
    res.statusCode = 413;
    res.end();
  }
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}
