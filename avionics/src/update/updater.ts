import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, lstatSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { abortable } from "../lifetime";
import { errorMessage } from "../transport/json-rpc";
import { smokeEnvironment, type SmokeProbe } from "./smoke-probe";
import { checkEntrypoint, SlotStore, type HarnessSlot, type SlotState } from "./slot-store";
import type { DriverId, UpdatePlan, UpdateResult, UpdaterEvent, UpdateStatus } from "../types";

export interface UpdatePolicy {
  readonly enabled: boolean;
  readonly intervalMs?: number;
  readonly channel?: string;
  readonly maxDrainMs?: number;
  /** Timed updates and automatic recovery. Manual apply/rollback still drain by deadline. */
  readonly background?: "drain" | "idle";
}

export interface HarnessUpdater {
  status(): Readonly<Partial<Record<DriverId, UpdateStatus>>>;
  check(driver?: DriverId): Promise<readonly UpdatePlan[]>;
  apply(driver: DriverId, opts?: { readonly drainTimeoutMs?: number }): Promise<UpdateResult>;
  rollback(driver: DriverId): Promise<void>;
  on(listener: (event: UpdaterEvent) => void): () => void;
}

export class NoopUpdater implements HarnessUpdater {
  private readonly statuses = new Map<DriverId, UpdateStatus>();

  constructor(drivers: readonly DriverId[] = []) {
    for (const id of drivers) {
      this.statuses.set(id, { driver: id, state: "idle" });
    }
  }

  status(): Readonly<Partial<Record<DriverId, UpdateStatus>>> {
    return Object.fromEntries(this.statuses);
  }

  check(driver?: DriverId): Promise<readonly UpdatePlan[]> {
    const ids = driver ? [driver] : this.statuses.keys();
    const now = Date.now();
    for (const id of ids) {
      this.statuses.set(id, { driver: id, state: "idle", lastCheckedAt: now });
    }
    return Promise.resolve([]);
  }

  apply(driver: DriverId): Promise<UpdateResult> {
    return Promise.resolve({
      driver,
      applied: false,
      reason: "Auto-update is disabled on this platform",
    });
  }

  rollback(_driver: DriverId): Promise<void> {
    return Promise.resolve();
  }

  on(_listener: (event: UpdaterEvent) => void): () => void {
    return () => {};
  }
}

export type HarnessRelease = {
  readonly version: string;
  readonly url: string;
  readonly entrypoint: string;
} & (
  | { readonly sha256: string; readonly sha512?: never }
  | { readonly sha512: string; readonly sha256?: never }
);

export interface ReleaseSource {
  latest(options: {
    driver: DriverId;
    currentVersion?: string;
    channel?: string;
    signal: AbortSignal;
  }): Promise<HarnessRelease | null>;
  readonly smoke: SmokeProbe;
  download?(release: HarnessRelease, file: string, signal: AbortSignal): Promise<void>;
  verify?(release: HarnessRelease, file: string, signal: AbortSignal): Promise<void>;
  install?(
    release: HarnessRelease,
    file: string,
    destination: string,
    signal: AbortSignal,
  ): Promise<void>;
}

export interface HarnessUpdaterOptions {
  /** Managed releases are staged and installed inside this store. */
  readonly store: SlotStore;
  /** Only drivers registered here use managed slots. System CLI installs are never rewritten. */
  readonly harnesses: Readonly<Partial<Record<DriverId, ReleaseSource>>>;
  readonly policy?: UpdatePolicy;
  readonly failureThreshold?: number;
  readonly stageTimeoutMs?: number;
  readonly smokeTimeoutMs?: number;
  readonly backgroundCheck?: (driver: DriverId) => boolean;
}

export interface UpdateSession {
  readonly driver: DriverId;
  canSwitch?(): boolean;
  usesSlot?(slot: HarnessSlot): boolean;
  switchVersion(slot: HarnessSlot | undefined, drain: number | "idle"): Promise<void | "deferred">;
}

type SwitchOutcome = PromiseSettledResult<void | "deferred">;
const switched = (result: SwitchOutcome) =>
  result.status === "fulfilled" && result.value !== "deferred";

const DEFAULT_DRAIN = 30_000;
const DEFAULT_INTERVAL = 6 * 60 * 60_000;

