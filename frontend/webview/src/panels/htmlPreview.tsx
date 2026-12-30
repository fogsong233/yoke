import { t as uiText, useLocale } from "../i18n";
import { useEffect, useMemo, useState } from "react";
import { RAW_LIMIT } from "yoke-wire/protocol/files";
import { formatSize } from "../format";

export const HTML_PREVIEW_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none';";

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}" />`;

const LEADING_SAFE =
  /^(?:\uFEFF)?(?:\s|<!--[\s\S]*?-->)*(?:<!doctype[^>]*>(?:\s|<!--[\s\S]*?-->)*)?(?:<html(?:\s[^>]*)?>(?:\s|<!--[\s\S]*?-->)*)?(?:<head(?:\s[^>]*)?>)?/i;

export function isHtmlPath(path: string): boolean {
  return /\.html?$/i.test(path);
}

export function injectPreviewCsp(html: string): string {
  const match = LEADING_SAFE.exec(html);
  const at = match ? match[0].length : 0;
  return html.slice(0, at) + CSP_META + html.slice(at);
}

type FullHtmlState = { url: string; html: string } | { url: string; error: string };

export function HtmlPreview({
  content,
  truncated,
  size,
  rawUrl,
  title,
  onShowSource,
}: {
  content: string;
  truncated: boolean;
  size: number;
  rawUrl: string;
  title: string;
  onShowSource: () => void;
}) {
  useLocale();
  const needsFetch = truncated && size < RAW_LIMIT;
  const overLimit = truncated && size >= RAW_LIMIT;
  const [fetched, setFetched] = useState<FullHtmlState>();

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
  const srcDoc = useMemo(() => (html === undefined ? undefined : injectPreviewCsp(html)), [html]);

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

  if (needsFetch && !currentFetch) {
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
        className="file-html-frame"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        title={title}
      />
    </div>
  );
}
