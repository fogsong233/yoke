import { PeerFailure } from "./route";
import { z } from "zod";
import type { IceProvider } from "./signal";

export interface IceOptions {
  YOKE_STUN?: string;
  AGENT_TEAM_STUN?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  TURN_URLS?: string;
  TURN_SECRET?: string;
}

const ttl = 3600;
const list = (raw: string) =>
  raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export function iceProvider({
  YOKE_STUN,
  AGENT_TEAM_STUN,
  TURN_KEY_ID,
  TURN_KEY_API_TOKEN,
  TURN_URLS,
  TURN_SECRET,
}: IceOptions): IceProvider {
  return async (route) => {
    if (route === "direct") {
      const urls = list(YOKE_STUN ?? AGENT_TEAM_STUN ?? "stun:stun.cloudflare.com:3478");
      if (!urls.every((u) => u.startsWith("stun:"))) throw Error("Invalid STUN configuration");
      return urls.length ? [{ urls }] : [];
    }
    if (TURN_SECRET && TURN_URLS) {
      const urls = list(TURN_URLS);
      if (!urls.length || !urls.every((u) => /^turns?:/.test(u)))
        throw Error("Invalid TURN configuration");
      const username = Math.floor(Date.now() / 1000) + ttl + ":" + crypto.randomUUID();
      const bytes = new TextEncoder();
      const key = await crypto.subtle.importKey(
        "raw",
        bytes.encode(TURN_SECRET),
        { name: "HMAC", hash: "SHA-1" },
        false,
        ["sign"],
      );
      const signature = await crypto.subtle.sign("HMAC", key, bytes.encode(username));
      return [
        {
          urls,
          username,
          credential: btoa(String.fromCharCode(...new Uint8Array(signature))),
        },
      ];
    }
    if (!TURN_KEY_ID || !TURN_KEY_API_TOKEN)
      throw new PeerFailure(
        "relay_unavailable",
        "Direct connection failed. TURN is not configured.",
      );
    let payload: unknown;
    try {
      const res = await fetch(
        "https://rtc.live.cloudflare.com/v1/turn/keys/" +
          encodeURIComponent(TURN_KEY_ID) +
          "/credentials/generate-ice-servers",
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + TURN_KEY_API_TOKEN,
            "Content-Type": "application/json",
          },
          redirect: "error",
          body: JSON.stringify({ ttl }),
          signal: AbortSignal.timeout(4500),
        },
      );
      if (res.ok) payload = await res.json();
    } catch {
      throw new PeerFailure("relay_unavailable", "TURN credentials unavailable");
    }
    const parsed = z
      .object({
        iceServers: z.array(
          z.object({
            urls: z.array(z.string()),
            username: z.string().optional(),
            credential: z.string().optional(),
          }),
        ),
      })
      .safeParse(payload);
    const servers =
      parsed.success &&
      parsed.data.iceServers.flatMap(({ urls, username, credential }) => {
        const relay = urls.filter((u) => /^turns?:/.test(u) && !/:53(?:\?|$)/.test(u));
        return relay.length && username && credential
          ? [{ urls: relay, username, credential }]
          : [];
      });
    if (!servers || !servers.length)
      throw new PeerFailure("relay_unavailable", "TURN credentials unavailable");
    return servers;
  };
}
