import { LinkLost, type ConnectionStatus, type Route, type StatusCallback } from "./route";
type Dial<P> = (route: Route, signal: AbortSignal) => Promise<P>;
export interface PooledPath {
  readonly route: Route;
  readonly available: boolean;
  close(): void;
}

export const directIdle = 10 * 60_000;
export const relayIdle = 25_000;
const retryDirect = 30_000;

export function peerTimer(run: () => void, delay: number) {
  const timer = setTimeout(run, delay);
  if (typeof timer === "object") timer.unref?.();
  return timer;
}

export async function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const abort = () => {
      const reason: unknown = signal.reason;
      reject(reason instanceof Error ? reason : new LinkLost());
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

class Entry<P extends PooledPath> {
  readonly controller = new AbortController();
  private pending?: Promise<P>;
  private path?: P;
  private timer?: ReturnType<typeof peerTimer>;
  private restoreAt = 0;
  private listeners = new Set<StatusCallback>();
  private state: ConnectionStatus = "connecting";
  users = 0;
  focused = 0;

  constructor(private readonly expire: () => void) {}

  readyPath() {
    return !this.pending && this.path?.available ? this.path : undefined;
  }

  private setStatus(next: ConnectionStatus) {
    this.state = next;
    for (const listen of this.listeners) listen(next);
  }

  private async open(dial: Dial<P>, restore: boolean) {
    const { signal } = this.controller;
    const current = this.path;
    if (!current?.available) current?.close();
    const dialRoute = async (route: Route) => {
      signal.throwIfAborted();
      const path = await dial(route, signal);
      if (signal.aborted || !path.available) {
        path.close();
        throw new LinkLost();
      }
      return path;
    };
    const connecting = (async () => {
      if (!restore) this.setStatus("connecting");
      try {
        return await dialRoute("direct");
      } catch (error) {
        if (!(error instanceof LinkLost)) throw error;
        if (restore && current?.available && !signal.aborted) {
          this.restoreAt = Date.now() + retryDirect;
          return current;
        }
        this.setStatus("relaying");
        return dialRoute("relay");
      }
    })();
    const path = await connecting;
    if (signal.aborted) {
      path.close();
      throw new LinkLost();
    }
    if (current !== path) {
      current?.close();
      this.path = path;
      this.restoreAt = Date.now() + retryDirect;
    }
    this.setStatus(path.route);
    return path;
  }

  async ready(dial: Dial<P>, restore: boolean, notify?: StatusCallback, signal?: AbortSignal) {
    signal?.throwIfAborted();
    this.controller.signal.throwIfAborted();
    clearTimeout(this.timer);
    if (notify) this.listeners.add(notify);
    try {
      const retry = restore && this.path?.route === "relay" && Date.now() >= this.restoreAt;
      if (!this.pending && (!this.path?.available || retry))
        this.pending = this.open(dial, retry).finally(() => {
          this.pending = undefined;
          this.idle();
        });
      notify?.(this.state);
      return await untilAborted(this.pending ?? Promise.resolve(this.path!), signal);
    } finally {
      if (notify) this.listeners.delete(notify);
    }
  }

  idle() {
    clearTimeout(this.timer);
    if (this.pending || this.users || this.controller.signal.aborted) return;
    if (this.path?.route === "direct" && this.path.available && this.focused) return;
    if (!this.path?.available && !this.focused) return this.expire();
    this.timer = peerTimer(
      () => {
        if (this.users) return;
        const path = this.path;
        this.path = undefined;
        path?.close();
        if (!this.focused) this.expire();
      },
      this.path?.route === "relay" ? relayIdle : directIdle,
    );
  }

  close() {
    clearTimeout(this.timer);
    this.controller.abort(new LinkLost());
    this.path?.close();
    this.path = undefined;
  }
}

export class PeerPool<K, P extends PooledPath> {
  private readonly entries = new Map<K, Entry<P>>();

  private entry(key: K) {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = new Entry(() => this.drop(key));
      this.entries.set(key, entry);
    }
    return entry;
  }

  acquire(key: K, dial: Dial<P>) {
    const entry = this.entry(key);
    const restore = entry.users++ === 0;
    const own = new AbortController();
    let first = true;
    return {
      ready(notify?: StatusCallback, signal?: AbortSignal) {
        const current = first;
        first = false;
        return entry.ready(
          dial,
          restore && current,
          notify,
          signal ? AbortSignal.any([own.signal, signal]) : own.signal,
        );
      },
      close() {
        if (own.signal.aborted) return;
        own.abort(new LinkLost());
        entry.users--;
        entry.idle();
      },
    };
  }

  warm(key: K, dial: Dial<P>) {
    const entry = this.entry(key);
    entry.focused++;
    void entry.ready(dial, false).catch(() => undefined);
    return () => {
      entry.focused--;
      entry.idle();
    };
  }

  readyPath(key: K) {
    return this.entries.get(key)?.readyPath();
  }

  drop(key: K) {
    const entry = this.entries.get(key);
    this.entries.delete(key);
    entry?.close();
  }

  close() {
    for (const key of this.entries.keys()) this.drop(key);
  }
}

export class DevicePairs<P extends PooledPath> {
  private readonly keys = new WeakMap<object, WeakMap<object, object>>();
  private readonly pool = new PeerPool<object, P>();

  acquire(a: object, b: object, dial: Dial<P>) {
    let key = this.keys.get(a)?.get(b) ?? this.keys.get(b)?.get(a);
    if (!key) {
      key = {};
      let peers = this.keys.get(a);
      if (!peers) this.keys.set(a, (peers = new WeakMap()));
      peers.set(b, key);
    }
    return this.pool.acquire(key, dial);
  }

  close() {
    this.pool.close();
  }
}
