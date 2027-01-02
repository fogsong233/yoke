import { RAW_CHUNK_LIMIT } from "yoke-wire/protocol/files";

export const PDF_CHUNK_SIZE = 64 * 1024;
const MAX_FETCH_SPAN = Math.min(1024 * 1024, RAW_CHUNK_LIMIT);
const MAX_CACHE_BYTES = 128 * 1024 * 1024;
const DB_NAME = "yoke.pdf.cache";
const DB_VERSION = 1;
const DOC_STORE = "docs";
const CHUNK_STORE = "chunks";

export interface PdfCacheProgress {
  cachedBytes: number;
  totalBytes: number;
  complete: boolean;
}

export interface PdfDocRecord {
  docKey: string;
  etag: string;
  size: number;
  chunkSize: number;
  cachedIndices: number[];
  cachedBytes: number;
  lastAccessAt: number;
}

export class PdfDocumentChangedError extends Error {
  constructor() {
    super("PDF changed on disk");
    this.name = "PdfDocumentChangedError";
  }
}

interface ChunkBackend {
  getDoc(docKey: string): Promise<PdfDocRecord | undefined>;
  listDocs(): Promise<PdfDocRecord[]>;
  putDoc(doc: PdfDocRecord): Promise<void>;
  deleteDoc(docKey: string): Promise<void>;
  getChunks(docKey: string, indices: number[]): Promise<Map<number, Uint8Array>>;
  putChunks(docKey: string, chunks: Array<[number, Uint8Array]>): Promise<void>;
  deleteChunksForDoc(docKey: string, knownIndices: number[]): Promise<void>;
}

function chunkKey(docKey: string, index: number) {
  return `${docKey}\u0000${index}`;
}

class MemoryChunkBackend implements ChunkBackend {
  private readonly docs = new Map<string, PdfDocRecord>();
  private readonly chunks = new Map<string, Uint8Array>();

  getDoc(docKey: string): Promise<PdfDocRecord | undefined> {
    const doc = this.docs.get(docKey);
    return Promise.resolve(doc ? { ...doc, cachedIndices: [...doc.cachedIndices] } : undefined);
  }

  listDocs(): Promise<PdfDocRecord[]> {
    return Promise.resolve(
      [...this.docs.values()].map((doc) => ({ ...doc, cachedIndices: [...doc.cachedIndices] })),
    );
  }

  putDoc(doc: PdfDocRecord): Promise<void> {
    this.docs.set(doc.docKey, { ...doc, cachedIndices: [...doc.cachedIndices] });
    return Promise.resolve();
  }

  deleteDoc(docKey: string): Promise<void> {
    this.docs.delete(docKey);
    return Promise.resolve();
  }

  getChunks(docKey: string, indices: number[]): Promise<Map<number, Uint8Array>> {
    const result = new Map<number, Uint8Array>();
    for (const idx of indices) {
      const data = this.chunks.get(chunkKey(docKey, idx));
      if (data) result.set(idx, data);
    }
    return Promise.resolve(result);
  }

  putChunks(docKey: string, entries: Array<[number, Uint8Array]>): Promise<void> {
    for (const [idx, data] of entries) {
      this.chunks.set(chunkKey(docKey, idx), data.slice());
    }
    return Promise.resolve();
  }

  deleteChunksForDoc(docKey: string, knownIndices: number[]): Promise<void> {
    for (const idx of knownIndices) this.chunks.delete(chunkKey(docKey, idx));
    const prefix = `${docKey}\u0000`;
    for (const key of this.chunks.keys()) {
      if (key.startsWith(prefix)) this.chunks.delete(key);
    }
    return Promise.resolve();
  }
}

class IndexedDbChunkBackend implements ChunkBackend {
  private opening?: Promise<IDBDatabase>;

