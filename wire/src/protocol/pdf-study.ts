import { z } from "zod";

export const pdfBookmarkSchema = z.object({
  id: z.string().min(1).max(128),
  page: z.int().positive(),
  label: z.string().max(240),
  createdAt: z.number().finite(),
});

export type PdfBookmark = z.infer<typeof pdfBookmarkSchema>;

export const pdfAskMarkerSchema = z.object({
  id: z.string().min(1).max(128),
  page: z.int().positive(),
  yRatio: z.number().min(0).max(1),
  quote: z.string().max(4000),
  promptPreview: z.string().max(400),
  workspaceId: z.string().min(1).max(256),
  messageId: z.string().min(1).max(256),
  createdAt: z.number().finite(),
});

export type PdfAskMarker = z.infer<typeof pdfAskMarkerSchema>;

export const pdfPendingAskSchema = z.object({
  id: z.string().min(1).max(128),
  docKey: z.string().min(1).max(1024),
  page: z.int().positive(),
  yRatio: z.number().min(0).max(1),
  quote: z.string().max(4000),
  snippet: z.string().min(1).max(6000),
  createdAt: z.number().finite(),
});

export type PdfPendingAsk = z.infer<typeof pdfPendingAskSchema>;

export const pdfStudyStateSchema = z.object({
  lastPage: z.int().positive().default(1),
  scale: z.number().min(0.25).max(5).default(1),
  bookmarks: z.array(pdfBookmarkSchema).max(500).default([]),
  markers: z.array(pdfAskMarkerSchema).max(1000).default([]),
});

export type PdfStudyState = z.infer<typeof pdfStudyStateSchema>;

export function emptyPdfStudyState(): PdfStudyState {
  return { lastPage: 1, scale: 1, bookmarks: [], markers: [] };
}

export function normalizePdfDocKey(parts: {
  hostId?: string;
  scope: string;
  path: string;
}): string {
  const host = (parts.hostId ?? "center").trim();
  const normalizedPath = parts.path.replaceAll("\\", "/").replace(/\/+/g, "/").trim();
  return JSON.stringify([host, parts.scope, normalizedPath]);
}

export function formatPdfAskSnippet(
  path: string,
  page: number,
  endPage: number | undefined,
  quote: string,
): string {
  const safePath = path
    .replaceAll("\\", "/")
    .replace(/[`\r\n]/g, " ")
    .trim();
  const safePage = Math.max(1, Math.trunc(page));
  const safeEnd =
    endPage !== undefined && Number.isFinite(endPage) && Math.trunc(endPage) > safePage
      ? Math.trunc(endPage)
      : undefined;
  const where = `\`${safePath}:${safeEnd ? `${safePage}-${safeEnd}` : safePage}\``;
  const cleanQuote = quote.replaceAll("\r\n", "\n").replaceAll("\r", "\n").trim();
  if (!cleanQuote) return `${where}\n`;
  const quoted = cleanQuote
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"))
    .join("\n");
  return `${where}\n${quoted}\n`;
}

export function extractPromptPreview(content: string, snippet?: string): string {
  let rest = content;
  if (snippet && rest.includes(snippet.trim())) {
    rest = rest.replace(snippet.trim(), " ");
  }
  const compact = rest.replace(/\s+/g, " ").trim();
  return compact.slice(0, 200);
}
