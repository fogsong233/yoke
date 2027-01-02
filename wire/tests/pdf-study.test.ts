import { describe, expect, it } from "vitest";
import { RAW_CHUNK_LIMIT, fileEtag, isPdfBytes, parseByteRange } from "../src/protocol/files";
import {
  extractPromptPreview,
  formatPdfAskSnippet,
  normalizePdfDocKey,
  pdfStudyStateSchema,
} from "../src/protocol/pdf-study";

describe("byte range and ETag helpers", () => {
  it("parses explicit, open-ended, and suffix ranges and clamps chunks", () => {
    expect(parseByteRange("bytes=0-99", 1000)).toEqual({ start: 0, end: 99 });
    expect(parseByteRange("bytes=500-", 1000)).toEqual({ start: 500, end: 999 });
    expect(parseByteRange("bytes=-200", 1000)).toEqual({ start: 800, end: 999 });
    expect(parseByteRange("bytes=0-", RAW_CHUNK_LIMIT + 5000)).toEqual({
      start: 0,
      end: RAW_CHUNK_LIMIT - 1,
    });
    expect(parseByteRange(`bytes=-${RAW_CHUNK_LIMIT + 500}`, RAW_CHUNK_LIMIT + 5000)).toEqual({
      start: 5000,
      end: RAW_CHUNK_LIMIT + 4999,
    });
  });

  it("rejects malformed/multi-range headers and flags unsatisfiable ranges", () => {
    expect(parseByteRange(null, 100)).toBeNull();
    expect(parseByteRange("bytes=0-10, 20-30", 100)).toBeNull();
    expect(parseByteRange("items=0-10", 100)).toBeNull();
    expect(parseByteRange("bytes=-", 100)).toBeNull();
    expect(parseByteRange("bytes=100-200", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=50-10", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=0-0", 0)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=-0", 100)).toBe("unsatisfiable");
  });

  it("formats weak ETags and detects PDF magic bytes", () => {
    expect(fileEtag(1024, 1700000000123.9)).toBe('W/"1024-1700000000123"');
    expect(isPdfBytes(new TextEncoder().encode("%PDF-1.7\n"))).toBe(true);
    expect(isPdfBytes(new TextEncoder().encode("<html>hi</html>"))).toBe(false);
  });
});

describe("pdf-study protocol helpers", () => {
  it("formats ask snippets safely and normalizes doc keys", () => {
    const snippet = formatPdfAskSnippet("docs\\paper`v1.pdf", 12, 13, "Line A\r\n\r\nLine B");
    expect(snippet).toBe("`docs/paper v1.pdf:12-13`\n> Line A\n>\n> Line B\n");
    expect(formatPdfAskSnippet("paper.pdf", 4, undefined, "")).toBe("`paper.pdf:4`\n");
    expect(extractPromptPreview(`${snippet}\nExplain the proof`, snippet)).toBe(
      "Explain the proof",
    );
    expect(normalizePdfDocKey({ hostId: "win", scope: "ws-1", path: "docs\\sub//paper.pdf" })).toBe(
      '["win","ws-1","docs/sub/paper.pdf"]',
    );
  });

  it("validates study state schema", () => {
    const parsed = pdfStudyStateSchema.parse({
      lastPage: 5,
      scale: 1.25,
      bookmarks: [{ id: "b1", page: 5, label: "Theorem 1", createdAt: 1 }],
      markers: [
        {
          id: "m1",
          page: 5,
          yRatio: 0.42,
          quote: "q",
          promptPreview: "why?",
          workspaceId: "ws-1",
          messageId: "msg-1",
          createdAt: 2,
        },
      ],
    });
    expect(parsed.bookmarks[0].page).toBe(5);
    expect(parsed.markers[0].yRatio).toBe(0.42);
  });
});
