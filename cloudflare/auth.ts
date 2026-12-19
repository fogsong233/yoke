import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type {
  DurableObjectState,
  Fetcher,
  Request as WorkerRequest,
  Response as WorkerResponse,
  Response as ResponseClass,
  WebSocket as WorkerSocket,
} from "@cloudflare/workers-types";
import { limitedBody } from "./http";
import type { BrowserSession } from "../service/src/server/core/browser-peers";

declare const Response: typeof ResponseClass;

export const SESSION_PATH = "/.agent-team/session";
export const SESSION_HEADER = "x-agent-team-session";
export const NODE_AUTH_HEADER = "x-agent-node-auth";
export const NODE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidNodeId(id: string) {
  return NODE_ID_RE.test(id) && id !== "local" && !Object.hasOwn(Object.prototype, id);
}

export function sha256Hex(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function matchesHexDigest(digestHex: string, storedHex: string) {
  if (!/^[0-9a-f]{64}$/.test(digestHex) || !/^[0-9a-f]{64}$/.test(storedHex)) return false;
  return timingSafeEqual(Buffer.from(digestHex, "hex"), Buffer.from(storedHex, "hex"));
}

export function matchesTokenHash(value: string, storedHex: string) {
  return matchesHexDigest(sha256Hex(value), storedHex);
}
const lifetime = 8 * 60 * 60;
const privateHeaders = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
};
const version = (key: string) =>
  createHmac("sha256", key).update("agent-team/browser/v1").digest("hex");
const digest = (key: string, raw: string) =>
  version(key) +
  "." +
  createHmac("sha256", key)
    .update("agent-team/session/v1/" + raw)
    .digest("hex");

function equal(a: string, b: string) {
  const hash = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(hash(a), hash(b));
}

export function credentialQuery(url: URL) {
  return [...url.searchParams.keys()].some((key) =>
    /^(?:(?:access|panel|node)[_-]?)?token$|^(password|authorization|session|session_id|api_key)$/i.test(
      key,
    ),
  );
}

function form(logout: boolean, failed = false) {
  const action = logout ? "/logout" : "/login";
  const label = logout ? "Sign out" : "Sign in";
  return new Response(
    `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${label} · Agent Team</title>
<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<style>
*{box-sizing:border-box}body{margin:0;display:grid;place-items:center;min-height:100dvh;background:#0d1117;color:#e6edf3;font:16px system-ui}
form{display:grid;gap:18px;width:min(90vw,360px);background:#161b22;border:1px solid #30363d;border-radius:14px;padding:30px}
h1{font-size:22px;margin:0}label{display:grid;gap:8px;font-size:14px}input,button{font:16px system-ui;color:inherit;background:#0d1117;border:1px solid #586475;border-radius:8px;padding:10px}button{background:#238636;border:0;color:white;font-weight:600;cursor:pointer}p{color:#ff9898;margin:0}
</style></head><body>
<form method="post" action="${action}"><h1>Agent Team</h1>
${failed ? '<p role="alert">Incorrect password. Please try again.</p>' : ""}
${logout ? "" : '<label>Panel password<input name="password" type="password" autocomplete="current-password" required autofocus></label>'}
<button type="submit">${label}</button></form></body></html>`,
    {
      status: failed ? 401 : 200,
      headers: {
        ...privateHeaders,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      },
    },
  );
}

function redirect(location: string, cookie?: string) {
  return new Response(null, {
    status: 303,
    headers: { ...privateHeaders, Location: location, ...(cookie && { "Set-Cookie": cookie }) },
  });
}

