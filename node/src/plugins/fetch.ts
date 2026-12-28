import type { LookupAddress } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import { isIP } from "node:net";
import {
  isBlockedNetworkAddress,
  isBlockedNetworkHost,
  pluginFetchResult,
  type PluginFetchResult,
  type PluginManifest,
  type WebAppFetchInit,
} from "agent-team-wire/protocol/plugin";
import { containsSecrets } from "./snapshot";
import {
  mergeNoProxy,
  proxySecrets,
  resolvePluginProxyConfig,
  type PluginProxyConfig,
} from "./runner";

type WebAppViewManifest = Extract<
  NonNullable<PluginManifest["views"]>[number],
  { kind: "web_app" }
>;

const maxResponseBytes = 512 * 1024;
const maxRequestBodyBytes = 64_000;
const maxRedirects = 3;
const defaultTimeoutMs = 15_000;

const allowedRequestHeaders = new Set([
  "accept",
  "accept-language",
  "cache-control",
  "content-type",
  "if-modified-since",
  "if-none-match",
  "range",
  "x-requested-with",
]);

const blockedHeaderPrefixes = [
  "proxy-",
  "sec-",
  "x-forwarded-",
  "x-original-",
  "x-rewrite-",
  "x-envoy-",
  "x-amzn-",
  "x-google-",
  "x-real-",
  "cf-",
];

const strippedResponseHeaders = new Set([
  "set-cookie",
  "set-cookie2",
  "www-authenticate",
  "proxy-authenticate",
  "proxy-authorization",
]);

export type WebAppFetchInput = {
  url: string;
  method?: WebAppFetchInit["method"];
  headers?: WebAppFetchInit["headers"];
  body?: string;
};

export type WebAppFetchOptions = {
  proxy?: PluginProxyConfig;
  envAllowlist?: readonly string[];
  signal?: AbortSignal;
  timeoutMs?: number;
  lookup?: (hostname: string) => Promise<LookupAddress[]>;
  ca?: string | Buffer;
};

function validateRequestHeaders(headers?: Record<string, string>): Record<string, string> {
  if (!headers) return {};
  const result: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    const key = rawKey.trim().toLowerCase();
    if (!key || !/^[a-z0-9-]+$/.test(key)) {
      throw Error("Invalid request header name");
    }
    if (/[\r\n\0]/.test(rawValue)) {
      throw Error("Invalid request header value");
    }
    const allowed =
      allowedRequestHeaders.has(key) ||
      (key.startsWith("x-") && !blockedHeaderPrefixes.some((prefix) => key.startsWith(prefix)));
    if (!allowed) {
      throw Error(`Request header is not allowed: ${key}`);
    }
    result[key] = rawValue;
  }
  return result;
}

function assertAllowedOrigin(rawUrl: string, allowOrigins: readonly string[]): URL {
  if (!allowOrigins.length) {
    throw Error("External network access is not enabled for this web app");
  }
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    throw Error("Invalid fetch URL");
  }
  if (target.protocol !== "https:") {
    throw Error("Web app fetch only supports https:// URLs");
  }
  if (target.username || target.password) {
    throw Error("Web app fetch URLs cannot carry credentials");
  }
  if (isBlockedNetworkHost(target.hostname)) {
    throw Error("Blocked network target");
  }
  if (!allowOrigins.includes(target.origin)) {
    throw Error(`Origin is not in allow_origins: ${target.origin}`);
  }
  return target;
}

async function resolvePublicAddresses(
  hostname: string,
  lookupFn: (hostname: string) => Promise<LookupAddress[]>,
): Promise<LookupAddress[]> {
  const bare = hostname.replace(/^\[|\]$/g, "");
  const ipFamily = isIP(bare);
  if (ipFamily === 4 || ipFamily === 6) {
    if (isBlockedNetworkAddress(bare)) {
      throw Error("Blocked private or reserved network address");
    }
    return [{ address: bare, family: ipFamily }];
  }
  let addresses: LookupAddress[];
  try {
    addresses = await lookupFn(bare);
  } catch {
    throw Error("Unable to resolve target host");
  }
  if (!addresses.length) {
    throw Error("Unable to resolve target host");
  }
  for (const entry of addresses) {
    if (isBlockedNetworkAddress(entry.address)) {
      throw Error("Blocked private or reserved network address");
    }
  }
  return addresses;
}

function isTextContent(contentType: string | undefined, body: Buffer): boolean {
  const mime = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime.endsWith("+json") ||
    mime === "application/xml" ||
    mime.endsWith("+xml") ||
    mime === "application/javascript" ||
    mime === "application/x-www-form-urlencoded" ||
    mime === "image/svg+xml"
  ) {
    return true;
  }
  if (!mime) {
    return !body.includes(0);
  }
  return false;
}