  private open(): Promise<IDBDatabase> {
    return (this.opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DOC_STORE)) {
          db.createObjectStore(DOC_STORE, { keyPath: "docKey" });
        }
        if (!db.objectStoreNames.contains(CHUNK_STORE)) {
          db.createObjectStore(CHUNK_STORE);
        }
      };
      req.onerror = () => reject(req.error ?? new Error("IndexedDB unavailable"));
      req.onblocked = () => reject(new Error("IndexedDB blocked"));
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          this.opening = undefined;
        };
        db.onclose = () => {
          this.opening = undefined;
        };
        resolve(db);
      };
    }).catch((err: unknown) => {
      this.opening = undefined;
      throw err;
    }));
  }

  async getDoc(docKey: string): Promise<PdfDocRecord | undefined> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction(DOC_STORE).objectStore(DOC_STORE).get(docKey);
      req.onsuccess = () => resolve(req.result as PdfDocRecord | undefined);
      req.onerror = () => reject(req.error ?? new Error("Failed reading PDF cache metadata"));
    });
  }

  async listDocs(): Promise<PdfDocRecord[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction(DOC_STORE).objectStore(DOC_STORE).getAll();
      req.onsuccess = () => resolve((req.result as PdfDocRecord[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error("Failed listing PDF cache"));
    });
  }

  async putDoc(doc: PdfDocRecord): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(DOC_STORE, "readwrite");
      tx.objectStore(DOC_STORE).put(doc);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed writing PDF cache metadata"));
    });
  }

  async deleteDoc(docKey: string): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(DOC_STORE, "readwrite");
      tx.objectStore(DOC_STORE).delete(docKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed deleting PDF cache metadata"));
    });
  }

  async getChunks(docKey: string, indices: number[]): Promise<Map<number, Uint8Array>> {
    const db = await this.open();
    const out = new Map<number, Uint8Array>();
    if (!indices.length) return out;
    await new Promise<void>((resolve, reject) => {
      const store = db.transaction(CHUNK_STORE).objectStore(CHUNK_STORE);
      for (const idx of indices) {
        const req = store.get(chunkKey(docKey, idx));
        req.onsuccess = () => {
          const val: unknown = req.result;
          if (val instanceof Uint8Array) out.set(idx, val);
          else if (val instanceof ArrayBuffer) out.set(idx, new Uint8Array(val));
        };
      }
      store.transaction.oncomplete = () => resolve();
      store.transaction.onerror = () =>
        reject(store.transaction.error ?? new Error("Failed reading PDF chunks"));
    });
    return out;
  }

  async putChunks(docKey: string, entries: Array<[number, Uint8Array]>): Promise<void> {
    if (!entries.length) return;
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CHUNK_STORE, "readwrite");
      const store = tx.objectStore(CHUNK_STORE);
      for (const [idx, data] of entries) {
        store.put(data.slice(), chunkKey(docKey, idx));
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed storing PDF chunks"));
    });
  }

  async deleteChunksForDoc(docKey: string, knownIndices: number[]): Promise<void> {
    if (!knownIndices.length) return;
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CHUNK_STORE, "readwrite");
      const store = tx.objectStore(CHUNK_STORE);
      for (const idx of knownIndices) store.delete(chunkKey(docKey, idx));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed clearing PDF chunks"));
    });
  }
}

export class PdfChunkCache {
  private readonly backend: ChunkBackend;
  private readonly maxBytes: number;
  readonly chunkSize: number;

  constructor(options?: { backend?: ChunkBackend; maxBytes?: number; chunkSize?: number }) {
    this.backend =
      options?.backend ??
      (typeof indexedDB !== "undefined" ? new IndexedDbChunkBackend() : new MemoryChunkBackend());
    this.maxBytes = options?.maxBytes ?? MAX_CACHE_BYTES;
    this.chunkSize = options?.chunkSize ?? PDF_CHUNK_SIZE;
  }

  async prepare(docKey: string, etag: string, size: number): Promise<PdfDocRecord> {
    const existing = await this.backend.getDoc(docKey).catch(() => undefined);
    const now = Date.now();
    if (
      existing &&
      existing.etag === etag &&
      existing.size === size &&
      existing.chunkSize === this.chunkSize
    ) {
      const updated: PdfDocRecord = { ...existing, lastAccessAt: now };
      await this.backend.putDoc(updated).catch(() => {});
      return updated;
    }
    if (existing) {
      await this.backend.deleteChunksForDoc(docKey, existing.cachedIndices).catch(() => {});
    }
    const fresh: PdfDocRecord = {
      docKey,
      etag,
      size,
      chunkSize: this.chunkSize,
      cachedIndices: [],
      cachedBytes: 0,
      lastAccessAt: now,
    };
    await this.backend.putDoc(fresh).catch(() => {});
    return fresh;
  }

  async getChunks(docKey: string, indices: number[]): Promise<Map<number, Uint8Array>> {
    return this.backend.getChunks(docKey, indices).catch(() => new Map());
  }

