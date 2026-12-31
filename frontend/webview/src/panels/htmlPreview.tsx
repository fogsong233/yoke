import { t as uiText, useLocale } from "../i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { RAW_LIMIT } from "yoke-wire/protocol/files";
import { formatSize } from "../format";

export const HTML_PREVIEW_CSP =
  "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline' blob:; img-src data: blob:; font-src data: blob:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none';";

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}" />`;

const LEADING_SAFE =
  /^(?:\uFEFF)?(?:\s|<!--[\s\S]*?-->)*(?:<!doctype[^>]*>(?:\s|<!--[\s\S]*?-->)*)?(?:<html(?:\s[^>]*)?>(?:\s|<!--[\s\S]*?-->)*)?(?:<head(?:\s[^>]*)?>)?/i;

const MAX_PREVIEW_ASSETS = 40;
const MAX_PREVIEW_ASSET_BYTES = 8 * 1024 * 1024;
const MAX_PREVIEW_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_CSS_DEPTH = 4;
const EXTERNAL_OR_SCHEME = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

const MIME_BY_EXT: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".vtt": "text/vtt; charset=utf-8",
};

export interface PreviewAssetTarget {
  path: string;
  url: string;
}

export type PreviewAssetResolver = (
  relativeRef: string,
  fromPath?: string,
) => PreviewAssetTarget | null;

export function isHtmlPath(path: string): boolean {
  return /\.html?$/i.test(path);
}

export function isRelativePreviewRef(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("#") || /[\0\r\n]/.test(trimmed)) return false;
  return !EXTERNAL_OR_SCHEME.test(trimmed);
}

