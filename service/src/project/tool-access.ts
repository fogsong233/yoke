import { AsyncLocalStorage } from "node:async_hooks";

// Project toolsets can be shared by several agents. Keep the caller local to this invocation.
const access = new AsyncLocalStorage<() => boolean>();

export function withToolAccess<T>(allowed: () => boolean, invoke: () => T): T {
  return access.run(allowed, invoke);
}

export function checkToolAccess() {
  if (access.getStore()?.() === false) throw Error("Agent permissions changed during the request");
}
