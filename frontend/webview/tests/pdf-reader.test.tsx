import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { formatPdfAskSnippet } from "yoke-wire/protocol/pdf-study";
import {
  PDF_CHUNK_SIZE,
  PdfDocumentChangedError,
  coalesceChunkSpans,
  createMemoryPdfChunkCache,
  openCachedPdfSource,
} from "../src/panels/pdfCache";
import {
  addPdfBookmark,
  addPdfMarker,
  bindPendingPdfMarkers,
  commitPendingPdfAsks,
  getPdfStudyState,
  queuePendingPdfAsk,
  removePdfBookmark,
  renamePdfBookmark,
  resetPdfStudyTransientState,
  setPdfLastPage,
} from "../src/panels/pdfStudyStore";

vi.mock("pdfjs-dist", () => {
  class MockRangeTransport {
    length: number;
    initialData: Uint8Array | null;
    constructor(length: number, initialData: Uint8Array | null) {
      this.length = length;
      this.initialData = initialData;
    }
    onDataRange() {}
    requestDataRange() {}
    abort() {}
  }
  class MockTextLayer {
    container: HTMLElement;
    constructor(opts: { container: HTMLElement }) {
      this.container = opts.container;
    }
    render() {
      const span = document.createElement("span");
      span.textContent = "Attention is all you need";
      this.container.appendChild(span);
      return Promise.resolve();
    }
    cancel() {}
  }
  return {
    GlobalWorkerOptions: { workerSrc: "" },
    PDFDataRangeTransport: MockRangeTransport,
    TextLayer: MockTextLayer,
    getDocument: vi.fn(() => ({
      destroy: () => Promise.resolve(),
      promise: Promise.resolve({
        numPages: 3,
        getPage: vi.fn((n: number) =>
          Promise.resolve({
            getViewport: ({ scale }: { scale: number }) => ({
              width: 600 * scale,
              height: 800 * scale,
              scale,
            }),
            render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
            getTextContent: () => Promise.resolve({ items: [{ str: `Page ${n} text` }] }),
          }),
        ),
        getOutline: () =>
          Promise.resolve([
            { title: "Chapter 1", dest: [{ num: 1, gen: 0 }], items: [] },
            { title: "Chapter 2", dest: [{ num: 2, gen: 0 }], items: [] },
          ]),
        getDestination: () => Promise.resolve([{ num: 1, gen: 0 }]),
        getPageIndex: (ref: { num: number }) => Promise.resolve(ref.num - 1),
        destroy: () => Promise.resolve(),
      }),
    })),
  };
});

import { PdfReader } from "../src/panels/PdfReader";

function makePdfBuffer(size: number) {
  const buf = new Uint8Array(new ArrayBuffer(size));
  for (let i = 0; i < size; i++) buf[i] = i % 251;
  buf.set(new TextEncoder().encode("%PDF-1.7\n"), 0);
  return buf;
}