export function previewAssetMime(path: string): string {
  const clean = path.replace(/[?#].*$/, "");
  const dot = clean.lastIndexOf(".");
  const ext = dot >= 0 ? clean.slice(dot).toLowerCase() : "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export function injectPreviewCsp(html: string): string {
  const match = LEADING_SAFE.exec(html);
  const at = match ? match[0].length : 0;
  return html.slice(0, at) + CSP_META + html.slice(at);
}

function linkBridgeScript(token: string): string {
  const encoded = JSON.stringify(token);
  return (
    `<script>(function(t){document.addEventListener("click",function(e){` +
    `if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;` +
    `var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;` +
    `if(!a)return;` +
    `var h=(a.getAttribute("href")||"").trim();` +
    `if(!h||h.charAt(0)==="#")return;` +
    `e.preventDefault();` +
    `if(/^(?:[a-z][a-z0-9+.-]*:|\\/\\/)/i.test(h))return;` +
    `parent.postMessage({type:"yoke-html-preview-link",token:t,href:h},"*");` +
    `},false);})(${encoded});</script>`
  );
}

function injectHeadPayload(html: string, payload: string): string {
  const match = LEADING_SAFE.exec(html);
  const at = match ? match[0].length : 0;
  return html.slice(0, at) + payload + html.slice(at);
}

function splitSrcset(value: string): Array<{ url: string; descriptor: string }> {
  const out: Array<{ url: string; descriptor: string }> = [];
  for (const part of value.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const space = trimmed.search(/\s/);
    if (space < 0) out.push({ url: trimmed, descriptor: "" });
    else out.push({ url: trimmed.slice(0, space), descriptor: trimmed.slice(space).trim() });
  }
  return out;
}

const CSS_IMPORT_STRING = /@import\s+(["'])([^"']+)\1/gi;
const CSS_URL_CALL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']+))\s*\)/gi;

function hasCssRelativeRef(css: string): boolean {
  CSS_IMPORT_STRING.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CSS_IMPORT_STRING.exec(css))) {
    if (isRelativePreviewRef(m[2])) return true;
  }
  CSS_URL_CALL.lastIndex = 0;
  while ((m = CSS_URL_CALL.exec(css))) {
    const ref = m[1] ?? m[2] ?? m[3] ?? "";
    if (isRelativePreviewRef(ref)) return true;
  }
  return false;
}

function documentHasRelativeAssets(doc: Document): boolean {
  for (const el of doc.querySelectorAll("link[href]")) {
    const rel = (el.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
    if (
      (rel.includes("stylesheet") || rel.includes("icon")) &&
      isRelativePreviewRef(el.getAttribute("href") ?? "")
    )
      return true;
  }
  for (const el of doc.querySelectorAll(
    "script[src],img[src],source[src],video[src],audio[src],track[src]",
  )) {
    if (isRelativePreviewRef(el.getAttribute("src") ?? "")) return true;
  }
  for (const el of doc.querySelectorAll("video[poster]")) {
    if (isRelativePreviewRef(el.getAttribute("poster") ?? "")) return true;
  }
  for (const el of doc.querySelectorAll("img[srcset],source[srcset]")) {
    if (splitSrcset(el.getAttribute("srcset") ?? "").some((e) => isRelativePreviewRef(e.url)))
      return true;
  }
  for (const el of doc.querySelectorAll("image")) {
    const href = el.getAttribute("href") ?? el.getAttribute("xlink:href") ?? "";
    if (isRelativePreviewRef(href)) return true;
  }
  for (const el of doc.querySelectorAll("style")) {
    if (hasCssRelativeRef(el.textContent ?? "")) return true;
  }
  for (const el of doc.querySelectorAll("[style]")) {
    if (hasCssRelativeRef(el.getAttribute("style") ?? "")) return true;
  }
  return false;
}

function serializeDocument(doc: Document): string {
  const doctype = doc.doctype
    ? `<!DOCTYPE ${doc.doctype.name}${doc.doctype.publicId ? ` PUBLIC "${doc.doctype.publicId}"` : ""}${doc.doctype.systemId ? ` "${doc.doctype.systemId}"` : ""}>`
    : "";
  return doctype + doc.documentElement.outerHTML;
}

export async function rewriteHtmlRelativeAssets(
  html: string,
  resolveAsset: PreviewAssetResolver,
  signal: AbortSignal,
  linkToken?: string,
): Promise<{ srcDoc: string; blobUrls: string[] }> {
  const doc = new DOMParser().parseFromString(html, "text/html");
  if (!documentHasRelativeAssets(doc)) {
    const payload = linkToken ? CSP_META + linkBridgeScript(linkToken) : CSP_META;
    return { srcDoc: injectHeadPayload(html, payload), blobUrls: [] };
  }

  const blobUrls: string[] = [];
  const cache = new Map<string, Promise<string | null>>();
  let assetCount = 0;
  let totalBytes = 0;

  async function rewriteCss(
    css: string,
    fromPath: string | undefined,
    depth: number,
  ): Promise<string> {
    if (depth >= MAX_CSS_DEPTH || !hasCssRelativeRef(css)) return css;
    const refs = new Set<string>();
    CSS_IMPORT_STRING.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CSS_IMPORT_STRING.exec(css))) {
      if (isRelativePreviewRef(m[2])) refs.add(m[2]);
    }
    CSS_URL_CALL.lastIndex = 0;
    while ((m = CSS_URL_CALL.exec(css))) {
      const ref = m[1] ?? m[2] ?? m[3] ?? "";
      if (isRelativePreviewRef(ref)) refs.add(ref);
    }
    const mapped = new Map<string, string>();
    await Promise.all(
      [...refs].map(async (ref) => {
        const blobUrl = await loadAsset(ref, fromPath, depth + 1);
        if (blobUrl) mapped.set(ref, blobUrl);
      }),
    );
    if (!mapped.size) return css;
    let out = css.replace(CSS_IMPORT_STRING, (full, quote: string, ref: string) => {
      const next = mapped.get(ref);
      return next ? `@import ${quote}${next}${quote}` : full;
    });
    out = out.replace(CSS_URL_CALL, (full, q1?: string, q2?: string, bare?: string) => {
      const ref = q1 ?? q2 ?? bare ?? "";
      const next = mapped.get(ref);
      return next ? `url("${next}")` : full;
    });
    return out;
  }

  function loadAsset(
    rawRef: string,
    fromPath: string | undefined,
    depth: number,
  ): Promise<string | null> {
    if (!isRelativePreviewRef(rawRef)) return Promise.resolve(null);
    const target = resolveAsset(rawRef, fromPath);
    if (!target) return Promise.resolve(null);
    const existing = cache.get(target.url);
    if (existing) return existing;
    const task = (async () => {
      if (signal.aborted || assetCount >= MAX_PREVIEW_ASSETS) return null;
      assetCount += 1;
      try {
        const res = await fetch(target.url, { signal });
        if (!res.ok || signal.aborted) return null;
        const buffer = await res.arrayBuffer();
        if (
          signal.aborted ||
          buffer.byteLength > MAX_PREVIEW_ASSET_BYTES ||
          totalBytes + buffer.byteLength > MAX_PREVIEW_TOTAL_BYTES
        )
          return null;
        totalBytes += buffer.byteLength;
        const mime = previewAssetMime(target.path);
        let blob: Blob;
        if (mime.startsWith("text/css")) {
          const text = new TextDecoder().decode(buffer);
          const rewritten = await rewriteCss(text, target.path, depth);
          blob = new Blob([rewritten], { type: mime });
        } else {
          blob = new Blob([buffer], { type: mime });
        }
        if (signal.aborted) return null;
        const url = URL.createObjectURL(blob);
        blobUrls.push(url);
        return url;
      } catch {
        return null;
      }
    })();
    cache.set(target.url, task);
    return task;
  }

  const jobs: Array<Promise<void>> = [];

  for (const el of doc.querySelectorAll("link[href]")) {
    const rel = (el.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
    const href = el.getAttribute("href") ?? "";
    if ((rel.includes("stylesheet") || rel.includes("icon")) && isRelativePreviewRef(href)) {
      jobs.push(
        loadAsset(href, undefined, 0).then((blobUrl) => {
          if (blobUrl) el.setAttribute("href", blobUrl);
        }),
      );
    }
  }

  for (const el of doc.querySelectorAll(
    "script[src],img[src],source[src],video[src],audio[src],track[src]",
  )) {
    const src = el.getAttribute("src") ?? "";
    if (isRelativePreviewRef(src)) {
      jobs.push(
        loadAsset(src, undefined, 0).then((blobUrl) => {
          if (blobUrl) el.setAttribute("src", blobUrl);
        }),
      );
    }
  }

  for (const el of doc.querySelectorAll("video[poster]")) {
    const poster = el.getAttribute("poster") ?? "";
    if (isRelativePreviewRef(poster)) {
      jobs.push(
        loadAsset(poster, undefined, 0).then((blobUrl) => {
          if (blobUrl) el.setAttribute("poster", blobUrl);
        }),
      );
    }
  }

  for (const el of doc.querySelectorAll("img[srcset],source[srcset]")) {
    const entries = splitSrcset(el.getAttribute("srcset") ?? "");
    if (entries.some((entry) => isRelativePreviewRef(entry.url))) {
      jobs.push(
        Promise.all(
          entries.map(async (entry) => {
            if (!isRelativePreviewRef(entry.url)) return entry;
            const blobUrl = await loadAsset(entry.url, undefined, 0);
            return { url: blobUrl ?? entry.url, descriptor: entry.descriptor };
          }),
        ).then((next) => {
          el.setAttribute(
            "srcset",
            next.map((e) => (e.descriptor ? `${e.url} ${e.descriptor}` : e.url)).join(", "),
          );
        }),
      );
    }
  }

  for (const el of doc.querySelectorAll("image")) {
    const attr = el.hasAttribute("href")
      ? "href"
      : el.hasAttribute("xlink:href")
        ? "xlink:href"
        : null;
    const href = attr ? (el.getAttribute(attr) ?? "") : "";
    if (attr && isRelativePreviewRef(href)) {
      jobs.push(
        loadAsset(href, undefined, 0).then((blobUrl) => {
          if (blobUrl) el.setAttribute(attr, blobUrl);
        }),
      );
    }
  }

  for (const el of doc.querySelectorAll("style")) {
    const css = el.textContent ?? "";
    if (hasCssRelativeRef(css)) {
      jobs.push(
        rewriteCss(css, undefined, 0).then((next) => {
          el.textContent = next;
        }),
      );
    }
  }

  for (const el of doc.querySelectorAll("[style]")) {
    const css = el.getAttribute("style") ?? "";
    if (hasCssRelativeRef(css)) {
      jobs.push(
        rewriteCss(css, undefined, 0).then((next) => {
          el.setAttribute("style", next);
        }),
      );
    }
  }

  await Promise.all(jobs);

  const head =
    doc.head ??
    (() => {
      const created = doc.createElement("head");
      doc.documentElement.insertBefore(created, doc.documentElement.firstChild);
      return created;
    })();
  const meta = doc.createElement("meta");
  meta.setAttribute("http-equiv", "Content-Security-Policy");
  meta.setAttribute("content", HTML_PREVIEW_CSP);
  head.insertBefore(meta, head.firstChild);
  if (linkToken) {
    const script = doc.createElement("script");
    script.textContent = linkBridgeScript(linkToken).replace(/^<script>|<\/script>$/g, "");
    meta.insertAdjacentElement("afterend", script);
  }
  return { srcDoc: serializeDocument(doc), blobUrls };
}

type FullHtmlState = { url: string; html: string } | { url: string; error: string };

function createPreviewToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function HtmlPreview({
  content,
  truncated,
  size,
  rawUrl,
  title,
  onShowSource,
  resolveAsset,
  onOpenLink,
}: {
  content: string;
  truncated: boolean;
  size: number;
  rawUrl: string;
  title: string;
  onShowSource: () => void;
  resolveAsset?: PreviewAssetResolver;
  onOpenLink?: (href: string) => void;
}) {
  useLocale();
  const needsFetch = truncated && size < RAW_LIMIT;
  const overLimit = truncated && size >= RAW_LIMIT;
  const [fetched, setFetched] = useState<FullHtmlState>();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const resolveAssetRef = useRef(resolveAsset);
  resolveAssetRef.current = resolveAsset;
  const onOpenLinkRef = useRef(onOpenLink);
  onOpenLinkRef.current = onOpenLink;
  const hasAssetResolver = !!resolveAsset;
  const hasLinkHandler = !!onOpenLink;
  const linkToken = useMemo(
    () => (hasLinkHandler ? createPreviewToken() : undefined),
    [hasLinkHandler],
  );

  useEffect(() => {
    if (!hasLinkHandler || !linkToken) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as { type?: unknown; token?: unknown; href?: unknown } | null;
      if (
        !data ||
        data.type !== "yoke-html-preview-link" ||
        data.token !== linkToken ||
        typeof data.href !== "string"
      )
        return;
      if (isRelativePreviewRef(data.href)) onOpenLinkRef.current?.(data.href);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [hasLinkHandler, linkToken]);

  useEffect(() => {
    if (!needsFetch) return;
    const controller = new AbortController();
    fetch(rawUrl, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.statusText || `HTTP ${res.status}`);
        const text = await res.text();
        if (!controller.signal.aborted) setFetched({ url: rawUrl, html: text });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setFetched({
            url: rawUrl,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      });
    return () => controller.abort();
  }, [needsFetch, rawUrl]);

  const currentFetch = fetched?.url === rawUrl ? fetched : undefined;
  const html = needsFetch
    ? currentFetch && "html" in currentFetch
      ? currentFetch.html
      : undefined
    : content;

  const needsRewrite = useMemo(() => {
    if (html === undefined || !hasAssetResolver) return false;
    try {
      return documentHasRelativeAssets(new DOMParser().parseFromString(html, "text/html"));
    } catch {
      return false;
    }
  }, [html, hasAssetResolver]);

  const syncSrcDoc = useMemo(() => {
    if (html === undefined || needsRewrite) return undefined;
    const payload = linkToken ? CSP_META + linkBridgeScript(linkToken) : CSP_META;
    return injectHeadPayload(html, payload);
  }, [html, needsRewrite, linkToken]);

  const [rewritten, setRewritten] = useState<{ key: string; srcDoc: string }>();
  const rewriteKey = html === undefined ? "" : `${rawUrl}\0${linkToken ?? ""}\0${html}`;

  useEffect(() => {
    const resolver = resolveAssetRef.current;
    if (html === undefined || !needsRewrite || !resolver) return;
    const controller = new AbortController();
    let created: string[] = [];
    void rewriteHtmlRelativeAssets(html, resolver, controller.signal, linkToken).then(
      ({ srcDoc, blobUrls }) => {
        if (controller.signal.aborted) {
          for (const url of blobUrls) URL.revokeObjectURL(url);
          return;
        }
        created = blobUrls;
        setRewritten({ key: rewriteKey, srcDoc });
      },
    );
    return () => {
      controller.abort();
      for (const url of created) URL.revokeObjectURL(url);
    };
  }, [html, needsRewrite, hasAssetResolver, linkToken, rewriteKey]);

  const srcDoc = needsRewrite
    ? rewritten?.key === rewriteKey
      ? rewritten.srcDoc
      : undefined
    : syncSrcDoc;

  if (overLimit) {
    return (
      <div className="file-note">
        {uiText("html") + " "}
        {formatSize(size)}
        {" " + uiText("exceedsInlinePreviewLimit")}
        {formatSize(RAW_LIMIT)}
        {uiText("downloadToOpenLocallyOrSwitchTo")}{" "}
        <button type="button" className="fp-btn" onClick={onShowSource}>
          {uiText("source")}
        </button>
      </div>
    );
  }

  if ((needsFetch && !currentFetch) || (needsRewrite && srcDoc === undefined)) {
    return (
      <p className="file-note" role="status">
        {uiText("loadingFullHtmlPreview")}
      </p>
    );
  }

  if (needsFetch && currentFetch && "error" in currentFetch) {
    return (
      <div className="file-note file-error" role="alert">
        {uiText("couldNotLoadFullHtmlPreview") + " "}
        {currentFetch.error}{" "}
        <button type="button" className="fp-btn" onClick={onShowSource}>
          {uiText("source")}
        </button>
      </div>
    );
  }

  return (
    <div className="file-html">
      <iframe
        ref={iframeRef}
        className="file-html-frame"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        title={title}
      />
    </div>
  );
}
