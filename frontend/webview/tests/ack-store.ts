import { webcrypto } from "node:crypto";
import { vi } from "vitest";

export function mockOutbox() {
  vi.stubGlobal("crypto", webcrypto);
  const sends = new Map<string, unknown>();
  const images = new Map<string, unknown>();
  function open(name: string) {
    const records = name === "agent-team.delivery" ? sends : images;
    const db = {
      close() {},
      onclose() {},
      transaction: () => {
        let checking = false;
        const tx = {
          oncomplete() {},
          onabort() {},
          abort: () => tx.onabort(),
          objectStore: () => ({
            openCursor: () => {
              const keys = [...records.keys()];
              const cursor = {
                onsuccess() {},
                get result() {
                  const key = keys.shift();
                  return key
                    ? {
                        key,
                        value: records.get(key),
                        update: (entry: unknown) => records.set(key, entry),
                        continue: () => cursor.onsuccess(),
                      }
                    : null;
                },
              };
              void Promise.resolve().then(() => cursor.onsuccess());
              return cursor;
            },
            getKey: () => {
              checking = true;
              const read = { onsuccess() {} };
              void Promise.resolve().then(() => {
                checking = false;
                read.onsuccess();
                if (!checking) tx.oncomplete();
              });
              return read;
            },
            get: (key: string) => {
              const read = { result: undefined as unknown, onsuccess() {} };
              void Promise.resolve().then(() => {
                read.result = records.get(key);
                read.onsuccess();
                if (!checking) tx.oncomplete();
              });
              return read;
            },
            put: (entry: unknown, key: string) => records.set(key, entry),
            delete: (key: string) => records.delete(key),
          }),
        };
        return tx;
      },
    };
    if (name === "agent-team.drafts") closeDrafts = () => db.onclose();
    const req = { result: db, onsuccess() {} };
    void Promise.resolve().then(() => req.onsuccess());
    return req;
  }
  let closeDrafts = () => {};
  vi.stubGlobal("indexedDB", { open });
  return { sends, images, close: () => closeDrafts() };
}
export function picture(name: string, text: string) {
  const bytes = new TextEncoder().encode(text);
  const image = new File([bytes], name, { type: "image/png", lastModified: 1 });
  Object.defineProperty(image, "arrayBuffer", { value: () => Promise.resolve(bytes.buffer) });
  return image;
}
