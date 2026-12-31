import { beforeEach, vi } from "vitest";

// Vitest exposes the jsdom instance even when Node also defines localStorage.
const { jsdom } = globalThis as typeof globalThis & { jsdom: { window: Window } };
const storage = jsdom.window.localStorage;
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: storage,
  writable: true,
});

beforeEach(async () => {
  if (!vi.isFakeTimers()) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  storage.clear();
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
});
