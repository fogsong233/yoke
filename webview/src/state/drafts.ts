import { useLayoutEffect, useEffect, useRef, useState, useCallback } from "react";
import type { Message } from "./useServer";

export type DraftExtras = {
  images: Array<{ file: File; preview: string }>;
  quote: Pick<Message, "id" | "agentId" | "content" | "from"> | null;
};

const prefix = "agent-team.draft.";
const key = (id: string) => prefix + id;
const quoteKey = (id: string) => prefix + "quote." + id;

function read(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function write(k: string, value: string) {
  try {
    if (value) localStorage.setItem(k, value);
    else localStorage.removeItem(k);
    return true;
  } catch {
    return false;
  }
}

export class DraftText {
  private readonly values = new Map<string, { text: string }>();
  constructor(private readonly onError: () => void) {}
  snapshot(id: string) {
    let draft = this.values.get(id);
    if (!draft) {
      draft = { text: read(key(id)) ?? "" };
      this.values.set(id, draft);
    }
    return draft;
  }
  get(id: string) {
    return this.snapshot(id).text;
  }
  set(id: string, text: string) {
    this.values.set(id, { text });
    if (!write(key(id), text)) this.onError();
  }
  delete(id: string) {
    this.values.delete(id);
    if (!write(key(id), "")) this.onError();
  }
}

export function readQuote(id: string): DraftExtras["quote"] {
  try {
    const raw = read(quoteKey(id));
    if (!raw) return null;
    const q = JSON.parse(raw) as DraftExtras["quote"];
    if (
      q &&
      typeof q.id === "string" &&
      typeof q.content === "string" &&
      (q.agentId == null || typeof q.agentId === "string") &&
      (q.from == null || typeof q.from.name === "string")
    )
      return q;
  } catch {
    /* Ignore malformed local data. */
  }
  return null;
}

export function saveQuote(id: string, quote: DraftExtras["quote"]) {
  return write(quoteKey(id), quote ? JSON.stringify(quote) : "");
}

let opening: Promise<IDBDatabase> | undefined;

function database() {
  return (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("agent-team.drafts", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("images");
    req.onerror = () => reject(req.error ?? new Error("Draft storage unavailable"));
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        opening = undefined;
      };
      db.onclose = () => {
        opening = undefined;
      };
      resolve(db);
    };
  }).catch((error: unknown) => {
    opening = undefined;
    throw error;
  }));
}

export async function loadImages(id: string) {
  if (typeof indexedDB === "undefined") return [];
  const db = await database();
  return new Promise<File[]>((resolve, reject) => {
    const request = db.transaction("images").objectStore("images").get(id);
    request.onsuccess = () => {
      const value: unknown = request.result;
      resolve(
        Array.isArray(value)
          ? value.filter((f): f is File => f instanceof File && f.type.startsWith("image/"))
          : [],
      );
    };
    request.onerror = () => reject(request.error ?? new Error("Draft storage unavailable"));
  });
}
export async function saveImages(id: string, images: DraftExtras["images"]) {
  if (!images.length && typeof indexedDB === "undefined") return;
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("images", "readwrite");
    const store = tx.objectStore("images");
    if (images.length)
      store.put(
        images.map((image) => image.file),
        id,
      );
    else store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Draft storage unavailable"));
  });
}

const empty: DraftExtras = { images: [], quote: null };

export function useDraftStorage(active: string | null, ids: ReadonlySet<string>) {
  const [failed, setFailed] = useState(false);
  const report = useCallback(() => setFailed(true), []);
  const inputMapRef = useRef(new DraftText(report));
  const records = useRef(new Map<string, DraftExtras>());
  const [snapshot, setSnapshot] = useState(records.current);
  const membership = useRef(ids);
  const restoring = useRef(new Map<string, symbol>());
  const [loaded, setLoaded] = useState(() => new Set<string>());
  const replace = useCallback((id: string, draft: DraftExtras) => {
    const map = new Map(records.current);
    if (draft.quote || draft.images.length) map.set(id, draft);
    else map.delete(id);
    records.current = map;
    setSnapshot(map);
  }, []);

  useLayoutEffect(() => {
    const previous = membership.current;
    membership.current = ids;
    for (const id of previous) {
      if (ids.has(id)) continue;
      restoring.current.delete(id);
      if (loaded.has(id))
        setLoaded((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      inputMapRef.current.delete(id);
      saveQuote(id, null);
      void saveImages(id, []).catch(report);
      if (records.current.has(id)) replace(id, empty);
    }
  }, [ids, loaded, replace, report]);

  useLayoutEffect(() => {
    const pending = restoring.current;
    return () => pending.clear();
  }, []);
  const restoringImages = !!active && "indexedDB" in window && !loaded.has(active);
  useLayoutEffect(() => {
    if (!active || !ids.has(active) || loaded.has(active) || restoring.current.has(active)) return;
    const quote = readQuote(active);
    if (quote && !records.current.has(active)) replace(active, { quote, images: [] });
    if (!("indexedDB" in window)) return;
    const token = Symbol();
    restoring.current.set(active, token);
    void loadImages(active)
      .catch(() => {
        report();
        return [];
      })
      .then((files) => {
        if (restoring.current.get(active) !== token) return;
        restoring.current.delete(active);
        setLoaded((prev) => new Set(prev).add(active));
        const current = records.current.get(active) ?? empty;
        const images = files.map((file) => ({ file, preview: URL.createObjectURL(file) }));
        images.push(...current.images);
        if (files.length) replace(active, { ...current, images });
        if (current.images.length) void saveImages(active, images).catch(report);
      })
      .catch(report);
  }, [active, ids, loaded, replace, report]);

  const previews = useRef(new Set<string>());
  useEffect(() => {
    const next = new Set<string>();
    for (const draft of snapshot.values())
      for (const image of draft.images) next.add(image.preview);
    for (const url of previews.current) if (!next.has(url)) URL.revokeObjectURL(url);
    previews.current = next;
  }, [snapshot]);
  useEffect(
    () => () => {
      for (const url of previews.current) URL.revokeObjectURL(url);
    },
    [],
  );

  const updateExtras = useCallback(
    (change: (prev: DraftExtras) => DraftExtras) => {
      if (!active || !membership.current.has(active)) return;
      const prev = records.current.get(active) ?? empty;
      const next = change(prev);
      if (next.quote !== prev.quote && !saveQuote(active, next.quote)) report();
      if (
        next.images.length !== prev.images.length ||
        next.images.some((img, i) => img !== prev.images[i])
      ) {
        if (!restoring.current.has(active)) void saveImages(active, next.images).catch(report);
      }
      replace(active, next);
    },
    [active, replace, report],
  );
  const { images: pendingImages, quote: quotedMsg } = snapshot.get(active ?? "") ?? empty;
  return { inputMapRef, pendingImages, restoringImages, quotedMsg, updateExtras, failed };
}
