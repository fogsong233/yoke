import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { errorMessage } from "./rpc";
import { BaseTurnHandle, type Driver, type DriverLaunchOptions, type Session } from "./session";
import type { HarnessSlot } from "./slot-store";
import type {
  AbortReason,
  McpServerSpec,
  SessionPatch,
  SessionSnapshot,
  SessionSpec,
  TurnInput,
  YokeEvent,
} from "./types";
import type { BackgroundUpdater, UpdateSession } from "./updater";

interface ActiveTurn {
  readonly handle: BaseTurnHandle;
  readonly input: TurnInput;
  cancelled: boolean;
}

export class ManagedSession implements Session, UpdateSession {
  private inner: Session;
  private launch: DriverLaunchOptions;
  private slot?: HarnessSlot;
  private untrack: () => void;
  private unsubscribe?: () => void;
  private events = new Set<(event: YokeEvent) => void>();
  private active?: ActiveTurn;
  private queued?: ActiveTurn;
  private switching?: Promise<void>;
  private readiness?: Promise<void>;
  private closed = false;

  constructor(
    private readonly driverImpl: Driver,
    private readonly updater: BackgroundUpdater,
    spec: SessionSpec,
    launch: DriverLaunchOptions,
    saved?: SessionSnapshot,
  ) {
    this.slot = updater.current(spec.driver);
    this.launch = { ...launch, mcpServers: launch.mcpServers ?? spec.mcpServers };
    this.inner = saved
      ? driverImpl.resume(saved, this.launchFor(this.slot))
      : driverImpl.open(spec, this.launchFor(this.slot));
    this.subscribe();
    this.untrack = updater.track(this);
  }

  get id() {
    return this.inner.id;
  }
  get driver() {
    return this.driverImpl.id;
  }
  get capabilities() {
    return this.driverImpl.capabilities;
  }

  send(input: TurnInput): BaseTurnHandle {
    if (this.closed) throw new Error("Session is closed");
    if (this.queued || (this.active && !this.switching)) throw new Error("Session is busy");
    const turn = {
      handle: new BaseTurnHandle(input.inputId ?? randomUUID()),
      input,
      cancelled: false,
    };
    if (this.switching) this.queued = turn;
    else {
      const target = this.updater.current(this.driver);
      if (target && target.directory !== this.slot?.directory) {
        this.queued = turn;
        void this.switchVersion(target, 0)
          .then(
            () => this.updater.launchResult(this.driver, target),
            (error: unknown) =>
              this.updater.launchResult(this.driver, target, new Error(errorMessage(error))),
          )
          .catch(() => {});
      } else this.start(turn);
    }
    return turn.handle;
  }

  private start(turn: ActiveTurn): void {
    this.active = turn;
    const run = async () => {
      const inner = this.inner;
      try {
        await this.ready();
        if (turn.cancelled) return;
        const actual = inner.send(turn.input);
        for await (const event of actual) {
          if (event.kind !== "result" && event.kind !== "error") turn.handle.emit(event);
          else {
            if (this.active === turn) this.active = undefined;
            turn.handle.emit(event);
          }
        }
        turn.handle.finish(await actual.result);
      } catch (error) {
        if (this.active === turn) this.active = undefined;
        if (!turn.cancelled) {
          const failure: YokeEvent = { kind: "error", content: errorMessage(error) };
          turn.handle.emit(failure);
          this.emit(failure);
        }
      } finally {
        if (this.active === turn) this.active = undefined;
        if (turn.cancelled) turn.handle.emit({ kind: "result", content: "", interrupted: true });
      }
    };
    void run();
  }

  ready(): Promise<void> {
    if (this.readiness) return this.readiness;
    const slot = this.slot;
    const ready = this.inner.ready?.();
    if (!ready) {
      if (!slot) return Promise.resolve();
      return Promise.reject(new Error("Managed harness does not expose a startup handshake"));
    }
    this.readiness = ready
      .then(
        () => {
          if (slot) void this.updater.launchResult(this.driver, slot).catch(() => {});
        },
        (reason: unknown) => {
          this.readiness = undefined;
          const error = new Error(errorMessage(reason));
          if (slot && !this.closed && !this.active?.cancelled) {
            void this.updater.launchResult(this.driver, slot, error).catch(() => {});
          }
          throw error;
        },
      )
      .finally(() => {
        this.readiness = undefined;
      });
    return this.readiness;
  }