export async function browserAccess(
  request: WorkerRequest,
  password: string,
  center: Pick<Fetcher, "fetch">,
): Promise<string | WorkerResponse> {
  const url = new URL(request.url);
  const { headers, method } = request;
  const secure = url.protocol === "https:";
  const name = secure ? "__Host-agent_team_session" : "agent_team_local";
  const cookie = (value: string) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${value ? lifetime : 0}${secure ? "; Secure" : ""}`;
  const pair = headers
    .get("cookie")
    ?.split(";")
    .find((s) => s.trimStart().startsWith(name + "="));
  const raw = pair?.trim().slice(name.length + 1);
  const session = raw && /^[\w-]{43}$/.test(raw) ? digest(password, raw) : undefined;
  const check = (method: string, id: string) =>
    center.fetch("https://center.internal" + SESSION_PATH, {
      method,
      headers: { [SESSION_HEADER]: id },
    });
  const fail = (status: number) => new Response(null, { status, headers: privateHeaders });
  if (credentialQuery(url) || url.pathname === SESSION_PATH) return fail(400);
  const logout = url.pathname === "/logout";
  if (url.pathname === "/login" || logout) {
    if (url.search || headers.has("upgrade")) return fail(400);
    if (method === "GET") return form(logout);
    if (method !== "POST") return fail(405);
    if (
      headers.get("origin") !== url.origin ||
      (headers.has("sec-fetch-site") && headers.get("sec-fetch-site") !== "same-origin")
    )
      return fail(403);
    if (logout) {
      if (session && !(await check("DELETE", session)).ok) return fail(503);
      return redirect("/login", cookie(""));
    }
    if (
      headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
      "application/x-www-form-urlencoded"
    )
      return fail(415);
    const body = await limitedBody(request, 8192);
    if (!body) return fail(413);
    const input = new URLSearchParams(body.toString()).getAll("password");
    if (input.length !== 1 || !equal(input[0], password)) return form(false, true);
    if (session && !(await check("DELETE", session)).ok) return fail(503);
    const token = randomBytes(32).toString("base64url");
    if (!(await check("POST", digest(password, token))).ok) return fail(503);
    return redirect("/", cookie(token));
  }
  if (session && (await check("GET", session)).ok) return session;
  const basic = "Basic " + Buffer.from("panel:" + password).toString("base64");
  if (equal(headers.get("authorization") ?? "", basic)) return "";
  if (
    method === "GET" &&
    !headers.has("upgrade") &&
    !url.pathname.startsWith("/api/") &&
    headers.get("accept")?.includes("text/html")
  )
    return redirect("/login");
  return new Response("Unauthorized", {
    status: 401,
    headers: { ...privateHeaders, "WWW-Authenticate": 'Basic realm="agent-team"' },
  });
}

export class BrowserSessions {
  private readonly basic: string;
  private readonly sessions = new Map<string, number>();
  constructor(
    private state: DurableObjectState,
    password: string,
    private disconnect: (socket: WorkerSocket) => void,
    private disconnectPeers: (id: string) => Promise<void> = () => Promise.resolve(),
  ) {
    this.basic = version(password);
    const sql = state.storage.sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS browser_sessions (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL)",
    );
    const rows = sql.exec<{ digest: string; expires: number }>(
      "SELECT digest, expires FROM browser_sessions",
    );
    for (const { digest, expires } of [...rows]) {
      if (digest.startsWith(this.basic + ".")) this.sessions.set(digest, expires);
      else sql.exec("DELETE FROM browser_sessions WHERE digest=?", digest);
    }
  }

  private valid(id: string) {
    return id.startsWith(this.basic + ".") && (this.sessions.get(id) ?? 0) > Date.now();
  }

  tags(request: WorkerRequest) {
    const id = request.headers.get(SESSION_HEADER);
    if (id === null) return [this.basic];
    return this.valid(id) ? [id] : null;
  }

  transferSession(request: WorkerRequest): BrowserSession | undefined {
    const id = request.headers.get(SESSION_HEADER);
    if (id === null) return { id: "basic:" + this.basic, shared: true, allowed: () => true };
    if (this.valid(id)) return { id, allowed: () => this.valid(id) };
  }

  socketSession(socket: WorkerSocket): BrowserSession {
    const [tag] = this.state.getTags(socket);
    return {
      id: tag === this.basic ? "basic:" + tag : (tag ?? ""),
      allowed: () => this.allow(socket),
    };
  }

  allow(socket: WorkerSocket) {
    if (socket.readyState !== 1) {
      this.disconnect(socket);
      return false;
    }
    const [tag] = this.state.getTags(socket);
    if (tag && (tag === this.basic || this.valid(tag))) return true;
    this.disconnect(socket);
    try {
      socket.close(1008, "Sign in again");
    } catch {
      // A closing tab must not prevent revocation of the others.
    }
    return false;
  }

  private async revoke(id: string) {
    this.state.storage.sql.exec("DELETE FROM browser_sessions WHERE digest=?", id);
    this.sessions.delete(id);
    for (const socket of this.state.getWebSockets(id)) this.allow(socket);
    await this.disconnectPeers(id);
  }

  async alarm() {
    let next = Infinity;
    const revoked = [];
    for (const [id, expires] of this.sessions) {
      if (!this.valid(id)) revoked.push(this.revoke(id));
      else next = Math.min(next, expires);
    }
    if (Number.isFinite(next)) await this.state.storage.setAlarm(next);
    else await this.state.storage.deleteAlarm();
    await Promise.allSettled(revoked);
  }

  async handle(request: WorkerRequest) {
    const id = request.headers.get(SESSION_HEADER);
    if (!id || !id.startsWith(this.basic + ".") || !/^[0-9a-f]{64}\.[0-9a-f]{64}$/.test(id))
      return new Response(null, { status: 403 });
    if (request.method === "POST") {
      const expires = Date.now() + lifetime * 1000;
      this.state.storage.sql.exec("INSERT INTO browser_sessions VALUES (?, ?)", id, expires);
      this.sessions.set(id, expires);
      await this.alarm();
    } else if (request.method === "DELETE") {
      await this.revoke(id);
    } else if (request.method !== "GET" || !this.valid(id))
      return new Response(null, { status: 401 });
    return new Response(null, { status: 204 });
  }
}
