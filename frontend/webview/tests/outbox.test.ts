import { it, expect, vi, afterEach } from "vitest";
import { Outbox } from "../src/state/outbox";
import { mockOutbox, picture } from "./ack-store";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const sent = {
  workspaceId: "first",
  content: "private prompt",
  quote: { messageId: "quoted", agentId: null, content: "private text" },
};
it("reserves a single UUID for simultaneous tabs and refreshes without storing message or file data", async () => {
  const { sends } = mockOutbox();
  const report = vi.fn();
  const tabs = [new Outbox(report), new Outbox(report)];
  const attempt = (box: Outbox) => box.reserve(sent, [picture("a.png", "sensitive-file-bytes")]);
  const [first, second] = await Promise.all(tabs.map(attempt));
  expect(first?.persistent).toBe(true);
  expect(second).toEqual(first);
  expect(await attempt(new Outbox(report))).toEqual(first);
  expect(sends.size).toBe(1);
  expect(JSON.stringify([...sends])).not.toMatch(/private|a\.png|quoted|sensitive-file-bytes/);
  expect([...sends.keys()][0]).toMatch(/^[a-f0-9]{64}$/);
  await tabs[0].confirmed(first!);
  const next = await attempt(tabs[0]);
  expect(next?.clientId).not.toBe(first?.clientId);
  await tabs[1].confirmed(second!);
  expect(await attempt(new Outbox(report))).toEqual(next);
  expect(report).not.toHaveBeenCalled();
});
it("includes workspace, text, target, quotation, original names, image order and raw bytes", async () => {
  mockOutbox();
  const box = new Outbox(vi.fn());
  const a = picture("a.png", "left");
  const b = picture("b.png", "side");
  const ids = await Promise.all([
    box.reserve(sent, [a, b]),
    box.reserve({ ...sent, workspaceId: "other" }, [a, b]),
    box.reserve({ ...sent, content: "changed" }, [a, b]),
    box.reserve({ ...sent, target: "worker" }, [a, b]),
    box.reserve({ ...sent, quote: { ...sent.quote, messageId: "other" } }, [a, b]),
    box.reserve({ ...sent, quote: { ...sent.quote, content: "other" } }, [a, b]),
    box.reserve(sent, [picture("renamed.png", "left"), b]),
    box.reserve(sent, [picture("a.png", "new!"), b]),
    box.reserve(sent, [b, a]),
  ]);
  expect(new Set(ids.map((t) => t?.clientId)).size).toBe(ids.length);
});
it("requires checking history before replacing the ID after seven days, not extending it on retry", async () => {
  mockOutbox();
  vi.useFakeTimers();
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  const attempt = () => new Outbox(vi.fn()).reserve(sent, []);
  const first = await attempt();
  vi.setSystemTime(Date.now() + 7 * 86400000 - 1);
  expect(await attempt()).toEqual(first);
  vi.setSystemTime(Date.now() + 1);
  expect(await attempt()).toBeNull();
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/check history/i));
  confirm.mockReturnValue(true);
  const next = await attempt();
  expect(next?.clientId).not.toBe(first?.clientId);
  expect(await attempt()).toEqual(next);
  expect(confirm).toHaveBeenCalledTimes(2);
});
it("falls back to an in-tab ID if IndexedDB access throws", async () => {
  mockOutbox();
  vi.stubGlobal("indexedDB", {
    open() {
      throw Error("blocked");
    },
  });
  const report = vi.fn();
  const box = new Outbox(report);
  const pending = await box.reserve(sent, []);
  expect(pending?.persistent).toBe(false);
  expect(await box.reserve(sent, [])).toEqual(pending);
  expect(report).toHaveBeenCalledWith(expect.stringMatching(/history.*reload/i));
});
it("expires abandoned identifiers on the next visit while keeping the history warning", async () => {
  const db = mockOutbox();
  vi.useFakeTimers();
  const first = await new Outbox(vi.fn()).reserve(sent, []);
  vi.setSystemTime(Date.now() + 8 * 86400000);
  await new Outbox(vi.fn()).reserve({ ...sent, content: "different" }, []);
  expect(JSON.stringify([...db.sends])).not.toContain(first!.clientId);
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  expect(await new Outbox(vi.fn()).reserve(sent, [])).toBeNull();
  expect(confirm).toHaveBeenCalledOnce();
});
it("ignores a late database open after falling back to memory", async () => {
  mockOutbox();
  vi.useFakeTimers();
  const transaction = vi.fn();
  const req = { result: { transaction, close() {} }, onsuccess() {} };
  const open = vi.fn(() => req);
  vi.stubGlobal("indexedDB", { open });
  const report = vi.fn();
  const attempt = new Outbox(report).reserve(sent, []);
  await vi.waitFor(() => expect(open).toHaveBeenCalled());
  await vi.advanceTimersByTimeAsync(4001);
  expect((await attempt)?.persistent).toBe(false);
  expect(report).toHaveBeenCalled();
  req.onsuccess();
  expect(transaction).not.toHaveBeenCalled();
});

