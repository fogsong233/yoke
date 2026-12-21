import type { Driver, DriverLaunchOptions, Session } from "./session";
import { BackgroundUpdater, NoopUpdater, type HarnessUpdater } from "./update/updater";
import type { DriverId, DriverProbe, SessionSnapshot, SessionSpec } from "./types";
import { ManagedSession } from "./update/managed-session";
import { selectProxy, type ProxyOptions } from "./proxy";

export interface Avionics {
  drivers(): readonly DriverId[];
  driver(id: DriverId): Driver;
  probe(id?: DriverId): Promise<readonly DriverProbe[]>;
  open(spec: SessionSpec, launch?: DriverLaunchOptions): Session;
  resume(snapshot: SessionSnapshot, launch?: DriverLaunchOptions): Session;
  readonly updater: HarnessUpdater;
  dispose(): Promise<void>;
}

export interface AvionicsOptions extends ProxyOptions {
  readonly drivers: readonly Driver[];
  readonly updater?: HarnessUpdater;
}

export function createAvionics(options: AvionicsOptions): Avionics {
  const registry = new Map<DriverId, Driver>();
  for (const drv of options.drivers) {
    if (registry.has(drv.id)) {
      throw new Error(`Duplicate avionics driver: ${drv.id}`);
    }
    registry.set(drv.id, drv);
  }

  const active = new Set<Session>();
  const updater = options.updater ?? new NoopUpdater([...registry.keys()]);

  const getDriver = (id: DriverId): Driver => {
    const drv = registry.get(id);
    if (!drv) {
      throw new Error(`Unknown avionics driver: ${id}`);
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
      get startupEpoch() {
        return session.startupEpoch;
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
      ...(session.ready && { ready: () => session.ready!() }),
    };
    return wrapped;
  };

  const create = (
    spec: SessionSpec,
    optionsForLaunch?: DriverLaunchOptions,
    snapshot?: SessionSnapshot,
  ) => {
    const driver = getDriver(spec.driver);
    const launch = {
      ...optionsForLaunch,
      proxy: optionsForLaunch?.proxy ?? selectProxy(options, spec.driver),
    };
    const inner =
      updater instanceof BackgroundUpdater &&
      updater.manages(spec.driver) &&
      driver.capabilities.autoUpdate
        ? new ManagedSession(driver, updater, spec, launch, snapshot)
        : snapshot
          ? driver.resume(snapshot, launch)
          : driver.open(spec, launch);
    return track(inner);
  };

  return {
    drivers: () => [...registry.keys()],
    driver: getDriver,
    probe: async (id?: DriverId) => {
      const targets = id ? [getDriver(id)] : [...registry.values()];
      return Promise.all(targets.map((drv) => drv.probe()));
    },
    open: (spec, launch) => create(spec, launch),
    resume: (snapshot, launch) => create(snapshot.spec, launch, snapshot),
    updater,
    dispose: async () => {
      const sessions = [...active];
      active.clear();
      await Promise.allSettled(sessions.map((s) => s.close()));
    },
  };
}
