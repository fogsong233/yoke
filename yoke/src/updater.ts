import type { DriverId, UpdatePlan, UpdateResult, UpdaterEvent, UpdateStatus } from "./types";

export interface UpdatePolicy {
  readonly enabled: boolean;
  readonly intervalMs?: number;
  readonly channel?: string;
  readonly maxDrainMs?: number;
}

export interface HarnessUpdater {
  status(): Readonly<Partial<Record<DriverId, UpdateStatus>>>;
  check(driver?: DriverId): Promise<readonly UpdatePlan[]>;
  apply(driver: DriverId, opts?: { readonly drainTimeoutMs?: number }): Promise<UpdateResult>;
  rollback(driver: DriverId): Promise<void>;
  on(listener: (event: UpdaterEvent) => void): () => void;
}

export class NoopUpdater implements HarnessUpdater {
  private readonly statuses: Partial<Record<DriverId, UpdateStatus>> = {};

  constructor(drivers: readonly DriverId[] = []) {
    for (const id of drivers) {
      this.statuses[id] = { driver: id, state: "idle" };
    }
  }

  status(): Readonly<Partial<Record<DriverId, UpdateStatus>>> {
    return { ...this.statuses };
  }

  check(driver?: DriverId): Promise<readonly UpdatePlan[]> {
    const ids = driver ? [driver] : Object.keys(this.statuses);
    const now = Date.now();
    for (const id of ids) {
      this.statuses[id] = { driver: id, state: "idle", lastCheckedAt: now };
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
