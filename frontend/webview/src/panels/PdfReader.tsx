import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  GlobalWorkerOptions,
  PDFDataRangeTransport,
  TextLayer,
  getDocument,
  type PDFDocumentProxy,
  type RenderTask,
} from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PdfAskMarker, PdfBookmark } from "yoke-wire/protocol/pdf-study";
import { copyText } from "../chat/clipboard";
import { t as uiText, useLocale } from "../i18n";
import {
  PdfDocumentChangedError,
  defaultPdfChunkCache,
  openCachedPdfSource,
  type PdfCacheProgress,
  type PdfChunkCache,
} from "./pdfCache";
import {
  addPdfBookmark,
  removePdfBookmark,
  removePdfMarker,
  renamePdfBookmark,
  setPdfLastPage,
  setPdfScale,
  usePdfStudyState,
} from "./pdfStudyStore";
import "./pdf-reader.css";

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfAskPayload {
  docKey: string;
  path: string;
  page: number;
  yRatio: number;
  quote: string;
}

export interface PdfReaderProps {
  src: string;
  docKey: string;
  path: string;
  title: string;
  targetPage?: number;
  cache?: PdfChunkCache;
  onAskPdf?: (payload: PdfAskPayload) => void;
  onJumpToMessage?: (workspaceId: string, messageId: string) => void;
  onNotify?: (message: string) => void;
}

interface OutlineNode {
  id: string;
  title: string;
  page: number | null;
  children: OutlineNode[];
}

interface PageSelection {
  page: number;
  yRatio: number;
  quote: string;
  x: number;
  y: number;
}

class CachedRangeTransport extends PDFDataRangeTransport {
  private readonly loadRange: (begin: number, end: number) => Promise<Uint8Array>;
  private readonly onChanged: () => void;
  private aborted = false;

  constructor(
    length: number,
    initialData: Uint8Array,
    loadRange: (begin: number, end: number) => Promise<Uint8Array>,
    onChanged: () => void,
  ) {
    super(length, initialData, false);
    this.loadRange = loadRange;
    this.onChanged = onChanged;
  }

  override requestDataRange(begin: number, end: number) {
    void this.loadRange(begin, end).then(
      (chunk) => {
        if (!this.aborted) this.onDataRange(begin, chunk);
      },
      (err: unknown) => {
        if (this.aborted) return;
        if (err instanceof PdfDocumentChangedError) {
          this.aborted = true;
          this.onChanged();
          return;
        }
        this.onDataRange(begin, null);
      },
    );
  }

  override abort() {
    this.aborted = true;
  }
}

async function resolveOutlinePage(
  doc: PDFDocumentProxy,
  dest: string | unknown[] | null | undefined,
): Promise<number | null> {
  if (!dest) return null;
  try {
    const resolved = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(resolved) || !resolved[0]) return null;
    const ref = resolved[0] as Parameters<PDFDocumentProxy["getPageIndex"]>[0];
    return (await doc.getPageIndex(ref)) + 1;
  } catch {
    return null;
  }
}

interface RawOutlineItem {
  title?: string;
  dest?: string | unknown[] | null;
  items?: readonly RawOutlineItem[];
}

async function loadOutline(
  doc: PDFDocumentProxy,
  items: readonly RawOutlineItem[],
  prefix = "o",
): Promise<OutlineNode[]> {
  if (!items.length) return [];
  const nodes: OutlineNode[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const id = `${prefix}-${i}`;
    const page = await resolveOutlinePage(doc, item.dest);
    const children = item.items?.length ? await loadOutline(doc, item.items, id) : [];
    nodes.push({ id, title: item.title || "—", page, children });
  }
  return nodes;
}

