import type { Outgoing } from "./delivery";

const week = 7 * 86400000;
const unavailable =
  "Retry protection is limited to this tab. Check history before retrying after a reload.";
type Entry = { clientId: string; started: number; after?: string };
type Ticket = Entry & { key: string; persistent: boolean; workspace: string };

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(
    bytes,
    (b, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + b.toString(16).padStart(2, "0"),
  ).join("");
}

async function digest(data: BufferSource) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function fingerprint(data: string, files: File[]) {
  const images = [];
  for (const file of files) images.push([file.name, await digest(await file.arrayBuffer())]);
  return digest(new TextEncoder().encode(JSON.stringify([data, images])));
}

const expired = { clientId: "", started: 0 };
export const isExpired = (entry: Entry) => !entry.clientId || Date.now() - entry.started >= week;

function sweep(store: IDBObjectStore, except: string) {
  const cursor = store.openCursor();
  cursor.onsuccess = () => {
    const item = cursor.result;
    if (!item) return;
    const entry = item.value as Entry;
    // Keep only a warning marker so an old draft cannot turn into a silent resend.
    if (item.key !== except && entry?.clientId && isExpired(entry)) item.update(expired);
    item.continue();
  };
}

function modify(
  key: string,
  change: (current: Entry | undefined) => Entry | undefined,
  prune = false,
) {
  return new Promise<Entry | undefined>((resolve, reject) => {
    const open = indexedDB.open("agent-team.delivery", 1);
    let failed = false;
    let transaction: IDBTransaction | undefined;
    const fail = () => {
      if (failed) return;
      failed = true;
      try {
        transaction?.abort();
      } catch {}
      clearTimeout(deadline);
      reject(Error("Delivery storage unavailable"));
    };
    const deadline = setTimeout(fail, 4000);
    open.onupgradeneeded = () => open.result.createObjectStore("pending");
    open.onerror = fail;
    open.onblocked = fail;
    open.onsuccess = () => {
      const db = open.result;
      try {
        if (failed) return;
        const tx = db.transaction("pending", "readwrite");
        transaction = tx;
        const store = tx.objectStore("pending");
        if (prune) sweep(store, key);
        const read = store.get(key);
        let result: Entry | undefined;
        read.onsuccess = () => {
          if (failed) return;
          const current = read.result as Entry | undefined;
          if (
            current &&
            (typeof current.clientId !== "string" || !Number.isFinite(current.started))
          ) {
            tx.abort();
            return;
          }
          result = change(current);
          if (result === current) return;
          if (result) store.put(result, key);
          else store.delete(key);
        };
        tx.oncomplete = () => {
          clearTimeout(deadline);
          resolve(result);
        };
        tx.onabort = fail;
      } catch {
        fail();
      } finally {
        db.close();
      }
    };
  });
}

type Recovery = Entry & { confirmed?: boolean; offline?: boolean };
const prefix = "agent-team.delivery.";
function readBackup(key: string): Recovery | undefined {
  try {
    const raw = localStorage.getItem(prefix + key);
    if (!raw) return;
    const value = JSON.parse(raw) as Recovery;
    if (typeof value?.clientId === "string" && Number.isFinite(value.started)) return value;
  } catch {}
}
function writeBackup(key: string, value: Recovery | null) {
  try {
    if (value) localStorage.setItem(prefix + key, JSON.stringify(value));
    else localStorage.removeItem(prefix + key);
  } catch {}
}
async function exclusive<T>(key: string, run: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request(prefix + key, run) : run();
}

type Receipt = { key: string; clientId: string; started: number; at: number };
let previous = 0;
function clock() {
  const now = performance.timeOrigin + performance.now();
  previous = Math.max(previous + 0.001, Number.isFinite(now) ? now : Date.now());
  return previous;
}
function receipts(workspace: string, fallback: Receipt[]) {
  try {
    const stored = localStorage.getItem(prefix + "recent." + workspace);
    if (stored) {
      const entries = JSON.parse(stored) as Receipt[];
      return entries.filter(
        (r) =>
          typeof r?.clientId === "string" &&
          typeof r.key === "string" &&
          Number.isFinite(r.at) &&
          Number.isFinite(r.started) &&
          !isExpired(r),
      );
    }
  } catch {}
  return fallback.filter((r) => !isExpired(r));
}
export class Outbox {
  private readonly recent = new Map<string, Receipt[]>();
  private nextSweep = 0;
  private readonly memory = new Map<string, Recovery>();
  private readonly files = new WeakMap<File, string>();
  constructor(private readonly report: (error: string) => void) {}
  async reserve(message: Outgoing, files: File[]): Promise<Ticket | null> {
    const began = clock();
    const { workspaceId, content, target, quote } = message;
    const data = JSON.stringify([
      workspaceId,
      content,
      target,
      quote?.messageId,
      quote?.agentId,
      quote?.content,
      message.images?.map(({ name, url }) => [name, url]),
      ...(message.delivery === "queue" ? ["queue"] : []),
    ]);
    let key: string;
    const persistent = !!crypto.subtle;
    if (persistent) key = await fingerprint(data, files);
    else {
      key = JSON.stringify([
        data,
        files.map((file) => {
          if (!this.files.has(file)) this.files.set(file, uuid());
          return this.files.get(file);
        }),
      ]);
    }
    const claim = () => this.claim(key, persistent, workspaceId, began);
    return persistent ? exclusive(workspaceId, claim) : claim();
  }

