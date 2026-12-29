import { AsyncLocalStorage } from "node:async_hooks";
import type { Session, TurnHandle } from "./session";
import type { AbortReason, DriverId, TurnInput } from "./types";

export interface SchedulingOptions {
  readonly concurrency?: number;
  readonly perDriver?: Readonly<Partial<Record<DriverId, number>>>;
  readonly maxQueued?: number;
}

interface Request {
  start(): void;
  cancel(error: Error): void;
}

interface DriverQueue {
  limit: number;
  running: number;
  ready: Set<SessionQueue>;
}

interface SessionQueue {
  driver: DriverQueue;
  session: Session;
  running: number;
  dispatched?: boolean;
  pending: Set<Request>;
  stopping?: Promise<void>;
}

function limit(value: number, minimum = 1) {
  if (!Number.isSafeInteger(value) || value < minimum)
    throw new RangeError(`Expected a scheduling limit of at least ${minimum}`);
  return value;
}

function cancelled(signal?: AbortSignal): Error {
  return signal?.reason instanceof Error ? signal.reason : new Error("Turn cancelled");
}

export class TurnScheduler {
  private readonly concurrency: number;
  private readonly maxQueued: number;
  private readonly drivers = new Map<DriverId, DriverQueue>();
  private readonly ready = new Set<DriverQueue>();
  private draining = false;
  private running = 0;
  private queued = 0;

  constructor(options: SchedulingOptions = {}) {
    this.concurrency = limit(options.concurrency ?? Number.MAX_SAFE_INTEGER);
    this.maxQueued = limit(options.maxQueued ?? 256, 0);
    for (const [id, count] of Object.entries(options.perDriver ?? {})) {
      if (count !== undefined)
        this.drivers.set(id, { limit: limit(count), running: 0, ready: new Set() });
    }
  }

  attach(session: Session) {
    let driver = this.drivers.get(session.driver);
    if (!driver) {
      driver = { limit: this.concurrency, running: 0, ready: new Set() };
      this.drivers.set(session.driver, driver);
    }
    const queue: SessionQueue = { session, driver, running: 0, pending: new Set() };
    let closing: Promise<void> | undefined;
    const cancelAll = () => {
      for (const request of queue.pending) request.cancel(cancelled());
    };
    return {
      send: (input: TurnInput) => {
        if (closing) throw new Error("Session is closed");
        if (queue.dispatched || queue.pending.size || queue.stopping)
          throw new Error("Session is busy");
        return this.start(queue, input, false);
      },
      dispatch: (input: TurnInput, signal?: AbortSignal) => this.dispatch(queue, input, signal),
      abort: (reason?: AbortReason) => {
        cancelAll();
        return this.abort(queue, reason);
      },
      close: () => {
        if (closing) return closing;
        cancelAll();
        closing = queue.stopping = session.close();
        return closing;
      },
    };
  }

  private capacity(driver: DriverQueue) {
    return this.running < this.concurrency && driver.running < driver.limit;
  }

  private abort(queue: SessionQueue, reason?: AbortReason) {
    if (queue.stopping) return queue.stopping;
    const stopping = queue.session.abort(reason).finally(() => {
      if (queue.stopping !== stopping) return;
      queue.stopping = undefined;
      this.refresh(queue);
    });
    queue.stopping = stopping;
    return stopping;
  }

  private start(queue: SessionQueue, input: TurnInput, dispatched: boolean, signal?: AbortSignal) {
    if (!this.capacity(queue.driver)) throw new Error("Turn concurrency limit reached");
    this.running++;
    queue.driver.running++;
    if (queue.driver.running === queue.driver.limit) this.ready.delete(queue.driver);
    queue.running++;
    queue.dispatched = dispatched;
    const release = () => {
      this.running--;
      queue.driver.running--;
      queue.running--;
      queue.dispatched = false;
      this.refresh(queue);
    };
    const abort = () => void this.abort(queue, "user").catch(() => {});
    const finish = () => {
      signal?.removeEventListener("abort", abort);
      if (queue.stopping) void queue.stopping.then(release, release);
      else release();
    };
    try {
      const turn = queue.session.send(input);
      void turn.result.then(finish, finish);
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort, { once: true });
      return turn;
    } catch (error) {
      release();
      throw error;
    }
  }

  private dispatch(
    queue: SessionQueue,
    input: TurnInput,
    signal?: AbortSignal,
  ): Promise<TurnHandle> {
    return new Promise<TurnHandle>((resolve, reject) => {
      if (signal?.aborted) throw cancelled(signal);
      if (!queue.running && !queue.stopping && !queue.pending.size && this.capacity(queue.driver)) {
        resolve(this.start(queue, input, true, signal));
        return;
      }
      if (this.queued >= this.maxQueued) throw new Error("Turn queue is full");
      const abort = () => request.cancel(cancelled(signal));
      const remove = () => {
        signal?.removeEventListener("abort", abort);
        this.queued--;
        queue.pending.delete(request);
      };
      const request: Request = {
        // A different agent can release the slot. Keep the original caller's async context.
        start: AsyncLocalStorage.bind(() => {
          remove();
          try {
            resolve(this.start(queue, input, true, signal));
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        }),
        cancel: (error) => {
          remove();
          reject(error);
          this.refresh(queue);
        },
      };
      queue.pending.add(request);
      this.queued++;
      signal?.addEventListener("abort", abort, { once: true });
      this.refresh(queue);
    });
  }

  private refresh(queue: SessionQueue) {
    const driver = queue.driver;
    if (queue.pending.size && !queue.running && !queue.stopping) driver.ready.add(queue);
    else driver.ready.delete(queue);
    if (driver.ready.size && driver.running < driver.limit) this.ready.add(driver);
    else this.ready.delete(driver);
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.running < this.concurrency && this.ready.size) {
        const next = this.ready.values().next().value!;
        this.ready.delete(next);
        const lane = next.ready.values().next().value!;
        next.ready.delete(lane);
        lane.pending.values().next().value!.start();
        if (next.ready.size && next.running < next.limit) this.ready.add(next);
      }
    } finally {
      this.draining = false;
    }
  }
}