  async storeRange(
    docKey: string,
    etag: string,
    totalSize: number,
    startByte: number,
    data: Uint8Array,
  ): Promise<PdfCacheProgress> {
    const doc = await this.prepare(docKey, etag, totalSize);
    const entries: Array<[number, Uint8Array]> = [];
    const seen = new Set(doc.cachedIndices);
    let addedBytes = 0;

    // Only persist complete aligned chunks (or the final tail chunk of the file).
    let offset = 0;
    while (offset < data.byteLength) {
      const absStart = startByte + offset;
      const chunkIdx = Math.floor(absStart / this.chunkSize);
      const chunkStart = chunkIdx * this.chunkSize;
      const expectedLen = Math.min(this.chunkSize, totalSize - chunkStart);
      const availableEnd = Math.min(data.byteLength, chunkStart + expectedLen - startByte);
      const isAlignedStart = absStart === chunkStart;
      const sliceLen = availableEnd - offset;
      if (isAlignedStart && sliceLen === expectedLen) {
        if (!seen.has(chunkIdx)) {
          entries.push([chunkIdx, data.subarray(offset, availableEnd)]);
          seen.add(chunkIdx);
          addedBytes += expectedLen;
        }
      }
      offset = availableEnd > offset ? availableEnd : offset + this.chunkSize;
    }

    if (entries.length) {
      await this.backend.putChunks(docKey, entries).catch(() => {});
      const next: PdfDocRecord = {
        ...doc,
        cachedIndices: [...seen].sort((a, b) => a - b),
        cachedBytes: Math.min(totalSize, doc.cachedBytes + addedBytes),
        lastAccessAt: Date.now(),
      };
      await this.backend.putDoc(next).catch(() => {});
      await this.evict(docKey).catch(() => {});
      return {
        cachedBytes: next.cachedBytes,
        totalBytes: totalSize,
        complete: next.cachedBytes >= totalSize,
      };
    }

    return {
      cachedBytes: doc.cachedBytes,
      totalBytes: totalSize,
      complete: doc.cachedBytes >= totalSize,
    };
  }

  private async evict(activeDocKey: string): Promise<void> {
    const docs = await this.backend.listDocs();
    let total = docs.reduce((sum, doc) => sum + doc.cachedBytes, 0);
    if (total <= this.maxBytes) return;
    const candidates = docs
      .filter((doc) => doc.docKey !== activeDocKey)
      .sort((a, b) => a.lastAccessAt - b.lastAccessAt);
    for (const victim of candidates) {
      if (total <= this.maxBytes) break;
      await this.backend.deleteChunksForDoc(victim.docKey, victim.cachedIndices);
      await this.backend.deleteDoc(victim.docKey);
      total -= victim.cachedBytes;
    }
  }
}

export function createMemoryPdfChunkCache(options?: { maxBytes?: number; chunkSize?: number }) {
  return new PdfChunkCache({
    backend: new MemoryChunkBackend(),
    maxBytes: options?.maxBytes,
    chunkSize: options?.chunkSize,
  });
}

export const defaultPdfChunkCache = new PdfChunkCache();

export function coalesceChunkSpans(
  missingIndices: number[],
  totalSize: number,
  chunkSize = PDF_CHUNK_SIZE,
  maxSpanBytes = MAX_FETCH_SPAN,
): Array<{ start: number; end: number }> {
  if (!missingIndices.length) return [];
  const sorted = [...new Set(missingIndices)].sort((a, b) => a - b);
  const maxChunks = Math.max(1, Math.floor(maxSpanBytes / chunkSize));
  const spans: Array<{ start: number; end: number }> = [];
  let runStart = sorted[0];
  let runEnd = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const idx = sorted[i];
    if (idx === runEnd + 1 && idx - runStart + 1 <= maxChunks) {
      runEnd = idx;
    } else {
      spans.push({
        start: runStart * chunkSize,
        end: Math.min(totalSize - 1, (runEnd + 1) * chunkSize - 1),
      });
      runStart = idx;
      runEnd = idx;
    }
  }
  spans.push({
    start: runStart * chunkSize,
    end: Math.min(totalSize - 1, (runEnd + 1) * chunkSize - 1),
  });
  return spans;
}

function parseContentRangeTotal(header: string | null): number | undefined {
  if (!header) return undefined;
  const match = /^bytes\s+\d+-\d+\/(\d+)$/i.exec(header.trim());
  return match ? Number(match[1]) : undefined;
}

export type OpenedPdfSource =
  | {
      mode: "range";
      totalSize: number;
      etag: string;
      initialData: Uint8Array;
      loadRange: (begin: number, end: number) => Promise<Uint8Array>;
      progress: PdfCacheProgress;
    }
  | {
      mode: "full";
      totalSize: number;
      etag: string;
      data: Uint8Array;
      progress: PdfCacheProgress;
    };

