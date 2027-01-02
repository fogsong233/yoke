import { useEffect, useState } from "react";
import {
  emptyPdfStudyState,
  extractPromptPreview,
  pdfStudyStateSchema,
  type PdfAskMarker,
  type PdfBookmark,
  type PdfPendingAsk,
  type PdfStudyState,
} from "yoke-wire/protocol/pdf-study";

const PREFIX = "yoke.pdf.study.";
const listeners = new Map<string, Set<() => void>>();

interface AwaitingEchoAsk extends PdfPendingAsk {
  promptPreview: string;
  sentAt: number;
}

const pendingByWorkspace = new Map<string, PdfPendingAsk[]>();
const awaitingByWorkspace = new Map<string, AwaitingEchoAsk[]>();

function storageKey(docKey: string) {
  return PREFIX + docKey;
}

function notify(docKey: string) {
  const subs = listeners.get(docKey);
  if (!subs) return;
  for (const fn of subs) fn();
}

export function getPdfStudyState(docKey: string): PdfStudyState {
  try {
    const raw = localStorage.getItem(storageKey(docKey));
    if (!raw) return emptyPdfStudyState();
    return pdfStudyStateSchema.parse(JSON.parse(raw));
  } catch {
    return emptyPdfStudyState();
  }
}

function writePdfStudyState(docKey: string, state: PdfStudyState): PdfStudyState {
  const validated = pdfStudyStateSchema.parse(state);
  try {
    localStorage.setItem(storageKey(docKey), JSON.stringify(validated));
  } catch {
    // Ignore quota or storage restriction failures.
  }
  notify(docKey);
  return validated;
}

export function subscribePdfStudyState(docKey: string, listener: () => void): () => void {
  let set = listeners.get(docKey);
  if (!set) {
    set = new Set();
    listeners.set(docKey, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) listeners.delete(docKey);
  };
}

export function usePdfStudyState(docKey: string): PdfStudyState {
  const [state, setState] = useState<PdfStudyState>(() => getPdfStudyState(docKey));
  useEffect(() => {
    setState(getPdfStudyState(docKey));
    return subscribePdfStudyState(docKey, () => setState(getPdfStudyState(docKey)));
  }, [docKey]);
  return state;
}

export function setPdfLastPage(docKey: string, page: number) {
  const current = getPdfStudyState(docKey);
  const nextPage = Math.max(1, Math.trunc(page));
  if (current.lastPage === nextPage) return current;
  return writePdfStudyState(docKey, { ...current, lastPage: nextPage });
}

export function setPdfScale(docKey: string, scale: number) {
  const current = getPdfStudyState(docKey);
  const clamped = Math.max(0.25, Math.min(5, Number(scale.toFixed(2))));
  if (current.scale === clamped) return current;
  return writePdfStudyState(docKey, { ...current, scale: clamped });
}

export function addPdfBookmark(docKey: string, page: number, label: string): PdfBookmark {
  const current = getPdfStudyState(docKey);
  const safePage = Math.max(1, Math.trunc(page));
  const bookmark: PdfBookmark = {
    id: crypto.randomUUID(),
    page: safePage,
    label: label.trim().slice(0, 240) || `Page ${safePage}`,
    createdAt: Date.now(),
  };
  writePdfStudyState(docKey, {
    ...current,
    bookmarks: [...current.bookmarks, bookmark].sort(
      (a, b) => a.page - b.page || a.createdAt - b.createdAt,
    ),
  });
  return bookmark;
}

export function renamePdfBookmark(docKey: string, bookmarkId: string, label: string) {
  const current = getPdfStudyState(docKey);
  const trimmed = label.trim().slice(0, 240);
  if (!trimmed) return current;
  return writePdfStudyState(docKey, {
    ...current,
    bookmarks: current.bookmarks.map((b) => (b.id === bookmarkId ? { ...b, label: trimmed } : b)),
  });
}

export function removePdfBookmark(docKey: string, bookmarkId: string) {
  const current = getPdfStudyState(docKey);
  return writePdfStudyState(docKey, {
    ...current,
    bookmarks: current.bookmarks.filter((b) => b.id !== bookmarkId),
  });
}

