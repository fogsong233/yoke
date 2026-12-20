import type { Driver, Session } from "./session";
import { NoopUpdater, type HarnessUpdater } from "./updater";
import type { DriverId, DriverProbe, SessionSnapshot, SessionSpec } from "./types";

export interface Yoke {
  drivers(): readonly DriverId[];
  driver(id: DriverId): Driver;
  probe(id?: DriverId): Promise<readonly DriverProbe[]>;
  open(spec: SessionSpec): Session;
  resume(snapshot: SessionSnapshot): Session;
  readonly updater: HarnessUpdater;
  dispose(): Promise<void>;
}

export interface YokeOptions {
  readonly drivers: readonly Driver[];
  readonly updater?: HarnessUpdater;
}

export function createYoke(options: YokeOptions): Yoke {
  const registry = new Map<DriverId, Driver>();
  for (const drv of options.drivers) {
    if (registry.has(drv.id)) {
      throw new Error(`Duplicate yoke driver: ${drv.id}`);
    }
    registry.set(drv.id, drv);
  }

  const active = new Set<Session>();
  const updater = options.updater ?? new NoopUpdater([...registry.keys()]);

  const getDriver = (id: DriverId): Driver => {
    const drv = registry.get(id);
    if (!drv) {
      throw new Error(`Unknown yoke driver: ${id}`);
    }
    return drv;
  };

  const track = (session: Session): Session => {
    active.add(session);
    const originalClose = session.close.bind(session);
    const wrapped: Session = {
      get id() {
        return session.id;
      },
      get driver() {
        return session.driver;
      },
      get capabilities() {
        return session.capabilities;
      },
      send: (input) => session.send(input),
      steer: (input) => session.steer(input),
      interrupt: () => session.interrupt(),
      abort: (reason) => session.abort(reason),
      close: async () => {
        active.delete(session);
        await originalClose();
      },
      configure: (patch) => session.configure(patch),
      setMcpServers: (servers) => session.setMcpServers(servers),
      stopTask: (taskId) => session.stopTask(taskId),
      cancelWake: () => session.cancelWake(),
      state: () => session.state(),
      snapshot: () => session.snapshot(),
      on: (listener) => session.on(listener),
    };
    return wrapped;
  };

  return {
    drivers: () => [...registry.keys()],
    driver: getDriver,
    probe: async (id?: DriverId) => {
      const targets = id ? [getDriver(id)] : [...registry.values()];
      return Promise.all(targets.map((drv) => drv.probe()));
    },
    open: (spec: SessionSpec) => track(getDriver(spec.driver).open(spec)),
    resume: (snapshot: SessionSnapshot) => track(getDriver(snapshot.driver).resume(snapshot)),
    updater,
    dispose: async () => {
      const sessions = [...active];
      active.clear();
      await Promise.allSettled(sessions.map((s) => s.close()));
    },
  };
}
