import type { Driver, DriverLaunchOptions, Session, TurnHandle } from "./session";
import { TurnScheduler, type DispatchOptions, type SchedulingOptions } from "./scheduler";
import { BackgroundUpdater, NoopUpdater, type HarnessUpdater } from "./update/updater";
import type {
  DriverId,
  DriverProbe,
  SessionRuntimeState,
  SessionSnapshot,
  SessionSpec,
  TurnInput,
} from "./types";
import { ManagedSession } from "./update/managed-session";
import { selectProxy, type ProxyOptions } from "./proxy";
import { createBuiltinDrivers } from "./drivers";
import { MODEL_OPTIONS } from "./models";
import type { ApprovalHandler, ApprovalRequest } from "./acp/permissions";
import type { TurnState } from "./turn-state";
import { HarnessRuntime } from "./harness/runtime";
import type { HarnessConfigs } from "./harness/config";
import {
  DubiasDetectorStore,
  defaultDubiasCachePath,
  type DubiasSyncResult,
} from "./fingerprint/dubias";
import {
  probeHarnessModel,
  type FingerprintProbeOutcome,
  type HarnessProbeOptions,
} from "./fingerprint/harness-probe";

export type { DispatchOptions, SchedulingOptions } from "./scheduler";

export interface ModelRoute {
  readonly driver: DriverId;
  readonly model?: string;
}

export type OpenSpec =
  | SessionSpec
  | (Omit<SessionSpec, "driver" | "model"> & { readonly driver?: never; readonly model: string });

export interface AvionicsSessionState extends SessionRuntimeState {
  readonly closed: boolean;
  readonly queued: number;
  readonly turns: readonly TurnState[];
  readonly pendingApprovals: readonly ApprovalRequest[];
}

export interface AvionicsSession extends Session {
  state(): AvionicsSessionState;
  dispatch(input: TurnInput, options?: DispatchOptions): Promise<TurnHandle>;
}

