import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import type { Auth } from "./auth";
import { scopedSettings, SettingsError } from "./config/settings";
export async function handleSettings(
  req: IncomingMessage,
  res: ServerResponse,
  base: string,
  auth: Auth,
  route?: (body?: unknown) => Promise<unknown>,
) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json");
  try {
    const origin = req.headers.origin;
    if (
      req.headers["x-agent-team"] !== "settings" ||
      (origin && !["https://", "http://"].some((s) => origin === s + req.headers.host)) ||
      (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")
    )
      throw new SettingsError("Same-origin requests only.", 403);
    const run = route ?? ((body?: unknown) => Promise.resolve(scopedSettings(base, "all", body)));
    if (req.method === "GET") {
      res.end(JSON.stringify(await run()));
      return;
    }
    if (req.method !== "PATCH") throw new SettingsError("Method not allowed.", 405);
    if (!origin || req.headers["content-type"] !== "application/json")
      throw new SettingsError("Expected same-origin JSON.", 403);
    let data = "";
    let oversized = false;
    req.setEncoding("utf8");
    for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<string>) {
      data += chunk;
      if (data.length > 65536) {
        oversized = true;
        break;
      }
    }
    if (oversized) {
      req.resume();
      throw new SettingsError("Settings update too large.", 413);
    }
    if (!auth.isAuthenticated(req)) throw new SettingsError("Sign in again.", 401);
    const body: unknown = JSON.parse(data);
    res.end(JSON.stringify(await run(body)));
  } catch (e) {
    res.statusCode =
      e instanceof SettingsError
        ? e.status
        : e instanceof SyntaxError || e instanceof z.ZodError
          ? 400
          : 500;
    res.end(
      JSON.stringify({
        error:
          e instanceof SettingsError ? e.message : "Could not process settings. Check config.toml.",
      }),
    );
  }
}