export function addPdfMarker(
  docKey: string,
  marker: Omit<PdfAskMarker, "id" | "createdAt"> & { id?: string; createdAt?: number },
): PdfAskMarker {
  const current = getPdfStudyState(docKey);
  const duplicate = current.markers.find(
    (m) =>
      m.workspaceId === marker.workspaceId &&
      m.messageId === marker.messageId &&
      m.page === marker.page,
  );
  if (duplicate) return duplicate;
  const entry: PdfAskMarker = {
    id: marker.id ?? crypto.randomUUID(),
    page: Math.max(1, Math.trunc(marker.page)),
    yRatio: Math.max(0, Math.min(1, marker.yRatio)),
    quote: marker.quote.slice(0, 4000),
    promptPreview: marker.promptPreview.slice(0, 400),
    workspaceId: marker.workspaceId,
    messageId: marker.messageId,
    createdAt: marker.createdAt ?? Date.now(),
  };
  writePdfStudyState(docKey, {
    ...current,
    markers: [...current.markers, entry].sort((a, b) => a.page - b.page || a.yRatio - b.yRatio),
  });
  return entry;
}

export function removePdfMarker(docKey: string, markerId: string) {
  const current = getPdfStudyState(docKey);
  return writePdfStudyState(docKey, {
    ...current,
    markers: current.markers.filter((m) => m.id !== markerId),
  });
}

export function queuePendingPdfAsk(workspaceId: string, ask: PdfPendingAsk) {
  const list = pendingByWorkspace.get(workspaceId) ?? [];
  const next = [...list.filter((item) => item.id !== ask.id), ask].slice(-20);
  pendingByWorkspace.set(workspaceId, next);
}

export function getPendingPdfAsks(workspaceId: string): PdfPendingAsk[] {
  return [...(pendingByWorkspace.get(workspaceId) ?? [])];
}

export function clearPendingPdfAsks(workspaceId: string) {
  pendingByWorkspace.delete(workspaceId);
}

export function commitPendingPdfAsks(workspaceId: string, sentContent: string) {
  const pending = pendingByWorkspace.get(workspaceId);
  if (!pending?.length) return;
  pendingByWorkspace.delete(workspaceId);
  const now = Date.now();
  const matched = pending.filter((ask) => sentContent.includes(ask.snippet.trim()));
  if (!matched.length) return;
  const awaiting = awaitingByWorkspace.get(workspaceId) ?? [];
  for (const ask of matched) {
    awaiting.push({
      ...ask,
      promptPreview: extractPromptPreview(sentContent, ask.snippet),
      sentAt: now,
    });
  }
  awaitingByWorkspace.set(workspaceId, awaiting.slice(-40));
}

export function bindPendingPdfMarkers(
  workspaceId: string,
  messages: Array<{ id: string; kind: string; content: string; from?: unknown; timestamp: number }>,
): number {
  const awaiting = awaitingByWorkspace.get(workspaceId);
  if (!awaiting?.length) return 0;
  const remaining: AwaitingEchoAsk[] = [];
  let bound = 0;
  for (const ask of awaiting) {
    const match = [...messages]
      .reverse()
      .find(
        (m) =>
          m.kind === "user" &&
          !m.from &&
          m.timestamp >= ask.sentAt - 60_000 &&
          m.content.includes(ask.snippet.trim()),
      );
    if (match) {
      addPdfMarker(ask.docKey, {
        id: ask.id,
        page: ask.page,
        yRatio: ask.yRatio,
        quote: ask.quote,
        promptPreview: ask.promptPreview,
        workspaceId,
        messageId: match.id,
        createdAt: match.timestamp,
      });
      bound++;
    } else if (Date.now() - ask.sentAt < 10 * 60_000) {
      remaining.push(ask);
    }
  }
  if (remaining.length) awaitingByWorkspace.set(workspaceId, remaining);
  else awaitingByWorkspace.delete(workspaceId);
  return bound;
}

export function resetPdfStudyTransientState() {
  pendingByWorkspace.clear();
  awaitingByWorkspace.clear();
}