export interface Avionics {
  drivers(): readonly DriverId[];
  driver(id: DriverId): Driver;
  probe(id?: DriverId): Promise<readonly DriverProbe[]>;
  open(spec: OpenSpec, launch?: DriverLaunchOptions): AvionicsSession;
  resume(snapshot: SessionSnapshot, launch?: DriverLaunchOptions): AvionicsSession;
  dispatch(session: Session, input: TurnInput, options?: DispatchOptions): Promise<TurnHandle>;
  probeModel(
    target: {
      readonly driver?: DriverId;
      readonly model: string;
      readonly effort?: string;
      readonly fast?: boolean;
      readonly env?: Readonly<Record<string, string>>;
      readonly proxy?: ProxyOptions["proxy"];
    },
    options: Omit<
      HarnessProbeOptions,
      "driver" | "driverId" | "model" | "effort" | "fast" | "env" | "proxy" | "launch"
    >,
  ): Promise<FingerprintProbeOutcome>;
  syncFingerprintData(options?: {
    readonly force?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<DubiasSyncResult>;
  readonly updater: HarnessUpdater;
  dispose(): Promise<void>;
}

export interface AvionicsOptions extends ProxyOptions {
  readonly approve?: ApprovalHandler;
  readonly drivers?: readonly Driver[];
  /** Exact model names for open(). Explicit driver requests and snapshots are already resolved. */
  readonly routes?: Readonly<Record<string, ModelRoute>>;
  readonly updater?: HarnessUpdater;
  readonly scheduling?: SchedulingOptions;
  readonly harnesses?: HarnessConfigs;
  readonly harnessDirectory?: string;
  /** Default idle watchdog for every session; see DriverLaunchOptions.turnIdleTimeoutMs. */
  readonly turnIdleTimeoutMs?: number;
  /** Cache file path for the upstream Dubias (`lmfpd-data`) reference detector. */
  readonly fingerprintCachePath?: string;
  /** Upstream Dubias data URLs (or a single local directory holding unified_bank.json and shared_detector.bin). */
  readonly fingerprintDataUrls?: string | readonly string[];
  /** Refresh interval in seconds for cached Dubias reference data (default 86400). */
  readonly fingerprintTtlSeconds?: number;
}

export function createAvionics(options: AvionicsOptions = {}): Avionics {
  const registry = new Map<DriverId, Driver>();
  const runtime =
    options.harnesses || options.harnessDirectory
      ? new HarnessRuntime({
          config: () => options.harnesses,
          directory: options.harnessDirectory,
          proxies: () => options,
        })
      : undefined;
  const custom =
    runtime
      ?.ids()
      .map((id) => runtime.acp(id))
      .filter((driver) => driver !== undefined) ?? [];
  for (const drv of [...(options.drivers ?? createBuiltinDrivers(runtime)), ...custom]) {
    if (registry.has(drv.id)) {
      throw new Error(`Duplicate avionics driver: ${drv.id}`);
    }
    registry.set(drv.id, drv);
  }

  const scheduler = new TurnScheduler(options.scheduling);
  const active = new Map<Session, ReturnType<TurnScheduler["attach"]>>();
  const activeProbes = new Set<Promise<unknown>>();
  const disposeController = new AbortController();
  const updater = options.updater ?? new NoopUpdater([...registry.keys()]);
  const dubiasStore = new DubiasDetectorStore({
    cachePath: options.fingerprintCachePath ?? defaultDubiasCachePath(),
    sources: options.fingerprintDataUrls,
    ttlSeconds: options.fingerprintTtlSeconds,
  });

  const getDriver = (id: DriverId): Driver => {
    const drv = registry.get(id);
    if (!drv) {
      throw new Error(`Unknown avionics driver: ${id}`);
    }
    return drv;
  };

  const routes = new Map<string, ModelRoute>();
  for (const { id, backend } of MODEL_OPTIONS) {
    if (registry.has(backend)) routes.set(id, { driver: backend, model: id });
  }
  for (const model of runtime?.customModels() ?? [])
    routes.set(model.id, { driver: model.driver, model: model.model });
  for (const [name, { driver, model }] of Object.entries(options.routes ?? {})) {
    getDriver(driver);
    if (!name.trim() || (model !== undefined && !model.trim()))
      throw new Error("Model routes require a name and model");
    routes.set(name, { driver, model });
  }

  const resolve = (spec: OpenSpec): SessionSpec => {
    if (spec.driver !== undefined) return spec;
    const route = routes.get(spec.model);
    if (!route)
      throw new Error(`Unknown model: ${spec.model}. Specify a driver or configure a route.`);
    return { ...spec, ...route };
  };

  const track = (session: Session): AvionicsSession => {
    const turns = scheduler.attach(session);
    const wrapped: AvionicsSession = {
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
      get hasPendingWork() {
        return session.hasPendingWork;
      },
      send: turns.send,
      dispatch: turns.dispatch,
      steer: (input) => session.steer(input),
      interrupt: () => session.interrupt(),
      abort: turns.abort,
      close: async () => {
        active.delete(wrapped);
        await turns.close();
      },
      configure: (patch) => session.configure(patch),
      setMcpServers: (servers) => session.setMcpServers(servers),
      stopTask: (taskId) => session.stopTask(taskId),
      cancelWake: () => session.cancelWake(),
      state: () => {
        const state = session.state();
        return { ...state, ...turns.state(), pendingApprovals: state.pendingApprovals ?? [] };
      },
      snapshot: () => session.snapshot(),
      on: (listener) => session.on(listener),
      ...(session.ready && { ready: () => session.ready!() }),
    };
    active.set(wrapped, turns);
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
      approve: optionsForLaunch?.approve ?? options.approve,
      proxy: optionsForLaunch?.proxy ?? selectProxy(options, spec.driver),
      turnIdleTimeoutMs: optionsForLaunch?.turnIdleTimeoutMs ?? options.turnIdleTimeoutMs,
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
    open: (spec, launch) => create(resolve(spec), launch),
    resume: (snapshot, launch) => create(snapshot.spec, launch, snapshot),
    dispatch: (session, input, options) =>
      active.get(session)?.dispatch(input, options) ??
      Promise.reject(new Error("Session is closed or belongs to another Avionics instance")),
    probeModel: (target, probeOptions) => {
      const resolved = resolve({
        cwd: process.cwd(),
        ...(target.driver !== undefined
          ? { driver: target.driver, model: target.model }
          : { model: target.model }),
      });
      const drv = getDriver(resolved.driver);
      const signal = AbortSignal.any([probeOptions.signal, disposeController.signal]);
      const proxy = target.proxy ?? selectProxy(options, resolved.driver);
      const run = probeHarnessModel({
        ...probeOptions,
        signal,
        driver: drv,
        driverId: resolved.driver,
        model: target.driver === undefined ? target.model : (resolved.model ?? target.model),
        ...(target.driver === undefined && { sessionModel: resolved.model ?? null }),
        effort: target.effort,
        fast: target.fast,
        env: target.env,
        proxy,
        store: probeOptions.store ?? dubiasStore,
        launch: {
          proxy,
          turnIdleTimeoutMs: options.turnIdleTimeoutMs,
        },
      });
      activeProbes.add(run);
      void run.finally(() => activeProbes.delete(run));
      return run;
    },
    syncFingerprintData: (syncOptions) => {
      const signal = syncOptions?.signal
        ? AbortSignal.any([syncOptions.signal, disposeController.signal])
        : disposeController.signal;
      const run = dubiasStore.sync({ force: syncOptions?.force, signal });
      activeProbes.add(run);
      void run.finally(() => activeProbes.delete(run)).catch(() => {});
      return run;
    },
    updater,
    dispose: async () => {
      disposeController.abort(new Error("Avionics disposed"));
      const sessions = [...active.keys()];
      active.clear();
      await Promise.allSettled([...sessions.map((s) => s.close()), ...activeProbes]);
      await runtime?.close();
    },
  };
}
