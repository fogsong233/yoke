import { TransferFailure } from "yoke-wire/protocol/failure";
import path from "node:path";
import { z } from "zod";
import type {
  Request as WorkerRequest,
  Response as WorkerResponse,
  Response as ResponseClass,
} from "@cloudflare/workers-types";
import { handleTransfer, transferBodyLimit, shareRequest } from "../core/transfer/http";
import type { BrowserPeers } from "../core/transport/browser-peers";
import { browserAccess, type BrowserSession } from "../core/transport/browser-access";
import { peerClientHeader, surfacePeerHeader } from "yoke-wire/transport/pool-signal";
import { DeviceUnavailable } from "yoke-wire/protocol/channel";
import type { RemoteHost } from "../core/remote";
import { requestFile, etagMatches, parseRangeRequestHeader } from "../core/transfer/files";
import { isPdfBytes, parseByteRange, type FileQuery } from "yoke-wire/protocol/files";
import { isValidNodeId } from "./auth";

declare const Response: typeof ResponseClass;

export interface RegisteredNodeEntry {
  id: string;
  label: string | null;
  source: "secret" | "dynamic";
  createdAt: number | null;
  connected: boolean;
}

export interface RegisteredNodesApi {
  list(): RegisteredNodeEntry[];
  register(
    id: string,
    label: string | null,
  ):
    | { ok: true; node: { id: string; label: string | null; token: string; createdAt: number } }
    | { ok: false; status: number; error: string };
  revoke(id: string): { ok: true } | { ok: false; status: number; error: string };
}

interface Resources {
  hosts: Map<string, RemoteHost>;
  resource(
    id: string,
    project: boolean,
  ): { cwd: string; hostId: string; projectId?: string; base?: string | null } | undefined;
  note(id: string, path: string): object | null | Promise<object | null>;
}

const noCache = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const exposedRangeHeaders =
  "Accept-Ranges, Content-Range, Content-Length, ETag, X-File-Size, X-File-Mtime";
const contentTypes: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
};