function makeRangeFetch(data: Uint8Array<ArrayBuffer>, getEtag: () => string) {
  const requests: string[] = [];
  const fn = vi.fn((_url: string, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("Range") ?? "";
    requests.push(range);
    const match = /^bytes=(\d+)-(\d+)$/.exec(range);
    if (!match) {
      return Promise.resolve(
        new Response(data, {
          status: 200,
          headers: { ETag: getEtag(), "X-File-Size": String(data.byteLength) },
        }),
      );
    }
    const start = Number(match[1]);
    const end = Math.min(Number(match[2]), data.byteLength - 1);
    const slice = data.slice(start, end + 1);
    return Promise.resolve(
      new Response(slice, {
        status: 206,
        headers: {
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes ${start}-${end}/${data.byteLength}`,
          "Content-Length": String(slice.byteLength),
          ETag: getEtag(),
          "X-File-Size": String(data.byteLength),
        },
      }),
    );
  });
  return { fetchImpl: fn as unknown as typeof fetch, requests };
}

beforeEach(() => {
  localStorage.clear();
  resetPdfStudyTransientState();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PdfChunkCache & Range transport", () => {
  it("coalesces adjacent chunk indices into bounded spans", () => {
    expect(coalesceChunkSpans([1, 2, 3, 6, 7], 10 * PDF_CHUNK_SIZE, PDF_CHUNK_SIZE)).toEqual([
      { start: PDF_CHUNK_SIZE, end: 4 * PDF_CHUNK_SIZE - 1 },
      { start: 6 * PDF_CHUNK_SIZE, end: 8 * PDF_CHUNK_SIZE - 1 },
    ]);
  });

  it("caches fetched byte ranges across reopens and invalidates on ETag change", async () => {
    const data = makePdfBuffer(PDF_CHUNK_SIZE * 4 + 123);
    let etag = 'W/"v1"';
    const { fetchImpl, requests } = makeRangeFetch(data, () => etag);
    const cache = createMemoryPdfChunkCache();

    const first = await openCachedPdfSource("/api/file/raw?path=a.pdf", "doc-a", {
      cache,
      fetchImpl,
    });
    expect(first.mode).toBe("range");
    if (first.mode !== "range") return;
    const part = await first.loadRange(PDF_CHUNK_SIZE, PDF_CHUNK_SIZE * 2 + 50);
    expect(part).toEqual(data.subarray(PDF_CHUNK_SIZE, PDF_CHUNK_SIZE * 2 + 50));
    expect(requests).toEqual([
      `bytes=0-${PDF_CHUNK_SIZE - 1}`,
      `bytes=${PDF_CHUNK_SIZE}-${PDF_CHUNK_SIZE * 3 - 1}`,
    ]);

    // Second open with same ETag serves cached chunks with 0 extra range fetches.
    const second = await openCachedPdfSource("/api/file/raw?path=a.pdf", "doc-a", {
      cache,
      fetchImpl,
    });
    expect(second.mode).toBe("range");
    if (second.mode !== "range") return;
    const beforeReRead = requests.length;
    const reRead = await second.loadRange(PDF_CHUNK_SIZE, PDF_CHUNK_SIZE * 2 + 50);
    expect(reRead).toEqual(data.subarray(PDF_CHUNK_SIZE, PDF_CHUNK_SIZE * 2 + 50));
    expect(requests.length).toBe(beforeReRead);

    // Changing ETag mid-read throws PdfDocumentChangedError and invalidates stale chunks.
    etag = 'W/"v2"';
    await expect(second.loadRange(PDF_CHUNK_SIZE * 3, data.byteLength)).rejects.toBeInstanceOf(
      PdfDocumentChangedError,
    );
  });

  it("caches full 200 responses from legacy servers", async () => {
    const data = makePdfBuffer(2048);
    const cache = createMemoryPdfChunkCache();
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        new Response(data, {
          status: 200,
          headers: { "X-File-Size": String(data.byteLength) },
        }),
      ),
    ) as unknown as typeof fetch;

    const opened = await openCachedPdfSource("/api/file/raw?path=legacy.pdf", "doc-legacy", {
      cache,
      fetchImpl,
    });
    expect(opened.mode).toBe("full");
    expect(opened.progress.complete).toBe(true);
  });
});

describe("pdfStudyStore", () => {
  it("persists bookmarks, lastPage, and binds pending Ask-AI drafts to sent messages", () => {
    const docKey = "doc-study";
    setPdfLastPage(docKey, 7);
    const bm = addPdfBookmark(docKey, 7, "Key Lemma");
    renamePdfBookmark(docKey, bm.id, "Lemma 2.1");
    expect(getPdfStudyState(docKey).bookmarks[0].label).toBe("Lemma 2.1");

    const snippet = formatPdfAskSnippet("paper.pdf", 7, undefined, "Let x be real");
    queuePendingPdfAsk("ws-1", {
      id: "ask-1",
      docKey,
      page: 7,
      yRatio: 0.35,
      quote: "Let x be real",
      snippet,
      createdAt: Date.now(),
    });
    commitPendingPdfAsks("ws-1", `${snippet}\nPlease explain`);
    const bound = bindPendingPdfMarkers("ws-1", [
      {
        id: "msg-42",
        kind: "user",
        content: `${snippet}\nPlease explain`,
        timestamp: Date.now(),
      },
    ]);
    expect(bound).toBe(1);
    const state = getPdfStudyState(docKey);
    expect(state.markers).toHaveLength(1);
    expect(state.markers[0]).toMatchObject({
      page: 7,
      yRatio: 0.35,
      workspaceId: "ws-1",
      messageId: "msg-42",
      promptPreview: "Please explain",
    });

    removePdfBookmark(docKey, bm.id);
    expect(getPdfStudyState(docKey).bookmarks).toHaveLength(0);
  });
});

describe("PdfReader UI", () => {
  it("renders outline, bookmarks, and jumps from margin marker to linked chat message", async () => {
    const data = makePdfBuffer(PDF_CHUNK_SIZE * 2);
    const { fetchImpl } = makeRangeFetch(data, () => 'W/"v1"');
    vi.stubGlobal("fetch", fetchImpl);

    const cache = createMemoryPdfChunkCache();
    addPdfMarker("doc-ui", {
      page: 1,
      yRatio: 0.4,
      quote: "Attention is all you need",
      promptPreview: "Why scaled dot-product?",
      workspaceId: "ws-1",
      messageId: "msg-99",
    });
    const onJumpToMessage = vi.fn();

    render(
      <PdfReader
        src="/api/file/raw?path=paper.pdf"
        docKey="doc-ui"
        path="paper.pdf"
        title="paper.pdf"
        cache={cache}
        onJumpToMessage={onJumpToMessage}
      />,
    );

    await waitFor(() => expect(screen.getByText("/ 3")).toBeTruthy());

    // Margin marker jumps straight to the linked chat message.
    const markerBtn = await screen.findByLabelText("Jump to message");
    fireEvent.click(markerBtn);
    expect(onJumpToMessage).toHaveBeenCalledWith("ws-1", "msg-99");

    // Open sidebar and inspect outline + bookmarks + Q&A tabs.
    fireEvent.click(screen.getByLabelText("Toggle PDF sidebar"));
    await waitFor(() => expect(screen.getByText("Chapter 1")).toBeTruthy());

    fireEvent.click(screen.getByRole("tab", { name: /Bookmarks/i }));
    fireEvent.click(screen.getByText("+ Add bookmark"));
    expect(getPdfStudyState("doc-ui").bookmarks).toHaveLength(1);

    fireEvent.click(screen.getByRole("tab", { name: /Q&A/i }));
    expect(screen.getByText("Why scaled dot-product?")).toBeTruthy();
  });
});