function requestOnce(
  target: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer | undefined,
  pinned: LookupAddress | undefined,
  proxy: string | undefined,
  configuredNoProxy: readonly string[] | undefined,
  deadline: number,
  signal?: AbortSignal,
  ca?: string | Buffer,
): Promise<{
  status: number;
  statusText: string;
  headers: Record<string, string>;
  location?: string;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(Error("Web app fetch timed out"));
    if (signal?.aborted) return reject(Error("Web app fetch was aborted"));

    const noProxy = mergeNoProxy(
      configuredNoProxy ?? (process.env.NO_PROXY || process.env.no_proxy),
    );
    const agent = proxy
      ? new https.Agent({
          proxyEnv: { HTTPS_PROXY: proxy, NO_PROXY: noProxy },
          ...(ca ? { ca } : {}),
        })
      : undefined;

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      agent?.destroy();
      fn();
    };

    const reqHeaders: Record<string, string> = {
      "user-agent": "Yoke-Plugin/1.0",
      ...headers,
    };
    if (body !== undefined) {
      reqHeaders["content-length"] = String(body.length);
    }

    const req = https.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port ? Number(target.port) : 443,
        path: target.pathname + target.search,
        method,
        headers: reqHeaders,
        agent,
        ...(ca ? { ca } : {}),
        servername: isIP(target.hostname.replace(/^\[|\]$/g, "")) ? undefined : target.hostname,
        ...(!proxy && pinned
          ? {
              lookup: (_host, _opts, cb) => {
                cb(null, pinned.address, pinned.family);
              },
            }
          : {}),
      },
      (res) => {
        const status = res.statusCode ?? 502;
        const statusText = (res.statusMessage ?? "").slice(0, 256);
        const location =
          typeof res.headers.location === "string" ? res.headers.location : undefined;
        const outHeaders: Record<string, string> = {};
        let headerCount = 0;
        for (const [k, v] of Object.entries(res.headers)) {
          const lower = k.toLowerCase();
          if (strippedResponseHeaders.has(lower) || headerCount >= 64) continue;
          const value = Array.isArray(v) ? v.join(", ") : v;
          if (typeof value === "string") {
            outHeaders[lower.slice(0, 128)] = value.slice(0, 4096);
            headerCount++;
          }
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxResponseBytes) {
            req.destroy();
            res.destroy();
            finish(() => reject(Error("Response body exceeds the 512 KiB limit")));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          finish(() =>
            resolve({
              status,
              statusText,
              headers: outHeaders,
              location,
              body: Buffer.concat(chunks),
            }),
          );
        });
        res.on("error", () => {
          finish(() => reject(Error("Upstream response failed")));
        });
      },
    );

    const onAbort = () => {
      req.destroy();
      finish(() => reject(Error("Web app fetch was aborted")));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      req.destroy();
      finish(() => reject(Error("Web app fetch timed out")));
    }, remaining);
    timer.unref();

    req.on("error", (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      const detail = code ? `Network request failed (${code})` : "Network request failed";
      finish(() => reject(Error(detail)));
    });

    if (body !== undefined) req.end(body);
    else req.end();
  });
}

export async function webAppFetch(
  view: WebAppViewManifest,
  input: WebAppFetchInput,
  options: WebAppFetchOptions = {},
): Promise<PluginFetchResult> {
  const allowOrigins = view.allow_origins ?? [];
  let currentUrl = assertAllowedOrigin(input.url, allowOrigins);
  let method = input.method ?? "GET";
  const headers = validateRequestHeaders(input.headers);
  let bodyBuffer: Buffer | undefined;
  if (input.body !== undefined) {
    if (method === "GET" || method === "HEAD") {
      throw Error("GET and HEAD requests cannot carry a body");
    }
    bodyBuffer = Buffer.from(input.body, "utf8");
    if (bodyBuffer.length > maxRequestBodyBytes) {
      throw Error("Request body exceeds its limit");
    }
  }

  const resolvedProxy = resolvePluginProxyConfig(options.proxy);
  const effectiveProxy = resolvedProxy.proxy;
  const extraSecrets = proxySecrets(effectiveProxy);
  const lookupFn =
    options.lookup ?? ((hostname: string) => dnsLookup(hostname, { all: true, verbatim: true }));
  const deadline = Date.now() + (options.timeoutMs ?? defaultTimeoutMs);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const addresses = await resolvePublicAddresses(currentUrl.hostname, lookupFn);
    const response = await requestOnce(
      currentUrl,
      method,
      headers,
      bodyBuffer,
      addresses[0],
      effectiveProxy,
      resolvedProxy.noProxy,
      deadline,
      options.signal,
      options.ca,
    );

    if ([301, 302, 303, 307, 308].includes(response.status) && response.location) {
      if (hop === maxRedirects) {
        throw Error("Too many redirects");
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(response.location, currentUrl);
      } catch {
        throw Error("Invalid redirect location");
      }
      currentUrl = assertAllowedOrigin(nextUrl.href, allowOrigins);
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && method === "POST")
      ) {
        method = "GET";
        bodyBuffer = undefined;
        delete headers["content-type"];
      }
      continue;
    }

    const contentType = response.headers["content-type"];
    const textMode = isTextContent(contentType, response.body);
    const encodedBody = textMode
      ? response.body.toString("utf8")
      : response.body.toString("base64");
    if (
      containsSecrets(encodedBody, extraSecrets, options.envAllowlist) ||
      containsSecrets(JSON.stringify(response.headers), extraSecrets, options.envAllowlist)
    ) {
      throw Error("Response contains a protected secret");
    }
    return pluginFetchResult.parse({
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      statusText: response.statusText,
      url: currentUrl.href,
      headers: response.headers,
      body: encodedBody,
      encoding: textMode ? "utf8" : "base64",
      ...(contentType ? { contentType: contentType.slice(0, 256) } : {}),
    });
  }

  throw Error("Too many redirects");
}