  private launchFor(slot?: HarnessSlot): DriverLaunchOptions {
    return { ...this.launch, executable: slot && this.updater.executable(this.driver, slot) };
  }

  switchVersion(slot: HarnessSlot, drainTimeoutMs: number): Promise<void> {
    if (this.closed || this.slot?.directory === slot.directory) return Promise.resolve();
    if (this.switching) return this.switching.then(() => this.switchVersion(slot, drainTimeoutMs));
    const switcher = async () => {
      const deadline = Date.now() + Math.max(0, drainTimeoutMs);
      while (!this.closed && (this.active || this.inner.state().isRunning)) {
        if (Date.now() >= deadline) {
          await this.abortActive("swap");
          break;
        }
        await delay(Math.min(25, deadline - Date.now()));
      }
      if (this.closed) return;
      const old = this.inner;
      const saved = old.snapshot();
      this.unsubscribe?.();
      this.readiness = undefined;
      await old.close();
      if (this.closed) return;
      let candidate: Session | undefined;
      try {
        candidate = this.driverImpl.resume(saved, this.launchFor(slot));
        this.inner = candidate;
        if (!candidate.ready)
          throw new Error("Managed harness does not expose a startup handshake");
        await candidate.ready();
        if (this.closed) return;
        this.slot = slot;
      } catch (error) {
        await candidate?.close();
        if (this.closed) return;
        this.inner = this.driverImpl.resume(saved, this.launchFor(this.slot));
        throw error;
      } finally {
        if (!this.closed) this.subscribe();
      }
    };
    this.switching = switcher().finally(() => {
      this.switching = undefined;
      const next = this.queued;
      this.queued = undefined;
      if (next && !this.closed) this.start(next);
    });
    return this.switching;
  }

  private subscribe(): void {
    this.unsubscribe = this.inner.on((event) => this.emit(event));
  }

  private emit(event: YokeEvent): void {
    for (const listener of this.events) listener(event);
  }

  steer(input: TurnInput) {
    return this.inner.steer(input);
  }
  interrupt(): Promise<boolean> {
    if (this.queued && !this.active) {
      this.cancelQueue();
      return Promise.resolve(true);
    }
    if (this.active && !this.inner.state().isRunning) {
      return this.abortActive("user").then(() => true);
    }
    return this.inner.interrupt();
  }

  private cancelQueue(): void {
    this.queued?.handle.emit({ kind: "result", content: "", interrupted: true });
    this.queued = undefined;
  }

  private async abortActive(reason?: AbortReason): Promise<void> {
    const active = this.active;
    if (active) active.cancelled = true;
    this.readiness = undefined;
    await this.inner.abort(reason);
    if (active) await active.handle.result;
  }

  async abort(reason?: AbortReason): Promise<void> {
    this.cancelQueue();
    await this.abortActive(reason);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.untrack();
    this.cancelQueue();
    if (this.active) this.active.cancelled = true;
    this.unsubscribe?.();
    this.events.clear();
    await this.inner.close();
    await this.switching?.catch(() => {});
    await this.active?.handle.result;
  }

  async configure(patch: SessionPatch) {
    await this.switching?.catch(() => {});
    this.readiness = undefined;
    return this.inner.configure(patch);
  }

  async setMcpServers(servers: Readonly<Record<string, McpServerSpec>>) {
    await this.switching?.catch(() => {});
    await this.inner.setMcpServers(servers);
    this.launch = { ...this.launch, mcpServers: servers };
    this.readiness = undefined;
  }

  stopTask(taskId: string) {
    return this.inner.stopTask(taskId);
  }
  cancelWake() {
    return this.inner.cancelWake();
  }
  snapshot() {
    return this.inner.snapshot();
  }
  state() {
    const state = this.inner.state();
    return { ...state, driverVersion: this.slot?.version ?? state.driverVersion };
  }

  on(listener: (event: YokeEvent) => void): () => void {
    this.events.add(listener);
    return () => this.events.delete(listener);
  }
}