function sharedBrowser() {
  const db = mockOutbox();
  const cache = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => cache.get(k) ?? null,
    setItem: (k: string, v: string) => cache.set(k, v),
    removeItem: (k: string) => cache.delete(k),
  });
  const open = indexedDB.open.bind(indexedDB);
  let down = false;
  vi.stubGlobal("indexedDB", {
    open: (name: string) => {
      if (down) throw Error("blocked");
      return open(name);
    },
  });
  return {
    ...db,
    cache,
    offline: (value: boolean) => {
      down = value;
    },
  };
}
it("does not recycle a confirmed ID after a cleanup failure even on reload", async () => {
  const db = sharedBrowser();
  const warn = vi.fn();
  const a = new Outbox(warn),
    b = new Outbox(warn);
  const old = await a.reserve(sent, []);
  expect(await b.reserve(sent, [])).toEqual(old);
  db.offline(true);
  await a.confirmed(old!);
  expect(warn).toHaveBeenCalled();
  db.offline(false);
  const next = await new Outbox(warn).reserve(sent, []);
  expect(next?.clientId).toBeTruthy();
  expect(next?.clientId).not.toBe(old!.clientId);
  await b.confirmed(old!);
  expect((await a.reserve(sent, []))?.clientId).toBe(next!.clientId);
});
it("reuses a durable pending ID through a failed reserve on a new tab and recovers from an ACK while offline", async () => {
  const db = sharedBrowser();
  const warn = vi.fn();
  const old = await new Outbox(warn).reserve(sent, []);
  db.offline(true);
  const b = new Outbox(warn);
  const retry = await b.reserve(sent, []);
  expect(retry?.clientId).toBe(old!.clientId);
  expect(warn).toHaveBeenCalled();
  await b.confirmed(retry!);
  db.offline(false);
  expect((await new Outbox(warn).reserve(sent, []))?.clientId).not.toBe(old!.clientId);
});
it("carries a first reservation made during an outage through reload and another tab", async () => {
  const db = sharedBrowser();
  const warn = vi.fn();
  db.offline(true);
  const old = await new Outbox(warn).reserve(sent, []);
  expect(old?.clientId).toBeTruthy();
  expect(warn).toHaveBeenCalled();
  expect((await new Outbox(warn).reserve(sent, []))?.clientId).toBe(old!.clientId);
  db.offline(false);
  const next = await new Outbox(warn).reserve(sent, []);
  expect(next?.clientId).toBe(old!.clientId);
  expect(JSON.stringify([...db.cache])).not.toContain("private");
});
it.each(["newer", "older"])(
  "compares exact bytes before clearing a matching file with %s bytes",
  async (bytes) => {
    const { saveImages } = await import("../src/state/drafts");
    const db = mockOutbox();
    try {
      const image = (text: string) => ({ file: picture("a.png", text), preview: "blob:picture" });
      db.images.set("w", [image(bytes).file]);
      await saveImages("w", [], [image("older")]);
      expect(db.images.has("w")).toBe(bytes === "newer");
    } finally {
      db.close();
    }
  },
);
it("shares the completed ID when the second tab started hashing before confirmation", async () => {
  sharedBrowser();
  const a = new Outbox(vi.fn()),
    b = new Outbox(vi.fn());
  let release!: (data: ArrayBuffer) => void;
  const gate = new Promise<ArrayBuffer>((resolve) => {
    release = resolve;
  });
  const slow = new File(["x"], "a.png", { type: "image/png" });
  Object.defineProperty(slow, "arrayBuffer", { value: () => gate });
  const delayed = b.reserve(sent, [slow]);
  const first = await a.reserve(sent, [picture("a.png", "x")]);
  await a.confirmed(first!);
  release(new TextEncoder().encode("x").buffer);
  expect((await delayed)?.clientId).toBe(first!.clientId);
  expect((await a.reserve(sent, [picture("a.png", "x")]))?.clientId).not.toBe(first!.clientId);
});
it("offers a new send after a different confirmed message in the same workspace only", async () => {
  sharedBrowser();
  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  const box = new Outbox(vi.fn());
  const original = await box.reserve(sent, []);
  const other = await box.reserve({ ...sent, workspaceId: "other" }, []);
  await box.confirmed(other!);
  expect((await box.reserve(sent, []))?.clientId).toBe(original!.clientId);
  expect(confirm).not.toHaveBeenCalled();
  const next = await box.reserve({ ...sent, content: "another" }, []);
  await box.confirmed(next!);
  const fresh = await new Outbox(vi.fn()).reserve(sent, []);
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/new message/i));
  expect(fresh?.clientId).not.toBe(original!.clientId);
});
