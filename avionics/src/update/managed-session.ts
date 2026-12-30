import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { errorMessage } from "../transport/json-rpc";
import { BaseTurnHandle, type Driver, type DriverLaunchOptions, type Session } from "../session";
import type { HarnessSlot } from "./slot-store";
import type {
  AbortReason,
  McpServerSpec,
  SessionPatch,
  SessionSnapshot,
  SessionSpec,
  TurnInput,
  AvionicsEvent,
} from "../types";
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
  private untrack: () => Promise<void>;
  private unsubscribe?: () => void;
  private events = new Set<(event: AvionicsEvent) => void>();
  private active?: ActiveTurn;
  private queued?: ActiveTurn;
  private switching?: Promise<void | "deferred">;
  private readiness?: Promise<void>;
  private verified?: { session: Session; epoch?: number };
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
  get startupEpoch() {
    return this.inner.startupEpoch;
  }
  get hasPendingWork() {
    return this.inner.hasPendingWork;
  }

  private hasWork(): boolean {
    if (this.active || this.readiness || this.hasPendingWork) return true;
    const state = this.inner.state();
    return (
      state.runState !== "idle" ||
      state.isRunning ||
      state.backgroundTasks.length > 0 ||
      !!state.wake
    );
  }

  canSwitch(): boolean {
    return !this.closed && !this.switching && !this.queued && !this.hasWork();
  }

  usesSlot(slot: HarnessSlot): boolean {
    // A handshake can still need either executable until it settles.
    return this.closed || !!this.switching || this.slot?.directory === slot.directory;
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
      if (target?.directory !== this.slot?.directory) {
        this.queued = turn;
        void this.switchVersion(target, this.updater.backgroundDrain === "idle" ? "idle" : 0)
          .then(
            (result) => {
              if (target && result !== "deferred")
                return this.updater.launchResult(this.driver, target);
            },
            (error: unknown) =>
              target &&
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
        const unsubscribe = actual.on((event) => {
          if ((event.kind === "result" || event.kind === "error") && this.active === turn)
            this.active = undefined;
          turn.handle.emit(event);
        });
        try {
          turn.handle.finish(await actual.result);
        } finally {
          unsubscribe();
        }
      } catch (error) {
        if (this.active === turn) this.active = undefined;
        if (!turn.cancelled) {
          const failure: AvionicsEvent = { kind: "error", content: errorMessage(error) };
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
    const inner = this.inner;
    const ready = inner.ready?.();
    if (!ready) {
      if (!slot) return Promise.resolve();
      return Promise.reject(new Error("Managed harness does not expose a startup handshake"));
    }
    this.readiness = ready
      .then(
        () => {
          const epoch = inner.startupEpoch;
          const unchanged = this.verified?.session === inner && this.verified.epoch === epoch;
          if (inner === this.inner && !unchanged && !this.switching && !this.closed) {
            this.verified = { session: inner, epoch };
            if (slot) void this.updater.launchResult(this.driver, slot).catch(() => {});
          }
        },
        (reason: unknown) => {
          this.readiness = undefined;
          const error = new Error(errorMessage(reason));
          if (this.verified?.session === inner) this.verified = undefined;
          if (
            slot &&
            inner === this.inner &&
            !this.switching &&
            !this.closed &&
            !this.active?.cancelled
          ) {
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
    return {
      ...this.launch,
      executable: slot ? this.updater.executable(this.driver, slot) : this.launch.executable,
    };
  }

  switchVersion(slot: HarnessSlot | undefined, drain: number | "idle"): Promise<void | "deferred"> {
    const previous = this.switching;
    const isTarget = () => this.updater.current(this.driver)?.directory === slot?.directory;
    const switcher = async (): Promise<void | "deferred"> => {
      await previous?.catch(() => {});
      if (this.closed || this.slot?.directory === slot?.directory || !isTarget()) return;
      // A driver can wake after the updater checked the entire group.
      if (drain === "idle" && this.hasWork()) return "deferred";
      const deadline = Date.now() + (drain === "idle" ? 0 : Math.max(0, drain));
      while (drain !== "idle" && !this.closed && (this.active || this.inner.state().isRunning)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          await this.abortActive("swap");
          break;
        }
        // A driver may wake on its own, without a managed turn handle.
        if (!this.active) {
          await delay(Math.min(25, remaining));
          continue;
        }
        const timer = new AbortController();
        try {
          await Promise.race([
            this.active.handle.result,
            delay(Math.min(remaining, 2_147_483_647), undefined, { signal: timer.signal }),
          ]);
        } finally {
          timer.abort();
        }
      }
      if (this.closed || !isTarget()) return;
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
        if (isTarget()) {
          this.slot = slot;
          this.verified = { session: candidate, epoch: candidate.startupEpoch };
        } else {
          await candidate.close();
          if (!this.closed) this.inner = this.driverImpl.resume(saved, this.launchFor(this.slot));
        }
      } catch (error) {
        await candidate?.close();
        if (this.closed) return;
        this.inner = this.driverImpl.resume(saved, this.launchFor(this.slot));
        throw error;
      } finally {
        if (!this.closed) this.subscribe();
      }
    };
    const switching = switcher().finally(() => {
      if (this.switching !== switching) return;
      this.switching = undefined;
      const next = this.queued;
      this.queued = undefined;
      if (next && !this.closed) this.start(next);
      return this.updater.collectRetired(this.driver);
    });
    this.switching = switching;
    return switching;
  }

  private subscribe(): void {
    this.unsubscribe = this.inner.on((event) => this.emit(event));
  }

  private emit(event: AvionicsEvent): void {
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
    this.verified = undefined;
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
    this.cancelQueue();
    if (this.active) this.active.cancelled = true;
    this.unsubscribe?.();
    this.events.clear();
    await this.inner.close();
    await this.switching?.catch(() => {});
    await this.active?.handle.result;
    await this.untrack();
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
    const running = !!this.active || !!this.queued;
    return {
      ...state,
      isRunning: running || state.isRunning,
      runState: running ? ("working" as const) : state.runState,
      driverVersion: this.slot?.version ?? state.driverVersion,
    };
  }

  on(listener: (event: AvionicsEvent) => void): () => void {
    this.events.add(listener);
    return () => this.events.delete(listener);
  }
}