export async function downloadArtifact(
  release: Pick<HarnessRelease, "url">,
  file: string,
  signal: AbortSignal,
) {
  const url = new URL(release.url);
  if (url.protocol !== "https:") throw new Error("Harness release downloads require HTTPS");
  const response = await fetch(url, { signal, redirect: "error" });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Harness download failed (${response.status})`);
  }
  await pipeline(
    Readable.fromWeb(response.body),
    createWriteStream(file, { flags: "wx", mode: 0o600 }),
    {
      signal,
    },
  );
}

async function checksum(
  file: string,
  algorithm: "sha256" | "sha512",
  signal: AbortSignal,
): Promise<string> {
  if (!(await lstat(file)).isFile()) throw new Error("Harness artifact is not a regular file");
  const hash = createHash(algorithm);
  await pipeline(createReadStream(file, { highWaterMark: 1024 * 1024 }), hash, { signal });
  return hash.digest("hex");
}

export async function verifyArtifact(
  release: Pick<HarnessRelease, "sha256" | "sha512">,
  file: string,
  signal: AbortSignal,
): Promise<string> {
  const algorithm = release.sha256 === undefined ? "sha512" : "sha256";
  const expected = release[algorithm]?.toLowerCase();
  const actual = await checksum(file, algorithm, signal);
  if (expected !== actual)
    throw new Error(
      `Harness ${algorithm === "sha256" ? "SHA-256" : "SHA-512"} verification failed`,
    );
  return algorithm === "sha256" ? actual : checksum(file, "sha256", signal);
}

function inside(base: string, file: string): boolean {
  const fromBase = relative(base, file);
  return Boolean(
    fromBase && fromBase !== ".." && !fromBase.startsWith(".." + sep) && !isAbsolute(fromBase),
  );
}

export class BackgroundUpdater implements HarnessUpdater {
  private readonly statuses = new Map<DriverId, UpdateStatus>();
  private readonly sessions = new Set<UpdateSession>();
  private readonly retired = new Map<HarnessSlot, DriverId>();
  private readonly subscribers = new Set<(event: UpdaterEvent) => void>();
  private readonly pending = new Map<DriverId, Promise<unknown>>();
  private readonly releases = new Map<DriverId, HarnessRelease | null>();
  private readonly policy: UpdatePolicy;
  private lifetime = new AbortController();
  private timer?: NodeJS.Timeout;
  private tick?: Promise<void>;

  constructor(private readonly options: HarnessUpdaterOptions) {
    this.policy = options.policy ?? { enabled: true };
    for (const driver of Object.keys(options.harnesses)) {
      // Load slot metadata lazily so a damaged optional harness cannot stop its host.
      this.setStatus(driver, { state: "idle" }, {});
    }
    if (this.policy.enabled) this.start();
  }

  start(): void {
    if (!this.policy.enabled || this.timer) return;
    if (this.lifetime.signal.aborted) this.lifetime = new AbortController();
    this.timer = setInterval(() => {
      if (this.tick) return;
      const drivers = Object.keys(this.options.harnesses).filter(
        (id) => this.options.backgroundCheck?.(id) ?? true,
      );
      this.tick = Promise.all(drivers.map((id) => this.check(id)))
        .then(async (plans) => {
          for (const plan of plans.flat()) {
            if (plan.updateAvailable && !this.lifetime.signal.aborted) {
              await this.applyRelease(plan.driver, this.backgroundDrain).catch((error: unknown) => {
                this.fail(plan.driver, error);
              });
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          this.tick = undefined;
        });
    }, this.policy.intervalMs ?? DEFAULT_INTERVAL);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    this.lifetime.abort(new Error("Harness updater stopped"));
    await Promise.allSettled([...this.pending.values(), this.tick]);
  }

  current(driver: DriverId): HarnessSlot | undefined {
    return this.options.store.load(driver).current;
  }

  executable(driver: DriverId, slot: HarnessSlot): string {
    return resolve(this.options.store.executable(driver, slot));
  }

  manages(driver: DriverId): boolean {
    return this.policy.enabled && Object.hasOwn(this.options.harnesses, driver);
  }

  get backgroundDrain() {
    return this.policy.background === "idle" ? "idle" : (this.policy.maxDrainMs ?? DEFAULT_DRAIN);
  }

  private canSwitch(driver: DriverId): boolean {
    for (const session of this.sessions)
      if (session.driver === driver && !session.canSwitch?.()) return false;
    return true;
  }

  track(session: UpdateSession): () => Promise<void> {
    this.sessions.add(session);
    return () => {
      this.sessions.delete(session);
      return this.collectRetired(session.driver);
    };
  }

  on(listener: (event: UpdaterEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  private emit(event: UpdaterEvent): void {
    for (const listener of this.subscribers) {
      try {
        listener(event);
      } catch {
        // Observers cannot interrupt a committed slot transition.
      }
    }
  }

  status(): Readonly<Partial<Record<DriverId, UpdateStatus>>> {
    return Object.fromEntries(this.statuses);
  }

  private setStatus(
    driver: DriverId,
    update: Partial<UpdateStatus>,
    slots = this.options.store.load(driver),
  ) {
    this.statuses.set(driver, {
      state: "idle",
      ...this.statuses.get(driver),
      driver,
      currentVersion: slots.current?.version,
      previousVersion: slots.previous?.version,
      ...update,
    });
  }

  private serial<T>(driver: DriverId, operation: () => Promise<T>): Promise<T> {
    const result = Promise.resolve(this.pending.get(driver))
      .catch(() => {})
      .then(operation);
    this.pending.set(driver, result);
    const release = () => {
      if (this.pending.get(driver) === result) this.pending.delete(driver);
    };
    void result.then(release, release);
    return result;
  }

  private async latest(driver: DriverId, source: ReleaseSource) {
    const currentVersion = this.current(driver)?.version;
    const lastCheckedAt = Date.now();
    this.setStatus(driver, { state: "checking", lastCheckedAt, error: undefined });
    this.releases.delete(driver);
    const signal = this.stageSignal();
    signal.throwIfAborted();
    const release = await abortable(
      source.latest({
        driver,
        currentVersion,
        channel: this.policy.channel,
        signal,
      }),
      signal,
    );
    const slots = this.options.store.load(driver);
    const plan: UpdatePlan = {
      driver,
      currentVersion,
      targetVersion: release?.version ?? currentVersion ?? "",
      updateAvailable: Boolean(
        release &&
        (release.version !== currentVersion || !this.installed(driver, slots.current)) &&
        release.version !== slots.previous?.version &&
        release.version !== slots.rejectedVersion,
      ),
    };
    this.releases.set(driver, plan.updateAvailable ? release : null);
    this.setStatus(driver, { state: "idle", targetVersion: release?.version });
    this.emit({ type: "checked", plan });
    return plan;
  }

  private installed(driver: DriverId, slot: HarnessSlot | undefined): slot is HarnessSlot {
    return Boolean(
      slot &&
      lstatSync(this.options.store.executable(driver, slot), { throwIfNoEntry: false })?.isFile(),
    );
  }

  async check(driver?: DriverId): Promise<readonly UpdatePlan[]> {
    const drivers = (driver ? [driver] : Object.keys(this.options.harnesses)).filter((id) =>
      this.manages(id),
    );
    const checked = await Promise.all(
      drivers.map((id) =>
        this.serial(id, async () => {
          try {
            return await this.latest(id, this.options.harnesses[id]!);
          } catch (error) {
            this.fail(id, error);
            return null;
          }
        }),
      ),
    );
    return checked.filter((plan): plan is UpdatePlan => plan !== null);
  }

  apply(driver: DriverId, opts: { readonly drainTimeoutMs?: number } = {}): Promise<UpdateResult> {
    return this.applyRelease(
      driver,
      opts.drainTimeoutMs ?? this.policy.maxDrainMs ?? DEFAULT_DRAIN,
    );
  }

  private applyRelease(driver: DriverId, drain: number | "idle"): Promise<UpdateResult> {
    if (!this.manages(driver))
      return Promise.resolve({ driver, applied: false, reason: "Auto-update disabled" });
    return this.serial(driver, () =>
      this.options.store.locked(driver, async () => {
        const from = this.options.store.load(driver);
        const busy = () => drain === "idle" && !this.canSwitch(driver);
        const deferred = () => {
          this.setStatus(driver, { state: "idle" });
          return {
            driver,
            applied: false,
            fromVersion: from.current?.version,
            reason: "Harness busy",
          };
        };
        try {
          const source = this.options.harnesses[driver]!;
          if (!this.releases.has(driver)) await this.latest(driver, source);
          const release = this.releases.get(driver);
          this.releases.delete(driver);
          const current = this.installed(driver, from.current) ? from.current : undefined;
          if (
            !release ||
            release.version === current?.version ||
            release.version === from.rejectedVersion ||
            release.version === from.previous?.version
          ) {
            return {
              driver,
              applied: false,
              fromVersion: from.current?.version,
              reason: "No new release",
            };
          }
          if (busy()) return deferred();
          this.setStatus(driver, { state: "staging", targetVersion: release.version });
          const slot = await this.stage(driver, source, release);
          const slots = {
            current: slot,
            previous: current ?? from.previous,
            failures: 0,
            rejectedVersion: from.rejectedVersion,
          };
          try {
            this.lifetime.signal.throwIfAborted();
            if (busy()) {
              await this.removeSlot(driver, slot);
              return deferred();
            }
            if (this.current(driver)?.directory !== from.current?.directory) {
              throw new Error("Harness slots changed during staging");
            }
            this.options.store.save(driver, slots);
          } catch (error) {
            await this.removeSlot(driver, slot);
            throw error;
          }
          this.setStatus(driver, { state: "draining" }, slots);
          const switching = this.swap(driver, slot, drain);
          this.emit({ type: "staged", driver, version: slot.version });
          const outcomes = await switching;
          if (from.previous && from.previous !== slots.previous)
            await this.retire(driver, from.previous);
          if (from.current && !current) await this.retire(driver, from.current);
          if (await this.started(driver, slot, outcomes, drain)) {
            return {
              driver,
              applied: false,
              fromVersion: from.current?.version,
              toVersion: from.current?.version,
              rolledBack: true,
              reason: "New harness failed to start",
            };
          }
          this.setStatus(driver, { state: "swapped" });
          this.emit({
            type: "swapped",
            driver,
            fromVersion: from.current?.version,
            toVersion: slot.version,
          });
          return {
            driver,
            applied: true,
            fromVersion: from.current?.version,
            toVersion: slot.version,
          };
        } catch (error) {
          return {
            driver,
            applied: false,
            fromVersion: from.current?.version,
            reason: this.fail(driver, error),
          };
        }
      }),
    );
  }

  rollback(driver: DriverId): Promise<void> {
    return this.serial(driver, () =>
      this.options.store.locked(driver, async () => {
        await this.revert(driver, "Manual rollback", this.policy.maxDrainMs ?? DEFAULT_DRAIN);
      }),
    );
  }

  launchResult(driver: DriverId, slot: HarnessSlot, error?: Error): Promise<void> {
    return this.serial(driver, () =>
      this.options.store.locked(driver, async () => {
        const result: PromiseSettledResult<void> = error
          ? { status: "rejected", reason: error }
          : { status: "fulfilled", value: undefined };
        await this.started(driver, slot, [result], this.backgroundDrain);
      }),
    );
  }

  private async stage(
    driver: DriverId,
    source: ReleaseSource,
    release: HarnessRelease,
  ): Promise<HarnessSlot> {
    if (
      !release.version.trim() ||
      !(release.sha256
        ? /^[a-f0-9]{64}$/i.test(release.sha256)
        : /^[a-f0-9]{128}$/i.test(release.sha512 ?? ""))
    ) {
      throw new Error("A harness release requires a version and checksum");
    }
    checkEntrypoint(release.entrypoint);
    const base = resolve(this.options.store.directory(driver));
    await mkdir(base, { recursive: true, mode: 0o700 });
    const stage = await mkdtemp(join(base, "stage-"));
    const signal = this.stageSignal();
    const artifact = join(stage, "download");
    const install = join(stage, "install");
    let pending: Promise<void> | undefined;
    const run = async (work: () => Promise<void>, deadline = signal) => {
      deadline.throwIfAborted();
      const operation = work();
      pending = operation;
      try {
        await abortable(operation, deadline);
      } finally {
        if (!deadline.aborted) pending = undefined;
      }
    };
    const cleanup = () =>
      rm(stage, { recursive: true, force: true, maxRetries: 4 }).catch(() => {});
    try {
      await run(() => (source.download ?? downloadArtifact)(release, artifact, signal));
      if (source.verify) await run(() => source.verify!(release, artifact, signal));
      const digest = await verifyArtifact(release, artifact, signal);
      signal.throwIfAborted();
      const executable = join(install, release.entrypoint);
      await mkdir(install);
      if (source.install) await run(() => source.install!(release, artifact, install, signal));
      else {
        await mkdir(join(executable, ".."), { recursive: true });
        await rename(artifact, executable);
        if (process.platform !== "win32") await chmod(executable, 0o700);
      }
      if (
        !(await lstat(executable)).isFile() ||
        !inside(await realpath(install), await realpath(executable))
      ) {
        throw new Error("Harness installer returned an invalid executable");
      }
      const cwd = join(stage, "smoke");
      const env = await smokeEnvironment(cwd);
      const probeSignal = AbortSignal.any([
        signal,
        AbortSignal.timeout(this.options.smokeTimeoutMs ?? 15_000),
      ]);
      await run(
        () => source.smoke({ driver, executable, cwd, env, signal: probeSignal }),
        probeSignal,
      );
      probeSignal.throwIfAborted();
      const directory = `slot-${randomUUID()}`;
      await rename(install, join(base, directory));
      const slot = {
        version: release.version,
        sha256: digest,
        directory,
        entrypoint: release.entrypoint,
      };
      if (signal.aborted) {
        await this.removeSlot(driver, slot);
        signal.throwIfAborted();
      }
      return slot;
    } finally {
      if (pending) void pending.then(cleanup, cleanup);
      await cleanup();
    }
  }

  private stageSignal(): AbortSignal {
    return AbortSignal.any([
      this.lifetime.signal,
      AbortSignal.timeout(this.options.stageTimeoutMs ?? 120_000),
    ]);
  }

  private async swap(
    driver: DriverId,
    slot: HarnessSlot | undefined,
    drain: number | "idle",
  ): Promise<SwitchOutcome[]> {
    const results: SwitchOutcome[] = [];
    const signal = this.lifetime.signal;
    await Promise.all(
      [...this.sessions]
        .filter((session) => session.driver === driver)
        .map(async (session) => {
          try {
            if (drain === "idle" && !session.canSwitch?.()) {
              results.push({ status: "fulfilled", value: "deferred" });
              return;
            }
            const switching = session.switchVersion(slot, drain);
            const value = drain === "idle" ? await abortable(switching, signal) : await switching;
            results.push({ status: "fulfilled", value });
          } catch (error) {
            if (drain === "idle" && signal.aborted)
              results.push({ status: "fulfilled", value: "deferred" });
            else results.push({ status: "rejected", reason: error });
          }
        }),
    );
    return results;
  }

  private async started(
    driver: DriverId,
    slot: HarnessSlot,
    results: readonly SwitchOutcome[],
    drain: number | "idle",
  ): Promise<boolean> {
    if (!results.length) return false;
    const state = this.options.store.load(driver);
    if (state.current?.directory !== slot.directory) return false;
    let failures = state.failures ?? 0;
    for (const result of results) {
      if (result.status === "fulfilled") {
        if (switched(result)) failures = 0;
      } else if (++failures >= (this.options.failureThreshold ?? 2)) {
        await this.revert(driver, errorMessage(result.reason), drain);
        return true;
      }
    }
    this.options.store.save(driver, { ...state, failures });
    return false;
  }

  private async revert(driver: DriverId, reason: string, drain: number | "idle"): Promise<void> {
    const state = this.options.store.load(driver);
    const previous = state.previous;
    if (!state.current) return;
    const restored: SlotState = {
      current: previous,
      rejectedVersion: state.current.version,
      failures: 0,
    };
    this.options.store.save(driver, restored);
    this.releases.delete(driver);
    await this.swap(driver, previous, drain);
    this.setStatus(
      driver,
      { state: "rolled_back", targetVersion: undefined, error: reason },
      restored,
    );
    this.emit({ type: "rolled_back", driver, toVersion: previous?.version, reason });
    await this.retire(driver, state.current);
  }

  private retire(driver: DriverId, slot: HarnessSlot): Promise<void> {
    this.retired.set(slot, driver);
    return this.collectRetired(driver);
  }

  async collectRetired(driver: DriverId): Promise<void> {
    for (const [slot, owner] of this.retired) {
      if (owner !== driver) continue;
      if ([...this.sessions].some((s) => s.driver === driver && (s.usesSlot?.(slot) ?? true)))
        continue;
      this.retired.delete(slot);
      await this.removeSlot(driver, slot);
    }
  }

  private removeSlot(driver: DriverId, slot: HarnessSlot): Promise<void> {
    return rm(join(this.options.store.directory(driver), slot.directory), {
      recursive: true,
      force: true,
      maxRetries: 4,
    }).catch(() => {});
  }

  private fail(driver: DriverId, error: unknown): string {
    const reason = errorMessage(error);
    const current = this.statuses.get(driver);
    this.setStatus(
      driver,
      {
        state: "failed",
        error: reason,
        currentVersion: current?.currentVersion,
        previousVersion: current?.previousVersion,
      },
      {},
    );
    this.emit({ type: "failed", driver, reason });
    return reason;
  }
}

export function createHarnessUpdater(options: HarnessUpdaterOptions): BackgroundUpdater {
  return new BackgroundUpdater(options);
}
