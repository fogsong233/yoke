import type { ProxySetting } from "../proxy";
import { label } from "../telemetry";

export interface FingerprintRoute {
  readonly kind: "default" | "custom-endpoint" | "proxied" | "custom-and-proxied";
  readonly endpointOrigin?: string;
  readonly proxied?: boolean;
  readonly reportedProvider?: string;
}

export type FingerprintAnomaly =
  "inline-think-markup" | "missing-thinking-signature" | "model-id-mismatch";

function originOnly(raw: string | undefined): string | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return parsed.origin.length <= 200 ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

export function inspectRoute(options: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly proxy?: ProxySetting;
  readonly baseUrlVars?: readonly string[];
  readonly reportedProvider?: unknown;
}): FingerprintRoute {
  const { env, proxy, baseUrlVars = [], reportedProvider } = options;
  let endpointOrigin: string | undefined;
  for (const name of baseUrlVars) {
    endpointOrigin = originOnly(env?.[name]);
    if (endpointOrigin) break;
  }
  const proxied =
    proxy !== false &&
    Boolean(
      (typeof proxy === "object" && proxy.url) ||
      env?.HTTPS_PROXY ||
      env?.https_proxy ||
      env?.HTTP_PROXY ||
      env?.http_proxy,
    );
  const kind: FingerprintRoute["kind"] =
    endpointOrigin && proxied
      ? "custom-and-proxied"
      : endpointOrigin
        ? "custom-endpoint"
        : proxied
          ? "proxied"
          : "default";
  const provider = label(reportedProvider);
  return {
    kind,
    ...(endpointOrigin && { endpointOrigin }),
    ...(proxied && { proxied: true }),
    ...(provider && { reportedProvider: provider }),
  };
}

const LEADING_THINK_TAG = /^\s*<think(?:\s[^>]*)?>/i;
const STANDALONE_THINK_BLOCK = /(?:^|\n)[ \t]*<think(?:\s[^>]*)?>[\s\S]*?<\/think>/i;

/** Detects raw `<think>` markup leaked into assistant text by translation wrappers. */
export function hasInlineThinkMarkup(text: string): boolean {
  if (!text) return false;
  if (LEADING_THINK_TAG.test(text)) return true;
  const withoutFences = text.replace(/```[\s\S]*?```/g, " ");
  return STANDALONE_THINK_BLOCK.test(withoutFences);
}

export function defaultBaseUrlVars(driver: string): readonly string[] {
  switch (driver) {
    case "claude":
      return ["ANTHROPIC_BASE_URL"];
    case "codex":
      return ["OPENAI_BASE_URL", "OPENAI_API_BASE"];
    default:
      return [];
  }
}
