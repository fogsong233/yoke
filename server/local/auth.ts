import * as crypto from "crypto";
import type * as http from "http";
import type { AuthConfig } from "./config/config";
import type { BrowserSession } from "../core/transport/browser-access";
import { loginBrand, loginHead } from "../core/login-brand";

import { LOGIN_BODY_LIMIT } from "./config/settings";

// Cookie sessions for the one configured user. The config is read on every
// call: config.toml hot-reloads.
export class Auth {
  constructor(private config: () => AuthConfig | null) {}

  get enabled(): boolean {
    return !!this.config();
  }

  isAuthenticated(req: http.IncomingMessage): boolean {
    if (!this.config()) return true;
    const token = parseCookies(req.headers.cookie)["agent_team_session"];
    return !!token && this.validateSessionCookie(token);
  }

  transferSession(req: http.IncomingMessage): BrowserSession | undefined {
    if (!this.enabled) return { id: "open", shared: true, allowed: () => !this.enabled };
    const token = parseCookies(req.headers.cookie)["agent_team_session"];
    if (!token || !this.validateSessionCookie(token)) return;
    return {
      id: crypto.createHash("sha256").update(token).digest("hex"),
      allowed: () => this.enabled && this.validateSessionCookie(token),
    };
  }

  handleLogin(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (req.method === "GET") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(LOGIN_PAGE);
      return;
    }

    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > LOGIN_BODY_LIMIT) {
          res.statusCode = 413;
          res.end();
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString();
        const params = new URLSearchParams(body);
        const auth = this.config()!;
        if (params.get("username") === auth.username && params.get("password") === auth.password) {
          const cookie = this.makeSessionCookie();
          const maxAge = auth.max_age_days * 86400;
          res.setHeader(
            "Set-Cookie",
            `agent_team_session=${cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`,
          );
          res.statusCode = 302;
          // Relative: the app may live under a reverse-proxy prefix, and a
          // home-screen app that navigates outside its manifest scope gets
          // Safari's toolbar back.
          res.setHeader("Location", "./");
          res.end();
        } else {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.end(LOGIN_PAGE.replace("<!--ERROR-->", '<p role="alert">用户名或密码错误</p>'));
        }
      });
      return;
    }

    res.statusCode = 405;
    res.end();
  }

  private signToken(payload: string): string {
    const auth = this.config();
    if (!auth) return "";
    return crypto.createHmac("sha256", auth.session_secret).update(payload).digest("hex");
  }

  private makeSessionCookie(): string {
    const auth = this.config()!;
    const expires = Date.now() + auth.max_age_days * 86400_000;
    const payload = `${auth.username}:${expires}`;
    const sig = this.signToken(payload);
    return `${payload}:${sig}`;
  }

  private validateSessionCookie(cookie: string): boolean {
    if (!this.config()) return true;
    const parts = cookie.split(":");
    if (parts.length !== 3) return false;
    const [user, expiresStr, sig] = parts;
    const expires = parseInt(expiresStr);
    if (isNaN(expires) || Date.now() > expires) return false;
    const expected = this.signToken(`${user}:${expiresStr}`);
    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expected);
    if (sigBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(sigBuf, expectedBuf);
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const pair of header.split(";")) {
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    result[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return result;
}

const LOGIN_PAGE = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Sign in · Yoke</title>
${loginHead}
</head><body>
<form method="POST" action="login">
${loginBrand}
<!--ERROR-->
<label>Username<input name="username" autocomplete="username" required></label>
<label>Password<input name="password" type="password" autocomplete="current-password" required></label>
<button type="submit">Sign in</button>
</form>
</body></html>`;
