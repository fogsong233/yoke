import { t as uiText } from "../i18n/runtime";
import { useLayoutEffect, useEffect, useRef, useState, useCallback } from "react";
import type { Message } from "./useServer";
import { imageCandidate } from "./uploadImage";

export type DraftExtras = {
  recipientId?: string;
  images: Array<{ file: File; preview: string }>;
  quote: Pick<Message, "id" | "agentId" | "content" | "from"> | null;
};

const prefix = "agent-team.draft.";
const key = (id: string) => prefix + id;
const recipientKey = (id: string) => prefix + "recipient." + id;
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
  set(id: string, text: string, expected?: string) {
    this.values.set(id, { text });
    if (expected !== undefined && (read(key(id)) ?? "") !== expected) return;
    if (!write(key(id), text)) this.onError();
  }
  clearSent(id: string) {
    // Keep an empty snapshot here so pagehide cannot borrow another tab’s draft and erase it.
    const cleared = { text: "" };
    this.values.set(id, cleared);
    return cleared;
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
    let failed = false;
    const fail = () => {
      failed = true;
      clearTimeout(timeout);
      reject(new Error(uiText("draftStorageUnavailable")));
    };
    const timeout = setTimeout(fail, 4000);
    req.onerror = fail;
    req.onblocked = fail;
    req.onsuccess = () => {
      clearTimeout(timeout);
      const db = req.result;
      if (failed) {
        db.close();
        return;
      }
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
          ? value.filter((f): f is File => f instanceof File && imageCandidate(f))
          : [],
      );
    };
    request.onerror = () => reject(request.error ?? new Error(uiText("draftStorageUnavailable")));
  });
}
async function equalBytes(a: File, b: File) {
  const [left, right] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]);
  const bytes = new Uint8Array(right);
  return new Uint8Array(left).every((value, i) => bytes[i] === value);
}

export async function saveImages(
  id: string,
  images: DraftExtras["images"],
  expected?: DraftExtras["images"],
  owns = () => true,
) {
  if (!images.length && typeof indexedDB === "undefined") return true;
  const db = await database();
  return new Promise<boolean>((resolve, reject) => {
    const tx = db.transaction("images", "readwrite");
    const store = tx.objectStore("images");
    let saved = false;
    const save = () => {
      if (!owns()) return;
      if (images.length)
        store.put(
          images.map(({ file }) => file),
          id,
        );
      else if (!expected || expected.length) store.delete(id);
      saved = true;
    };
    if (!expected) save();
    else {
      const request = store.get(id);
      request.onsuccess = () => {
        const current: unknown = request.result ?? [];
        if (!Array.isArray(current) || current.length !== expected.length) return;
        if (!expected.length) {
          save();
          return;
        }
        const files: File[] = [];
        for (const [i, { file }] of expected.entries()) {
          const other: unknown = current[i];
          if (
            !(other instanceof File) ||
            other.name !== file.name ||
            other.type !== file.type ||
            other.lastModified !== file.lastModified ||
            other.size !== file.size
          )
            return;
          files.push(other);
        }
        let matches: boolean | undefined;
        void (async () => {
          for (const [i, file] of files.entries())
            if (!(await equalBytes(file, expected[i].file))) return false;
          return true;
        })().then(
          (ok) => {
            matches = ok;
          },
          () => {
            matches = false;
            reject(Error(uiText("unableToCompareDraftImages")));
          },
        );
        // File reads finish outside IDB callbacks. Keep the same write transaction active until the comparison finishes.
        const deadline = Date.now() + 10000;
        const check = () => {
          if (matches) {
            save();
            return;
          }
          if (matches === false) return;
          if (Date.now() > deadline) {
            tx.abort();
            return;
          }
          store.getKey(id).onsuccess = check;
        };
        check();
      };
    }
    tx.oncomplete = () => resolve(saved);
    tx.onabort = () => reject(tx.error ?? Error(uiText("draftStorageUnavailable")));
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
    if (draft.recipientId || draft.quote || draft.images.length) map.set(id, draft);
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
      if (!write(recipientKey(id), "")) report();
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
    const recipientId = read(recipientKey(active)) || undefined;
    if ((recipientId || quote) && !records.current.has(active))
      replace(active, { recipientId, quote, images: [] });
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
      if (
        next.recipientId !== prev.recipientId &&
        !write(recipientKey(active), next.recipientId ?? "")
      )
        report();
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
  const confirmSend = useCallback(
    (sent: DraftExtras, draft: { text: string }) => {
      if (!active || !membership.current.has(active)) return false;
      const prev = records.current.get(active) ?? empty;
      const text = inputMapRef.current;
      const current = text.snapshot(active);
      const cleared =
        current === draft && prev.recipientId === sent.recipientId
          ? text.clearSent(active)
          : undefined;
      const matches = () => {
        const latest = text.snapshot(active);
        return (
          (read(key(active)) ?? "") === (latest === cleared ? current.text : latest.text) &&
          (read(recipientKey(active)) ?? undefined) === prev.recipientId &&
          read(quoteKey(active)) === (prev.quote ? JSON.stringify(prev.quote) : null)
        );
      };
      const images = prev.images.filter((i) => !sent.images.includes(i));
      const recipientId = cleared ? undefined : prev.recipientId;
      const quote = prev.quote === sent.quote ? null : prev.quote;
      const clear = () => {
        if (!matches()) return;
        if (recipientId !== prev.recipientId && !write(recipientKey(active), "")) report();
        if (quote !== prev.quote && !saveQuote(active, quote)) report();
        if (text.snapshot(active) === cleared && !write(key(active), "")) report();
      };
      if (matches()) {
        if ("indexedDB" in window)
          void saveImages(active, images, prev.images, matches)
            .then((saved) => {
              if (saved) clear();
            })
            .catch(() => {
              report();
              if (!prev.images.length) clear();
            });
        else clear();
      }
      if (
        recipientId !== prev.recipientId ||
        quote !== prev.quote ||
        images.length !== prev.images.length
      )
        replace(active, { images, quote, recipientId });
      return !!cleared;
    },
    [active, replace, report],
  );
  const {
    images: pendingImages,
    quote: quotedMsg,
    recipientId,
  } = snapshot.get(active ?? "") ?? empty;
  return {
    inputMapRef,
    pendingImages,
    restoringImages,
    quotedMsg,
    recipientId,
    updateExtras,
    confirmSend,
    failed,
  };
}
