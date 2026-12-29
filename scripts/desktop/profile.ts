import TOML from "@iarna/toml";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { NODE_PATH } from "agent-team-wire/kernel/bindings";
import { isSetupPending, parseConfig } from "../../server/local/config/config";

const setup = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("local"),
    username: z.string().trim().min(1).max(100),
    password: z.string().min(12).max(512),
    execute: z.boolean(),
    desktop: z.boolean().default(false),
  }),
  z.strictObject({
    mode: z.literal("join"),
    url: z.string().trim().max(2048),
    id: z.string().trim(),
    token: z.string().trim(),
    desktop: z.boolean().default(false),
  }),
]);

export function profile(input: unknown) {
  const value = setup.parse(input);
  if (value.mode === "local")
    return TOML.stringify({
      server: { enabled: true, host: "127.0.0.1" },
      node: { enabled: value.execute },
      live_browser: { desktop: value.execute && value.desktop },
      auth: {
        username: value.username,
        password: value.password,
        session_secret: randomBytes(32).toString("base64url"),
      },
    });
  const origin = new URL(value.url);
  if (
    !["http:", "https:"].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.href !== origin.origin + "/"
  )
    throw Error("Invalid center origin");
  origin.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
  origin.pathname = NODE_PATH;
  const config = TOML.stringify({
    server: { enabled: false },
    node: { enabled: true, portable: true, url: origin.href, id: value.id, token: value.token },
    live_browser: { desktop: value.desktop },
  });
  parseConfig(config);
  return config;
}

export function initialConfig(raw: string | undefined, request: unknown) {
  if (raw !== undefined && !isSetupPending(raw)) throw Error("Already configured");
  const initial = profile(request);
  const merged =
    raw === undefined ? initial : TOML.stringify({ ...TOML.parse(raw), ...TOML.parse(initial) });
  parseConfig(merged);
  return merged;
}

export function desktopAccess(raw: string, enabled: boolean) {
  const config = parseConfig(raw);
  if (!config.node.enabled) throw Error("Execution is disabled");
  const document = TOML.parse(raw);
  document.live_browser = { ...config.liveBrowser, desktop: enabled };
  return TOML.stringify(document);
}

export function validateDesktopProfile(raw: string) {
  const config = parseConfig(raw);
  if (!config.serverEnabled && !config.node.enabled) throw Error("No execution node");
  const host = config.server.host ?? "127.0.0.1";
  return !config.serverEnabled || !!config.auth || ["127.0.0.1", "localhost", "::1"].includes(host);
}