export function binary(
  bytes: Uint8Array,
  name: string,
  opts?: {
    isHead?: boolean;
    rangeHeader?: string | null;
    ifNoneMatch?: string | null;
    etag?: string;
    size?: number;
    mtimeMs?: number;
    start?: number;
    end?: number;
    isPdf?: boolean;
  },
) {
  const ext = path.win32.extname(name).toLowerCase();
  const totalSize = opts?.size ?? bytes.byteLength;
  const baseHeaders: Record<string, string> = {
    ...noCache,
    "Accept-Ranges": "bytes",
    "Access-Control-Expose-Headers": exposedRangeHeaders,
    "X-File-Size": String(totalSize),
    ...(opts?.etag ? { ETag: opts.etag } : {}),
    ...(opts?.mtimeMs !== undefined ? { "X-File-Mtime": String(opts.mtimeMs) } : {}),
  };
  if (etagMatches(opts?.ifNoneMatch, opts?.etag)) {
    return new Response(null, { status: 304, headers: baseHeaders });
  }
  const validPdf = ext === ".pdf" && (opts?.isPdf ?? isPdfBytes(bytes));
  const typeHeaders: Record<string, string> = validPdf
    ? {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(path.win32.basename(name) || "document.pdf")}`,
        // A sandboxed PDF cannot render in Chromium/Firefox; magic-byte check + nosniff
        // prevents HTML masquerading as PDF while frame-ancestors blocks clickjacking.
        "Content-Security-Policy": "frame-ancestors 'self'",
      }
    : {
        "Content-Type": contentTypes[ext] ?? "application/octet-stream",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      };
  if (opts?.isHead) {
    return new Response(null, {
      status: 200,
      headers: { ...baseHeaders, ...typeHeaders, "Content-Length": String(totalSize) },
    });
  }
  if (opts?.start !== undefined && opts?.end !== undefined && opts?.size !== undefined) {
    return new Response(bytes, {
      status: 206,
      headers: {
        ...baseHeaders,
        ...typeHeaders,
        "Content-Range": `bytes ${opts.start}-${opts.end}/${opts.size}`,
        "Content-Length": String(bytes.byteLength),
      },
    });
  }
  if (opts?.rangeHeader) {
    const sliced = parseByteRange(opts.rangeHeader, bytes.byteLength);
    if (sliced === "unsatisfiable") {
      return new Response(null, {
        status: 416,
        headers: { ...baseHeaders, "Content-Range": `bytes */${bytes.byteLength}` },
      });
    }
    if (sliced) {
      const chunk = bytes.subarray(sliced.start, sliced.end + 1);
      return new Response(chunk, {
        status: 206,
        headers: {
          ...baseHeaders,
          ...typeHeaders,
          "Content-Range": `bytes ${sliced.start}-${sliced.end}/${bytes.byteLength}`,
          "Content-Length": String(chunk.byteLength),
        },
      });
    }
  }
  return new Response(bytes, {
    headers: { ...baseHeaders, ...typeHeaders },
  });
}
export function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: noCache });
}

export async function limitedBody(req: WorkerRequest, limit: number, drain = 0) {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (!req.body || declared > limit + drain) return;
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    const chunk: unknown = part.value;
    if (!(chunk instanceof Uint8Array)) return;
    length += chunk.byteLength;
    if (length > limit + drain) {
      await reader.cancel();
      return;
    }
    if (length <= limit && declared <= limit) parts.push(chunk);
  }
  if (length > limit || declared > limit) return;
  return Buffer.concat(parts);
}
function device(panel: Resources, id: string) {
  const host = panel.hosts.get(id);
  if (!host?.connected) throw new DeviceUnavailable(503);
  return host;
}

async function settings(req: WorkerRequest, url: URL, panel: Resources) {
  if (req.headers.get("x-agent-team") !== "settings")
    return json({ error: "Same-origin requests only." }, 403);
  const id = url.searchParams.get("host");
  if (!id)
    return req.method === "GET"
      ? json({ version: "managed", groups: [] })
      : json({ error: "Manage center credentials through Cloudflare." }, 403);
  const host = device(panel, id);
  let body: unknown;
  if (req.method === "PATCH") {
    if (req.headers.get("content-type") !== "application/json")
      return json({ error: "Expected JSON." }, 415);
    const raw = await limitedBody(req, 65536);
    if (!raw) return json({ error: "Settings update too large." }, 413);
    try {
      body = JSON.parse(raw.toString()) as unknown;
    } catch {
      return json({ error: "Invalid settings." }, 400);
    }
  }
  try {
    const result = await host.request("settings", { body });
    const failure = harnessSettingsFailure.safeParse(result);
    if (failure.success)
      return json(
        { error: "Could not update Harness settings." },
        harnessErrorStatus[failure.data.harnessError],
      );
    return json(result);
  } catch (e) {
    if (e instanceof DeviceUnavailable) throw e;
    return json({ error: "Could not update device settings. Reload to check for changes." }, 400);
  }
}

const editorRequest = z.object({
  project: z.string().min(1).max(4096),
  path: z.string().min(1).max(4096),
  line: z.int().positive().optional(),
});

async function openEditor(request: WorkerRequest, panel: Resources) {
  if (request.method !== "POST") return json({ error: "Use POST." }, 405);
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
    return json({ error: "Expected JSON." }, 415);
  const raw = await limitedBody(request, 65536);
  if (!raw) return json({ error: "Request too large." }, 413);
  let input: z.infer<typeof editorRequest>;
  try {
    input = editorRequest.parse(JSON.parse(raw.toString()));
  } catch {
    return json({ error: "Invalid project or file." }, 400);
  }
  const location = panel.resource(input.project, true);
  if (!location || !location.cwd) return json({ error: "Unknown project" }, 404);
  if (/^notes(\/|$)/.test(input.path.trim().replaceAll("\\", "/")))
    return json({ error: "Shared notes are on the center." }, 400);
  const host = device(panel, location.hostId);
  const open = (path: string) =>
    host.request<{ missing?: boolean; candidates?: string[]; opened?: string }>("file", {
      op: "/api/open",
      project: true,
      cwd: location.cwd,
      query: { path },
      line: input.line,
    } satisfies FileQuery);
  let result = await open(input.path);
  if (result.missing && result.candidates?.length === 1) {
    const current = panel.resource(input.project, true);
    if (current?.hostId !== host.id || current.cwd !== location.cwd)
      return json({ error: "Project changed." }, 409);
    result = await open(result.candidates[0]);
  }
  if (result.missing) return json({ error: "File not found", candidates: result.candidates }, 404);
  if (!result.opened) return json({ error: "Editor unavailable." }, 502);
  return json({ opened: result.opened });
}

const registerNodeRequest = z.object({
  id: z.string(),
  label: z.string().max(128).nullable().optional(),
});

async function handleRegisteredNodes(
  request: WorkerRequest,
  url: URL,
  nodes: RegisteredNodesApi,
): Promise<WorkerResponse> {
  if (url.pathname === "/api/registered-nodes") {
    if (request.method === "HEAD")
      return new Response(null, {
        status: 200,
        headers: { ...noCache, "Content-Type": "application/json" },
      });
    if (request.method === "GET") return json({ supported: true, nodes: nodes.list() });
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    if (
      request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json"
    )
      return json({ error: "Expected JSON." }, 415);
    const raw = await limitedBody(request, 8192);
    if (!raw) return json({ error: "Request too large." }, 413);
    let input: z.infer<typeof registerNodeRequest>;
    try {
      input = registerNodeRequest.parse(JSON.parse(raw.toString()));
    } catch {
      return json({ error: "Invalid device registration." }, 400);
    }
    if (!isValidNodeId(input.id)) return json({ error: "Invalid device ID." }, 400);
    const label = input.label?.trim() || null;
    const result = nodes.register(input.id, label);
    if (!result.ok) return json({ error: result.error }, result.status);
    return json(result.node, 201);
  }
  if (request.method !== "DELETE") return json({ error: "Use DELETE." }, 405);
  const segment = url.pathname.slice("/api/registered-nodes/".length);
  if (!segment || segment.includes("/")) return json({ error: "Invalid device ID." }, 400);
  let id: string;
  try {
    id = decodeURIComponent(segment);
  } catch {
    return json({ error: "Invalid device ID." }, 400);
  }
  if (!isValidNodeId(id)) return json({ error: "Invalid device ID." }, 400);
  const result = nodes.revoke(id);
  if (!result.ok) return json({ error: result.error }, result.status);
  return json({ id, revoked: true });
}

export async function resources(
  request: WorkerRequest,
  panel: Resources,
  peers?: BrowserPeers,
  session?: BrowserSession,
  nodes?: RegisteredNodesApi,
): Promise<WorkerResponse> {
  const url = new URL(request.url),
    op = url.pathname;
  try {
    if (nodes && (op === "/api/registered-nodes" || op.startsWith("/api/registered-nodes/")))
      return await handleRegisteredNodes(request, url, nodes);
    if (op === "/api/transfer" || op === "/api/peer") {
      if (!session) return json({ error: "Sign in again." }, 401);
      if (!peers) return json({ error: "Unknown endpoint" }, 404);
      if (request.method !== "POST") return json({ error: "Use POST." }, 405);
      if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
        return json({ error: "Expected JSON." }, 415);
      // In workerd, leaving a frame partly unread can reset the socket before the 413 arrives.
      const raw = await limitedBody(request, transferBodyLimit, 64 * 1024);
      if (!raw) return json({ error: "Transfer request too large." }, 413);
      let access;
      try {
        access = browserAccess(session, request.headers.get(peerClientHeader));
      } catch {
        return json({ error: "Invalid peer page identifier" }, 400);
      }
      const response =
        op === "/api/peer"
          ? await peers.handle(url, raw, access, request.headers.get(surfacePeerHeader))
          : await handleTransfer(url, raw, (id) => peers.filesAt(id, access));
      return json(response.body, response.status);
    }
    if (op === "/api/settings") return await settings(request, url, panel);
    if (op === "/api/open") return await openEditor(request, panel);
    if (!["/api/file", "/api/file/raw", "/api/diff", "/api/diff/file"].includes(op))
      return json({ error: "Unknown endpoint" }, 404);
    const isHead = request.method === "HEAD";
    const rangeHeader = request.headers.get("range");
    const ifNoneMatch = request.headers.get("if-none-match");
    if (shareRequest(url)) {
      if (!session || !peers || (request.method !== "GET" && !(isHead && op === "/api/file/raw")))
        return json({ error: "Shared file unavailable." }, 403);
      const response = await peers.preview(url, session);
      return "bytes" in response && response.bytes
        ? binary(response.bytes, response.name, { isHead, rangeHeader, ifNoneMatch })
        : json(response.body, response.status);
    }
    const query = Object.fromEntries(url.searchParams),
      project = !op.startsWith("/api/diff") && url.searchParams.has("project");
    const id = project ? query.project : query.ws;
    const location = id && panel.resource(id, project);
    if (!location || (!location.cwd && !project))
      return json({ error: "Unknown workspace or project" }, 404);
    let ref = (query.path ?? ".").trim().replaceAll("\\", "/");
    const shared = location.projectId && /^notes(\/|$)/.test(ref) && op === "/api/file";
    const note = () => location.projectId && panel.note(location.projectId, ref);
    if (shared && (project || !panel.hosts.get(location.hostId)?.connected)) {
      const data = await note();
      return data ? json({ ...data, ref }) : json({ error: "Note not found" }, 404);
    }
    if (!location.cwd) return json({ error: "Unknown workspace or project" }, 404);
    const host = device(panel, location.hostId);
    const rawOp = op === "/api/file/raw";
    const parsedRange = rawOp ? parseRangeRequestHeader(rangeHeader) : null;
    const payload: FileQuery = {
      op,
      project,
      cwd: location.cwd,
      base: location.base,
      query,
      ...(rawOp && isHead && { head: true }),
      ...(rawOp && !isHead && parsedRange?.kind === "range"
        ? { range: { start: parsedRange.start, end: parsedRange.end } }
        : {}),
      ...(rawOp && !isHead && parsedRange?.kind === "suffix" ? { head: true } : {}),
    };
    let result = await requestFile(host, payload);
    if (result.missing && shared && !project) {
      const data = await note();
      if (data) return json({ ...data, ref });
    }
    if (result.missing && result.candidates?.length === 1) {
      ref = result.candidates[0];
      result = await requestFile(host, {
        ...payload,
        query: { ...query, path: ref },
      });
    }
    if (result.missing)
      return json({ error: "File not found", candidates: result.candidates }, 404);
    if (
      rawOp &&
      !isHead &&
      parsedRange?.kind === "suffix" &&
      result.head &&
      result.size !== undefined
    ) {
      const sliced = parseByteRange(rangeHeader, result.size);
      if (sliced === "unsatisfiable") {
        return new Response(null, {
          status: 416,
          headers: {
            ...noCache,
            "Accept-Ranges": "bytes",
            "Access-Control-Expose-Headers": exposedRangeHeaders,
            "Content-Range": `bytes */${result.size}`,
          },
        });
      }
      if (sliced) {
        result = await requestFile(host, {
          ...payload,
          head: undefined,
          range: sliced,
          query: { ...query, path: ref },
        });
      }
    }
    if (op.endsWith("/raw")) {
      if (result.rangeUnsatisfiable && result.size !== undefined) {
        return new Response(null, {
          status: 416,
          headers: {
            ...noCache,
            "Accept-Ranges": "bytes",
            "Access-Control-Expose-Headers": exposedRangeHeaders,
            "Content-Range": `bytes */${result.size}`,
          },
        });
      }
      if (result.head && result.size !== undefined) {
        return binary(new Uint8Array(0), ref, {
          isHead: true,
          ifNoneMatch,
          etag: result.etag,
          size: result.size,
          mtimeMs: result.mtimeMs,
          isPdf: result.isPdf,
        });
      }
      if (typeof result.raw !== "string") return json({ error: "Download unavailable" }, 502);
      return binary(Buffer.from(result.raw, "base64"), ref, {
        isHead,
        rangeHeader,
        ifNoneMatch,
        etag: result.etag,
        size: result.size,
        mtimeMs: result.mtimeMs,
        start: result.start,
        end: result.end,
        isPdf: result.isPdf,
      });
    }
    return json(result);
  } catch (e) {
    if (e instanceof DeviceUnavailable) return json({ error: e.message }, e.status);
    if (e instanceof TransferFailure && e.code === "raw_too_large")
      return json({ code: e.code, error: e.message }, 413);
    return json({ error: "Device request failed" }, 502);
  }
}
import { harnessErrorStatus, harnessSettingsFailure } from "yoke-wire/protocol/harness";