  private async claim(
    key: string,
    persistent: boolean,
    workspace: string,
    began: number,
  ): Promise<Ticket | null> {
    const recent = receipts(workspace, this.recent.get(workspace) ?? []);
    const overlap = recent.find((r) => r.key === key && r.at >= began);
    if (overlap)
      return { clientId: overlap.clientId, started: overlap.started, key, persistent, workspace };
    const backup = persistent ? readBackup(key) : undefined;
    const memory = this.memory.get(key);
    const after = recent[0]?.clientId;
    const fresh = () => ({ clientId: uuid(), started: Date.now(), after });
    const update = async (change: (current: Entry | undefined) => Entry | undefined) => {
      if (persistent) {
        try {
          const prune = Date.now() >= this.nextSweep;
          const updated = await modify(key, change, prune);
          if (prune) this.nextSweep = Date.now() + 86400000;
          return updated;
        } catch {
          persistent = false;
        }
      }
      this.report(unavailable);
      return change(backup ?? memory);
    };
    let entry = await update((current) => {
      const recovery = backup ?? memory;
      const candidate =
        (recovery?.confirmed && recovery.clientId === current?.clientId) ||
        recent.some((r) => r.clientId === current?.clientId)
          ? undefined
          : recovery?.offline && !recovery.confirmed
            ? recovery
            : current;
      if (!candidate) return fresh();
      return isExpired(candidate)
        ? expired
        : { clientId: candidate.clientId, started: candidate.started, after: candidate.after };
    });
    if (!entry) return null;
    if (!isExpired(entry) && after && entry.after !== after) {
      const previousId = entry.clientId;
      const asNew = window.confirm(
        "An earlier identical message is still unconfirmed. A different message has since been accepted here. Check history first. Send this as a new message?",
      );
      if (
        !asNew &&
        !window.confirm("Retry the earlier send with its original ID? Cancel to keep the draft.")
      )
        return null;
      entry = await update((current) =>
        current?.clientId === previousId ? (asNew ? fresh() : { ...current, after }) : current,
      );
      if (!entry) return null;
    }
    if (isExpired(entry)) {
      if (
        !window.confirm(
          "This send was not confirmed within seven days. Check history first. Sending again may create a duplicate. Send as a new message?",
        )
      )
        return null;
      entry = await update((current) => (current && isExpired(current) ? fresh() : current));
      if (!entry) {
        this.report("The send changed in another tab. Check history before retrying.");
        return null;
      }
    }
    const record = { ...entry, offline: !persistent };
    this.memory.set(key, record);
    if (crypto.subtle) writeBackup(key, record);
    return { ...entry, key, persistent, workspace };
  }
  async confirmed({ key, clientId, started, workspace, persistent }: Ticket) {
    const accepted = async () => {
      const backup = crypto.subtle ? readBackup(key) : undefined;
      const recent = receipts(workspace, this.recent.get(workspace) ?? []);
      if (
        !recent.some((r) => r.clientId === clientId) &&
        (!backup || backup.clientId === clientId)
      ) {
        const latest = [{ key, clientId, started, at: clock() }, ...recent].slice(0, 32);
        this.recent.set(workspace, latest);
        if (crypto.subtle)
          try {
            localStorage.setItem(prefix + "recent." + workspace, JSON.stringify(latest));
          } catch {}
      }
      if (!crypto.subtle) {
        if (this.memory.get(key)?.clientId === clientId) this.memory.delete(key);
        return;
      }
      const marker = { clientId, started, confirmed: true };
      if (this.memory.get(key)?.clientId === clientId) this.memory.set(key, marker);
      if (!backup || backup.clientId === clientId) writeBackup(key, marker);
      const clear = () =>
        modify(key, (current) => (current?.clientId === clientId ? undefined : current));
      if (!persistent) {
        void clear().catch(() => this.report(unavailable));
        return;
      }
      try {
        await clear();
      } catch {
        this.report(
          "Message accepted, but retry storage failed. Check history before sending the same text again.",
        );
        try {
          await clear();
        } catch {
          return;
        }
      }
      if (this.memory.get(key)?.clientId === clientId) this.memory.delete(key);
      if (readBackup(key)?.clientId === clientId) writeBackup(key, null);
    };
    if (crypto.subtle) await exclusive(workspace, accepted);
    else await accepted();
  }
}