export function PdfReader({
  src,
  docKey,
  path,
  title,
  targetPage,
  cache = defaultPdfChunkCache,
  onAskPdf,
  onJumpToMessage,
  onNotify,
}: PdfReaderProps) {
  useLocale();
  const study = usePdfStudyState(docKey);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [pageSizes, setPageSizes] = useState<Map<number, { width: number; height: number }>>(
    () => new Map(),
  );
  const [defaultSize, setDefaultSize] = useState({ width: 612, height: 792 });
  const [outline, setOutline] = useState<OutlineNode[]>([]);
  const [progress, setProgress] = useState<PdfCacheProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [currentPage, setCurrentPage] = useState(() => targetPage ?? study.lastPage ?? 1);
  const [pageInput, setPageInput] = useState(() => String(targetPage ?? study.lastPage ?? 1));
  const [scale, setScale] = useState(() => study.scale || 1);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<"outline" | "bookmarks" | "markers">("outline");
  const [visiblePages, setVisiblePages] = useState<Set<number>>(
    () => new Set([targetPage ?? study.lastPage ?? 1]),
  );
  const [selection, setSelection] = useState<PageSelection | null>(null);
  const [editingBookmark, setEditingBookmark] = useState<string | null>(null);
  const [bookmarkDraft, setBookmarkDraft] = useState("");
  const viewportRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef(new Map<number, HTMLDivElement>());
  const initialJumpDone = useRef(false);
  const changedRetried = useRef(false);

  useEffect(() => {
    changedRetried.current = false;
  }, [src, docKey]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    let loadingTask: ReturnType<typeof getDocument> | null = null;
    let transport: CachedRangeTransport | null = null;
    setLoading(true);
    setError(null);
    setDoc(null);
    setOutline([]);
    setPageSizes(new Map());

    const run = async () => {
      try {
        const opened = await openCachedPdfSource(src, docKey, {
          cache,
          signal: controller.signal,
          onProgress: (p) => {
            if (active) setProgress(p);
          },
        });
        if (!active) return;
        const baseParams = {
          cMapUrl: "./pdfjs/cmaps/",
          cMapPacked: true,
          standardFontDataUrl: "./pdfjs/standard_fonts/",
          disableAutoFetch: opened.mode === "range",
          disableStream: opened.mode === "range",
        };
        const task =
          opened.mode === "range"
            ? getDocument({
                ...baseParams,
                range: (transport = new CachedRangeTransport(
                  opened.totalSize,
                  opened.initialData,
                  opened.loadRange,
                  () => {
                    if (active && !changedRetried.current) {
                      changedRetried.current = true;
                      setReloadNonce((n) => n + 1);
                    }
                  },
                )),
              })
            : getDocument({ ...baseParams, data: opened.data });
        loadingTask = task;
        const pdf = await task.promise;
        if (!active) {
          void task.destroy();
          return;
        }
        const first = await pdf.getPage(1);
        const vp = first.getViewport({ scale: 1 });
        if (!active) return;
        setDefaultSize({ width: vp.width, height: vp.height });
        setPageSizes(new Map([[1, { width: vp.width, height: vp.height }]]));
        setNumPages(pdf.numPages);
        setDoc(pdf);
        setLoading(false);
        initialJumpDone.current = false;

        const rawOutline = await pdf.getOutline().catch(() => null);
        if (!active) return;
        const parsedOutline = await loadOutline(pdf, rawOutline ?? []);
        if (active) {
          setOutline(parsedOutline);
        }
      } catch (err: unknown) {
        if (!active || controller.signal.aborted) return;
        if (err instanceof PdfDocumentChangedError && !changedRetried.current) {
          changedRetried.current = true;
          setReloadNonce((n) => n + 1);
          return;
        }
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    };
    void run();

    return () => {
      active = false;
      controller.abort();
      transport?.abort();
      if (loadingTask) void loadingTask.destroy();
    };
  }, [src, docKey, cache, reloadNonce]);

  const jumpToPage = useCallback(
    (page: number) => {
      if (numPages <= 0) return;
      const target = Math.max(1, Math.min(numPages, Math.trunc(page)));
      setCurrentPage(target);
      setPageInput(String(target));
      setVisiblePages((prev) => {
        const next = new Set(prev);
        for (let p = Math.max(1, target - 1); p <= Math.min(numPages, target + 1); p++) next.add(p);
        return next;
      });
      const el = pageRefs.current.get(target);
      el?.scrollIntoView?.({ block: "start", behavior: "smooth" });
    },
    [numPages],
  );

  useEffect(() => {
    if (!doc || numPages <= 0 || initialJumpDone.current) return;
    initialJumpDone.current = true;
    const initial = Math.max(1, Math.min(numPages, targetPage ?? study.lastPage ?? 1));
    setCurrentPage(initial);
    setPageInput(String(initial));
    if (initial > 1) {
      requestAnimationFrame(() => {
        pageRefs.current.get(initial)?.scrollIntoView?.({ block: "start" });
      });
    }
  }, [doc, numPages, targetPage, study.lastPage]);

  useEffect(() => {
    if (targetPage && doc && numPages > 0 && initialJumpDone.current) {
      jumpToPage(targetPage);
    }
  }, [targetPage, doc, numPages, jumpToPage]);

  useEffect(() => {
    if (!numPages) return;
    const timer = setTimeout(() => setPdfLastPage(docKey, currentPage), 250);
    return () => clearTimeout(timer);
  }, [docKey, currentPage, numPages]);

  useEffect(() => {
    const root = viewportRef.current;
    if (!root || !numPages || typeof IntersectionObserver === "undefined") return;
    const ratios = new Map<number, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        let bestPage: number | null = null;
        let bestRatio = 0;
        setVisiblePages((prev) => {
          const next = new Set(prev);
          for (const entry of entries) {
            const page = Number((entry.target as HTMLElement).dataset.page);
            if (!page) continue;
            if (entry.isIntersecting) {
              ratios.set(page, entry.intersectionRatio);
              for (let p = Math.max(1, page - 1); p <= Math.min(numPages, page + 1); p++) {
                next.add(p);
              }
            } else {
              ratios.delete(page);
            }
          }
          for (const [page, ratio] of ratios) {
            if (ratio > bestRatio) {
              bestRatio = ratio;
              bestPage = page;
            }
          }
          const anchor = bestPage ?? currentPage;
          for (const p of [...next]) {
            if (Math.abs(p - anchor) > 4) next.delete(p);
          }
          return next;
        });
        if (bestPage !== null) {
          setCurrentPage(bestPage);
          setPageInput(String(bestPage));
        }
      },
      { root, rootMargin: "600px 0px", threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    for (const el of pageRefs.current.values()) observer.observe(el);
    return () => observer.disconnect();
  }, [numPages, currentPage]);

  const updateScale = useCallback(
    (next: number) => {
      const clamped = Math.max(0.4, Math.min(3.5, Number(next.toFixed(2))));
      setScale(clamped);
      setPdfScale(docKey, clamped);
    },
    [docKey],
  );

  const fitWidth = useCallback(() => {
    const root = viewportRef.current;
    if (!root) return;
    const width = Math.max(200, root.clientWidth - 64);
    updateScale(width / Math.max(1, defaultSize.width));
  }, [defaultSize.width, updateScale]);

  const updatePageSize = useCallback((page: number, width: number, height: number) => {
    setPageSizes((prev) => {
      const existing = prev.get(page);
      if (existing && existing.width === width && existing.height === height) return prev;
      const next = new Map(prev);
      next.set(page, { width, height });
      return next;
    });
  }, []);

  const readSelection = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelection(null);
      return;
    }
    const quote = sel.toString().replace(/\s+\n/g, "\n").trim();
    if (!quote) {
      setSelection(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const startNode =
      range.startContainer instanceof Element
        ? range.startContainer
        : range.startContainer.parentElement;
    const shell = startNode?.closest(".pdf-page-shell") as HTMLElement | null;
    if (!shell || !viewportRef.current?.contains(shell)) {
      setSelection(null);
      return;
    }
    const page = Number(shell.dataset.page);
    if (!page) return;
    const pageRect = shell.getBoundingClientRect();
    const rangeRect = range.getBoundingClientRect();
    const yRatio =
      pageRect.height > 0
        ? Math.max(0, Math.min(1, (rangeRect.top - pageRect.top) / pageRect.height))
        : 0;
    const x = Math.max(80, Math.min(window.innerWidth - 80, rangeRect.left + rangeRect.width / 2));
    const y = Math.max(48, rangeRect.top - 8);
    setSelection({ page, yRatio, quote: quote.slice(0, 4000), x, y });
  }, []);

  const markersByPage = useMemo(() => {
    const map = new Map<number, PdfAskMarker[]>();
    for (const marker of study.markers) {
      const list = map.get(marker.page) ?? [];
      list.push(marker);
      map.set(marker.page, list);
    }
    return map;
  }, [study.markers]);

  const currentBookmark = useMemo(
    () => study.bookmarks.find((b) => b.page === currentPage),
    [study.bookmarks, currentPage],
  );

  const toggleBookmark = () => {
    if (currentBookmark) removePdfBookmark(docKey, currentBookmark.id);
    else addPdfBookmark(docKey, currentPage, uiText("pdfPageNumber", { page: currentPage }));
  };

  const cacheLabel = useMemo(() => {
    if (!progress || progress.totalBytes <= 0) return null;
    if (progress.complete) return uiText("pdfCached");
    const percent = Math.min(99, Math.round((progress.cachedBytes / progress.totalBytes) * 100));
    return uiText("pdfCachedPercent", { percent });
  }, [progress]);

  const pages = useMemo(() => Array.from({ length: numPages }, (_, i) => i + 1), [numPages]);

  const renderOutline = (nodes: OutlineNode[], depth = 0) =>
    nodes.map((node) => (
      <div key={node.id}>
        <div className="pdf-outline-item" style={{ paddingLeft: depth * 12 }}>
          <button
            type="button"
            className="pdf-outline-link"
            aria-current={node.page === currentPage || undefined}
            disabled={node.page === null}
            title={node.title}
            onClick={() => {
              if (node.page !== null) jumpToPage(node.page);
            }}
          >
            {node.title}
          </button>
          {node.page !== null && <span className="pdf-cache-badge">{node.page}</span>}
        </div>
        {node.children.length > 0 && renderOutline(node.children, depth + 1)}
      </div>
    ));

  const submitPageInput = () => {
    const parsed = Number(pageInput);
    if (Number.isFinite(parsed) && parsed >= 1) jumpToPage(parsed);
    else setPageInput(String(currentPage));
  };

  return (
    <div className="pdf-reader" data-pdf-doc-key={docKey} data-pdf-src={src} aria-label={title}>
      <div className="pdf-toolbar">
        <div className="pdf-toolbar-group">
          <button
            type="button"
            className="pdf-btn"
            aria-pressed={sidebarOpen}
            aria-label={uiText("pdfToggleSidebar")}
            title={uiText("pdfToggleSidebar")}
            onClick={() => setSidebarOpen((open) => !open)}
          >
            {uiText("pdfOutline")}
          </button>
        </div>
        <div className="pdf-toolbar-group">
          <button
            type="button"
            className="pdf-btn"
            disabled={currentPage <= 1}
            aria-label={uiText("pdfPrevPage")}
            onClick={() => jumpToPage(currentPage - 1)}
          >
            ‹
          </button>
          <input
            className="pdf-page-input"
            aria-label={uiText("pdfPageNumber", { page: currentPage })}
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            onBlur={submitPageInput}
            onKeyDown={(e) => {
              if (e.key === "Enter") submitPageInput();
            }}
          />
          <span>/ {numPages || "—"}</span>
          <button
            type="button"
            className="pdf-btn"
            disabled={numPages === 0 || currentPage >= numPages}
            aria-label={uiText("pdfNextPage")}
            onClick={() => jumpToPage(currentPage + 1)}
          >
            ›
          </button>
        </div>
        <div className="pdf-toolbar-group">
          <button
            type="button"
            className="pdf-btn"
            aria-label={uiText("zoomOut")}
            onClick={() => updateScale(scale - 0.15)}
          >
            −
          </button>
          <span>{Math.round(scale * 100)}%</span>
          <button
            type="button"
            className="pdf-btn"
            aria-label={uiText("zoomIn")}
            onClick={() => updateScale(scale + 0.15)}
          >
            +
          </button>
          <button type="button" className="pdf-btn" onClick={fitWidth}>
            {uiText("pdfFitWidth")}
          </button>
        </div>
        <span className="pdf-toolbar-spacer" />
        <div className="pdf-toolbar-group">
          <button
            type="button"
            className="pdf-btn"
            disabled={numPages === 0}
            aria-pressed={Boolean(currentBookmark)}
            aria-label={
              currentBookmark
                ? uiText("pdfRemoveBookmark")
                : uiText("pdfBookmarkPage", { page: currentPage })
            }
            onClick={toggleBookmark}
          >
            {currentBookmark ? "★" : "☆"}
          </button>
          {cacheLabel && (
            <span className="pdf-cache-badge" data-complete={progress?.complete || undefined}>
              {cacheLabel}
            </span>
          )}
        </div>
      </div>

      <div className="pdf-body">
        {sidebarOpen && (
          <aside className="pdf-sidebar">
            <div className="pdf-sidebar-tabs" role="tablist">
              {(["outline", "bookmarks", "markers"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  className="pdf-sidebar-tab"
                  aria-selected={sidebarTab === tab}
                  onClick={() => setSidebarTab(tab)}
                >
                  {tab === "outline"
                    ? uiText("pdfOutline")
                    : tab === "bookmarks"
                      ? `${uiText("pdfBookmarks")}${study.bookmarks.length ? ` (${study.bookmarks.length})` : ""}`
                      : `${uiText("pdfMarkers")}${study.markers.length ? ` (${study.markers.length})` : ""}`}
                </button>
              ))}
            </div>
            <div className="pdf-sidebar-scroll">
              {sidebarTab === "outline" &&
                (outline.length ? (
                  renderOutline(outline)
                ) : (
                  <p className="pdf-sidebar-empty">{uiText("pdfNoOutline")}</p>
                ))}
              {sidebarTab === "bookmarks" && (
                <>
                  <button
                    type="button"
                    className="pdf-btn"
                    disabled={numPages === 0}
                    onClick={() =>
                      addPdfBookmark(
                        docKey,
                        currentPage,
                        uiText("pdfPageNumber", { page: currentPage }),
                      )
                    }
                  >
                    + {uiText("pdfAddBookmark")}
                  </button>
                  {study.bookmarks.length === 0 ? (
                    <p className="pdf-sidebar-empty">{uiText("pdfNoBookmarks")}</p>
                  ) : (
                    study.bookmarks.map((bookmark: PdfBookmark) => (
                      <div key={bookmark.id} className="pdf-list-card">
                        <div className="pdf-list-card-head">
                          {editingBookmark === bookmark.id ? (
                            <input
                              className="pdf-page-input"
                              style={{ width: "100%", textAlign: "left" }}
                              placeholder={uiText("pdfBookmarkLabelPlaceholder")}
                              value={bookmarkDraft}
                              autoFocus
                              onChange={(e) => setBookmarkDraft(e.target.value)}
                              onBlur={() => {
                                renamePdfBookmark(docKey, bookmark.id, bookmarkDraft);
                                setEditingBookmark(null);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  renamePdfBookmark(docKey, bookmark.id, bookmarkDraft);
                                  setEditingBookmark(null);
                                } else if (e.key === "Escape") {
                                  setEditingBookmark(null);
                                }
                              }}
                            />
                          ) : (
                            <button
                              type="button"
                              className="pdf-outline-link"
                              onClick={() => jumpToPage(bookmark.page)}
                            >
                              {bookmark.label}
                            </button>
                          )}
                          <span className="pdf-cache-badge">
                            {uiText("pdfShortPage", { page: bookmark.page })}
                          </span>
                        </div>
                        <div className="pdf-list-card-actions">
                          <button
                            type="button"
                            className="pdf-btn"
                            onClick={() => {
                              setEditingBookmark(bookmark.id);
                              setBookmarkDraft(bookmark.label);
                            }}
                          >
                            {uiText("pdfRenameBookmark")}
                          </button>
                          <button
                            type="button"
                            className="pdf-btn"
                            onClick={() => removePdfBookmark(docKey, bookmark.id)}
                          >
                            {uiText("pdfDeleteBookmark")}
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </>
              )}
              {sidebarTab === "markers" &&
                (study.markers.length === 0 ? (
                  <p className="pdf-sidebar-empty">{uiText("pdfNoMarkers")}</p>
                ) : (
                  study.markers.map((marker) => (
                    <div key={marker.id} className="pdf-list-card">
                      <div className="pdf-list-card-head">
                        <button
                          type="button"
                          className="pdf-outline-link"
                          onClick={() => jumpToPage(marker.page)}
                        >
                          {marker.promptPreview || uiText("pdfPageNumber", { page: marker.page })}
                        </button>
                        <span className="pdf-cache-badge">
                          {uiText("pdfShortPage", { page: marker.page })}
                        </span>
                      </div>
                      {marker.quote && <div className="pdf-list-card-quote">{marker.quote}</div>}
                      <div className="pdf-list-card-actions">
                        {onJumpToMessage && (
                          <button
                            type="button"
                            className="pdf-btn"
                            onClick={() => onJumpToMessage(marker.workspaceId, marker.messageId)}
                          >
                            {uiText("pdfJumpToMessage")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="pdf-btn"
                          onClick={() => removePdfMarker(docKey, marker.id)}
                        >
                          {uiText("pdfDeleteMarker")}
                        </button>
                      </div>
                    </div>
                  ))
                ))}
            </div>
          </aside>
        )}

        <div
          className="pdf-viewport"
          ref={viewportRef}
          onMouseUp={readSelection}
          onKeyUp={readSelection}
        >
          {loading && <div className="pdf-status">{uiText("pdfLoading")}</div>}
          {error && (
            <div className="pdf-status pdf-status-error">
              {uiText("pdfLoadFailed", { reason: error })}
            </div>
          )}
          {doc &&
            pages.map((pageNumber) => {
              const size = pageSizes.get(pageNumber) ?? defaultSize;
              const pageMarkers = markersByPage.get(pageNumber) ?? [];
              return (
                <PdfPageView
                  key={pageNumber}
                  doc={doc}
                  pageNumber={pageNumber}
                  width={size.width * scale}
                  height={size.height * scale}
                  scale={scale}
                  active={visiblePages.has(pageNumber) || Math.abs(pageNumber - currentPage) <= 1}
                  markers={pageMarkers}
                  onSize={updatePageSize}
                  onJumpToMessage={onJumpToMessage}
                  registerRef={(el) => {
                    if (el) pageRefs.current.set(pageNumber, el);
                    else pageRefs.current.delete(pageNumber);
                  }}
                />
              );
            })}
        </div>
      </div>

      {selection && (
        <div
          className="pdf-selection-popover"
          style={{ left: selection.x, top: selection.y }}
          role="toolbar"
        >
          {onAskPdf && (
            <button
              type="button"
              className="pdf-btn"
              onClick={() => {
                onAskPdf({
                  docKey,
                  path,
                  page: selection.page,
                  yRatio: selection.yRatio,
                  quote: selection.quote,
                });
                setSelection(null);
                window.getSelection()?.removeAllRanges();
              }}
            >
              {uiText("pdfAskAi")}
            </button>
          )}
          <button
            type="button"
            className="pdf-btn"
            onClick={() => {
              addPdfBookmark(docKey, selection.page, selection.quote.slice(0, 60));
              setSelection(null);
              window.getSelection()?.removeAllRanges();
            }}
          >
            {uiText("pdfBookmarks")}
          </button>
          <button
            type="button"
            className="pdf-btn"
            onClick={() => {
              void copyText(selection.quote).then((ok) => {
                if (ok) onNotify?.(uiText("copied"));
              });
              setSelection(null);
            }}
          >
            {uiText("copy")}
          </button>
        </div>
      )}
    </div>
  );
}

function PdfPageView({
  doc,
  pageNumber,
  width,
  height,
  scale,
  active,
  markers,
  onSize,
  onJumpToMessage,
  registerRef,
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  width: number;
  height: number;
  scale: number;
  active: boolean;
  markers: PdfAskMarker[];
  onSize: (page: number, width: number, height: number) => void;
  onJumpToMessage?: (workspaceId: string, messageId: string) => void;
  registerRef: (el: HTMLDivElement | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const textDiv = textLayerRef.current;
    if (!active) {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      if (textDiv) textDiv.replaceChildren();
      return;
    }
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayer: TextLayer | null = null;

    const render = async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled) return;
        const unit = page.getViewport({ scale: 1 });
        onSize(pageNumber, unit.width, unit.height);
        const vp = page.getViewport({ scale });
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const ctx = canvas?.getContext("2d");
        if (canvas && ctx) {
          canvas.width = Math.max(1, Math.floor(vp.width * dpr));
          canvas.height = Math.max(1, Math.floor(vp.height * dpr));
          canvas.style.width = `${vp.width}px`;
          canvas.style.height = `${vp.height}px`;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          renderTask = page.render({ canvas, canvasContext: ctx, viewport: vp });
          await renderTask.promise;
        }
        if (cancelled || !textDiv) return;
        textDiv.replaceChildren();
        textDiv.style.setProperty("--total-scale-factor", String(vp.scale));
        const textContent = await page.getTextContent();
        if (cancelled) return;
        textLayer = new TextLayer({
          textContentSource: textContent,
          container: textDiv,
          viewport: vp,
        });
        await textLayer.render();
      } catch {
        // Cancelled or interrupted render when scrolling/zooming.
      }
    };
    void render();

    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [doc, pageNumber, scale, active, onSize]);

  return (
    <div
      className="pdf-page-shell"
      data-page={pageNumber}
      ref={registerRef}
      style={{ width, height }}
    >
      <canvas className="pdf-page-canvas" ref={canvasRef} />
      <div className="pdf-text-layer" ref={textLayerRef} />
      <span className="pdf-page-number-badge">{pageNumber}</span>
      {markers.map((marker, idx) => (
        <button
          key={marker.id}
          type="button"
          className="pdf-margin-marker"
          data-marker-id={marker.id}
          style={{
            top: `${Math.max(4, Math.min(96, marker.yRatio * 100 + idx * 0.5))}%`,
          }}
          title={[marker.promptPreview, marker.quote].filter(Boolean).join("\n")}
          aria-label={uiText("pdfJumpToMessage")}
          onClick={() => onJumpToMessage?.(marker.workspaceId, marker.messageId)}
        >
          ?
        </button>
      ))}
    </div>
  );
}