export async function openCachedPdfSource(
  url: string,
  docKey: string,
  options?: {
    cache?: PdfChunkCache;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    onProgress?: (progress: PdfCacheProgress) => void;
  },
): Promise<OpenedPdfSource> {
  const cache = options?.cache ?? defaultPdfChunkCache;
  const doFetch = options?.fetchImpl ?? fetch;
  const signal = options?.signal;
  const firstEnd = cache.chunkSize - 1;

  const probe = await doFetch(url, {
    method: "GET",
    headers: { Range: `bytes=0-${firstEnd}` },
    credentials: "same-origin",
    signal,
  });
  if (!probe.ok) {
    throw new Error(`HTTP ${probe.status}`);
  }
  const headerEtag = probe.headers.get("ETag") ?? "";
  const fileSizeHeader = probe.headers.get("X-File-Size");
  const acceptRanges = probe.headers.get("Accept-Ranges")?.toLowerCase() === "bytes";
  const contentRangeTotal = parseContentRangeTotal(probe.headers.get("Content-Range"));

  if (probe.status === 206 && contentRangeTotal !== undefined) {
    const initialData = new Uint8Array(await probe.arrayBuffer());
    const etag = headerEtag || `size-${contentRangeTotal}`;
    const progress = await cache.storeRange(docKey, etag, contentRangeTotal, 0, initialData);
    options?.onProgress?.(progress);

    const loadRange = async (begin: number, end: number): Promise<Uint8Array> => {
      const clampedBegin = Math.max(0, Math.min(begin, contentRangeTotal));
      const clampedEnd = Math.max(clampedBegin, Math.min(end, contentRangeTotal));
      const targetLen = clampedEnd - clampedBegin;
      if (targetLen === 0) return new Uint8Array(0);

      const firstChunk = Math.floor(clampedBegin / cache.chunkSize);
      const lastChunk = Math.floor((clampedEnd - 1) / cache.chunkSize);
      const indices: number[] = [];
      for (let idx = firstChunk; idx <= lastChunk; idx++) indices.push(idx);

      const cached = await cache.getChunks(docKey, indices);
      const missing = indices.filter((idx) => !cached.has(idx));
      const spans = coalesceChunkSpans(missing, contentRangeTotal, cache.chunkSize);

      for (const span of spans) {
        const res = await doFetch(url, {
          method: "GET",
          headers: { Range: `bytes=${span.start}-${span.end}` },
          credentials: "same-origin",
          signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const resEtag = res.headers.get("ETag");
        if (headerEtag && resEtag && resEtag !== headerEtag) {
          throw new PdfDocumentChangedError();
        }
        const buf = new Uint8Array(await res.arrayBuffer());
        const baseOffset = res.status === 206 ? span.start : 0;
        const reportedTotal: number =
          parseContentRangeTotal(res.headers.get("Content-Range")) ?? contentRangeTotal;
        if (reportedTotal !== contentRangeTotal) {
          throw new PdfDocumentChangedError();
        }
        const updated = await cache.storeRange(docKey, etag, reportedTotal, baseOffset, buf);
        options?.onProgress?.(updated);
        // Populate local map for immediate assembly.
        let pos = 0;
        while (pos < buf.byteLength) {
          const abs = baseOffset + pos;
          const idx = Math.floor(abs / cache.chunkSize);
          const chunkStart = idx * cache.chunkSize;
          const chunkLen = Math.min(cache.chunkSize, contentRangeTotal - chunkStart);
          const endPos = Math.min(buf.byteLength, chunkStart + chunkLen - baseOffset);
          if (abs === chunkStart && endPos - pos === chunkLen) {
            cached.set(idx, buf.subarray(pos, endPos));
          }
          pos = endPos > pos ? endPos : pos + cache.chunkSize;
        }
      }

      const out = new Uint8Array(targetLen);
      for (const idx of indices) {
        const chunk = cached.get(idx);
        if (!chunk) throw new Error("Missing PDF byte chunk");
        const chunkStart = idx * cache.chunkSize;
        const copyStart = Math.max(clampedBegin, chunkStart);
        const copyEnd = Math.min(clampedEnd, chunkStart + chunk.byteLength);
        out.set(
          chunk.subarray(copyStart - chunkStart, copyEnd - chunkStart),
          copyStart - clampedBegin,
        );
      }
      return out;
    };

    return {
      mode: "range",
      totalSize: contentRangeTotal,
      etag,
      initialData,
      loadRange,
      progress,
    };
  }

  // Legacy 200 full-body fallback: still cache in 64 KB chunks when possible.
  const data = new Uint8Array(await probe.arrayBuffer());
  const totalSize = Number(fileSizeHeader) || data.byteLength;
  const etag = headerEtag || `size-${data.byteLength}`;
  const progress = await cache.storeRange(docKey, etag, data.byteLength, 0, data);
  options?.onProgress?.(progress);
  if (acceptRanges && data.byteLength < totalSize) {
    throw new PdfDocumentChangedError();
  }
  return { mode: "full", totalSize: data.byteLength, etag, data, progress };
}
