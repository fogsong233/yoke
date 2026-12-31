import { PeerFailure } from "./route";
import { LinkLost, type ConnectionStatus, type Route, type StatusCallback } from "./route";
import { unrefTimer } from "../timer";
export { PEER_SETUP_MS as setupTime } from "../kernel/bindings";
type Dial<P> = (route: Route, signal: AbortSignal, checking: () => void) => Promise<P>;
export interface PooledPath {
  readonly route: Route;
  readonly available: boolean;
  close(): void;
}

export const directIdle = 10 * 60_000;
export const relayIdle = 25_000;
const retryDirect = 30_000;
const directHeadStart = 900;
const restoreBudget = 300;

export function peerTimer(run: () => void, delay: number) {
  return unrefTimer(setTimeout(run, delay));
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
  private accelerate?: () => void;
  private path?: P;
  private timer?: ReturnType<typeof peerTimer>;
  private restoreAt = 0;
  private listeners = new Set<StatusCallback>();
  private state: ConnectionStatus = "connecting";
  users = 0;
  focused = 0;

  constructor(private readonly expire: () => void) {}

  readyPath() {
    return this.path?.available ? this.path : undefined;
  }

  private setStatus(next: ConnectionStatus) {
    this.state = next;
    for (const listen of this.listeners) listen(next);
  }

  private async connect(dial: Dial<P>, standby?: P) {
    const signal = this.controller.signal;
    const attempts = { direct: new AbortController(), relay: new AbortController() };
    let timer: ReturnType<typeof peerTimer> | undefined;
    let restoreTimer: ReturnType<typeof peerTimer> | undefined;
    let fallback: Promise<P> | undefined;
    let selected: P | undefined;
    const opened: P[] = [];
    const attempt = async (route: Route, checking: () => void) => {
      const active = AbortSignal.any([signal, attempts[route].signal]);
      active.throwIfAborted();
      const path = await dial(route, active, checking);
      if (active.aborted || !path.available) {
        path.close();
        throw new LinkLost();
      }
      opened.push(path);
      return path;
    };
    const relay = () => (fallback ??= attempt("relay", () => {}));
    let slow = false;
    const fasterRelay = new Promise<P>((resolve) => {
      if (standby) {
        restoreTimer = peerTimer(() => {
          if (standby.available) resolve(standby);
        }, restoreBudget);
      }
      this.accelerate = () => {
        if (!slow || !this.users || signal.aborted || fallback) return;
        // A missing TURN service must not preempt a slow but viable direct connection.
        void relay().then(resolve, () => {});
      };
    });
    const checking = () => {
      if (timer || attempts.direct.signal.aborted) return;
      timer = peerTimer(() => {
        slow = true;
        this.accelerate?.();
      }, directHeadStart);
    };
    try {
      selected = await Promise.race([attempt("direct", checking), fasterRelay]);
    } catch (error) {
      if (!(error instanceof LinkLost) || signal.aborted) throw error;
      if (standby?.available) selected = standby;
      else {
        this.setStatus("relaying");
        // The direct handshake may have held the last connection slot during the race.
        selected = fallback
          ? await fallback.catch((error: unknown) => {
              if (!(error instanceof PeerFailure) || error.code !== "capacity") throw error;
              return attempt("relay", () => {});
            })
          : await relay();
      }
    } finally {
      clearTimeout(timer);
      clearTimeout(restoreTimer);
      this.accelerate = undefined;
      for (const route of ["direct", "relay"] as const)
        if (selected?.route !== route) attempts[route].abort(new LinkLost());
      for (const path of opened) if (path !== selected) path.close();
    }
    if (!selected?.available) throw new LinkLost();
    return selected;
  }

  private async open(dial: Dial<P>, restore: boolean) {
    const { signal } = this.controller;
    const current = this.path;
    if (!current?.available) current?.close();
    const standby = restore && current?.available ? current : undefined;
    this.setStatus("connecting");
    const path = await this.connect(dial, standby);
    if (signal.aborted) {
      path.close();
      throw new LinkLost();
    }
    if (current !== path) {
      current?.close();
      this.path = path;
    }
    this.restoreAt = Date.now() + retryDirect;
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
      this.accelerate?.();
      notify?.(this.state);
      return await untilAborted(this.pending ?? Promise.resolve(this.path!), signal);
    } finally {
      if (notify) this.listeners.delete(notify);
    }
  }

  idle() {
    clearTimeout(this.timer);
    if (this.users || this.controller.signal.aborted) return;
    if (this.pending) {
      if (!this.focused && !this.path?.available) this.expire();
      return;
    }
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

  readyPath(a: object, b: object) {
    const key = this.keys.get(a)?.get(b) ?? this.keys.get(b)?.get(a);
    return key ? this.pool.readyPath(key) : undefined;
  }

  close() {
    this.pool.close();
  }
}
