import { abortable } from "../lifetime";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { createAcpDriver } from "../acp/driver";
import type { ProxyOptions, ProxySetting } from "../proxy";
import { selectProxy } from "../proxy";
import type { Driver, DriverLaunchOptions } from "../session";
import type { BuiltinDriverId, DriverCapabilities, DriverId } from "../types";
import { SlotStore } from "../update/slot-store";
import type { HarnessSlot } from "../update/slot-store";
import { BackgroundUpdater, type ReleaseSource } from "../update/updater";
import {
  builtinHarnesses,
  type HarnessConfig,
  type HarnessConfigs,
  type HarnessStatus,
} from "./config";
import {
  environmentExecutable,
  executableFile,
  packagedExecutable,
  sdkEntry,
  sdkPackages,
  systemExecutable,
  systemExecutables,
} from "./executables";
import { managedReleases } from "./releases";

export const acpCapabilities: DriverCapabilities = {
  steer: "queue",
  effort: [],
  fastMode: false,
  attachments: ["image", "file"],
  mcp: ["stdio", "http"],
  backgroundTasks: false,
  scheduledWake: false,
  autoUpdate: false,
  approval: "prompt",
};

export function isBuiltinHarness(id: DriverId): id is BuiltinDriverId {
  return builtinHarnesses.some((builtin) => builtin === id);
}

export interface HarnessLease {
  readonly path: string;
  report(error?: Error): Promise<void>;
  release(): Promise<void>;
}

export class HarnessRuntime {
  private readonly updater?: BackgroundUpdater;
  private readonly store?: SlotStore;
  private readonly installs = new Map<DriverId, Promise<void>>();
  private readonly failed = new Set<DriverId>();
  private readonly sources: Readonly<Partial<Record<DriverId, ReleaseSource>>>;

  constructor(
    private readonly options: {
      readonly config?: () => HarnessConfigs | undefined;
      readonly proxies?: () => ProxyOptions | undefined;
      readonly directory?: string;
      readonly releases?: Readonly<Partial<Record<DriverId, ReleaseSource>>>;
      readonly onChange?: () => void;
    } = {},
  ) {
    this.sources = options.releases ?? managedReleases;
    if (options.directory) {
      this.store = new SlotStore(resolve(options.directory));
      this.updater = new BackgroundUpdater({
        store: this.store,
        harnesses: this.sources,
        stageTimeoutMs: 10 * 60_000,
        // The first SDK import can load multiple native and JavaScript modules on a cold disk.
        smokeTimeoutMs: 120_000,
        policy: { enabled: true, background: "idle" },
        backgroundCheck: (id) => {
          const cfg = this.config(id);
          return cfg?.enabled !== false && cfg?.mode === "managed" && cfg.auto_update === true;
        },
      });
      this.updater.on((event) => {
        if (
          (event.type === "swapped" || event.type === "rolled_back") &&
          !this.installs.has(event.driver)
        )
          options.onChange?.();
      });
    }
  }

  private config(id: DriverId): HarnessConfig | undefined {
    const config = this.options.config?.();
    return config && Object.hasOwn(config, id) ? config[id] : undefined;
  }

  private proxy(id: DriverId): ProxySetting | undefined {
    const cfg = this.config(id);
    const proxies = this.options.proxies?.() ?? {};
    return cfg?.proxy === false
      ? false
      : cfg?.proxy
        ? { url: cfg.proxy }
        : selectProxy(proxies, id);
  }

  ids(): DriverId[] {
    return [...new Set([...builtinHarnesses, ...Object.keys(this.options.config?.() ?? {})])];
  }

  enabled(id: DriverId): boolean {
    return this.config(id)?.enabled !== false;
  }

  configuredEnvironment(id: DriverId): Readonly<Record<string, string>> | undefined {
    return this.config(id)?.env;
  }

  status(id: DriverId, cfg = this.config(id)): HarnessStatus {
    return this.resolveStatus(id, cfg, systemExecutable);
  }

  private resolveStatus(
    id: DriverId,
    cfg: HarnessConfig | undefined,
    resolveSystem: (id: BuiltinDriverId) => string | undefined,
  ): HarnessStatus {
    const mode = cfg?.mode ?? (cfg?.driver === "acp" ? "custom" : "auto");
    const installing = this.installs.has(id);
    const version = this.updater?.status()[id]?.currentVersion;
    const status: HarnessStatus = {
      id,
      mode,
      label: cfg?.label,
      available: false,
      canInstall: Boolean(
        this.updater &&
        Object.hasOwn(this.sources, id) &&
        this.sources[id] &&
        cfg?.driver !== "acp" &&
        cfg?.enabled !== false &&
        !cfg?.executable &&
        (mode === "auto" || mode === "managed"),
      ),
      installState: installing ? "installing" : this.failed.has(id) ? "failed" : "idle",
    };
    if (cfg?.enabled === false) return { ...status, code: "disabled" };
    if (cfg?.driver === "acp")
      return {
        ...status,
        source: "configured",
        executable: cfg.executable,
        ...(executableFile(cfg.executable) ? { available: true } : { code: "missing_executable" }),
      };
    if (!isBuiltinHarness(id)) return { ...status, code: "invalid_installation" };

    let system: string | undefined;
    let stored: string | undefined;
    let storedVersion: string | undefined;
    let broken = false;
    if (mode === "auto" || mode === "managed") {
      try {
        const slot = this.store?.load(id).current;
        if (slot && this.store) {
          const candidate = this.store.executable(id, slot);
          if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) {
            stored = candidate;
            storedVersion = slot.version;
          } else broken = true;
        }
      } catch {
        broken = true;
      }
    }

    if (id === "cursor") {
      if (stored) return { ...status, source: "managed", available: true, version: storedVersion };
      if (
        mode !== "managed" &&
        (mode === "auto" || mode === "system") &&
        sdkEntry(sdkPackages.cursor)
      )
        return { ...status, source: "package", available: true };
      return {
        ...status,
        source: mode === "managed" ? "managed" : undefined,
        code: broken ? "invalid_installation" : "missing_sdk",
      };
    }

    if (mode === "auto" || mode === "system") {
      system = !cfg?.executable ? resolveSystem(id) : undefined;
    }
    const environment =
      mode === "auto" || mode === "system" ? environmentExecutable(id) : undefined;
    const executable =
      cfg?.executable ??
      system ??
      (executableFile(environment) ? environment : undefined) ??
      stored ??
      (mode === "auto" ? packagedExecutable(id) : undefined);
    const source = cfg?.executable
      ? "configured"
      : system
        ? "system"
        : executable && executable === environment
          ? "environment"
          : executable && executable === stored
            ? "managed"
            : executable
              ? "package"
              : mode === "managed"
                ? "managed"
                : undefined;
    if (!executableFile(executable))
      return {
        ...status,
        source,
        executable,
        version,
        code: broken
          ? "invalid_installation"
          : mode !== "managed"
            ? "missing_executable"
            : status.canInstall
              ? "missing_managed"
              : "unsupported_managed",
      };
    if ((id === "claude" || id === "qoder") && !sdkEntry(sdkPackages[id]))
      return { ...status, source, executable, code: "missing_sdk" };
    return {
      ...status,
      source,
      executable,
      version: source === "managed" ? storedVersion : undefined,
      available: true,
    };
  }

  async statuses(config = this.options.config?.()): Promise<HarnessStatus[]> {
    const system = await systemExecutables(
      builtinHarnesses.filter((id) => {
        const cfg = config?.[id];
        return (
          id !== "cursor" &&
          cfg?.driver !== "acp" &&
          cfg?.enabled !== false &&
          !cfg?.executable &&
          (cfg?.mode === undefined || cfg.mode === "auto" || cfg.mode === "system")
        );
      }),
    );
    return [...new Set([...builtinHarnesses, ...Object.keys(config ?? {})])].map((id) =>
      this.resolveStatus(id, config?.[id], (builtin) => system.get(builtin)),
    );
  }

  install(id: DriverId): boolean {
    const current = this.status(id);
    if (!current.canInstall || !this.updater) return false;
    if (this.installs.has(id)) return true;
    if (current.available && current.source === "managed") return true;
    this.failed.delete(id);
    const updater = this.updater;
    const installing = (async () => {
      try {
        await updater.apply(id);
        if (updater.status()[id]?.state === "failed" || !updater.current(id)) this.failed.add(id);
      } catch {
        this.failed.add(id);
      } finally {
        this.installs.delete(id);
        this.options.onChange?.();
      }
    })();
    this.installs.set(id, installing);
    return true;
  }

  prepareManaged(): void {
    for (const id of this.ids())
      if (this.config(id)?.mode === "managed") {
        const state = this.status(id);
        if (!state.available && state.installState === "idle") this.install(id);
      }
  }

  private configuredLaunch(id: DriverId): DriverLaunchOptions {
    const cfg = this.config(id);
    return {
      executable: cfg?.executable,
      args: cfg?.args,
      runtimeEnv: cfg?.env,
      proxy: this.proxy(id),
    };
  }

  launch(id: DriverId): DriverLaunchOptions | undefined {
    const status = this.status(id);
    if (!status.available) return;
    const slot =
      id === "cursor" && status.source === "managed" ? this.store?.load(id).current : undefined;
    return {
      ...this.configuredLaunch(id),
      executable: status.executable,
      ...(slot && this.store && { sdkEntrypoint: this.store.executable(id, slot) }),
    };
  }

  async launchForTurn(
    id: DriverId,
    { injected = false, signal }: { injected?: boolean; signal?: AbortSignal } = {},
  ): Promise<DriverLaunchOptions> {
    signal?.throwIfAborted();
    if (injected && this.config(id)?.enabled !== false) return this.configuredLaunch(id);
    const current = this.status(id);
    if (current.mode === "managed" && !current.available) this.install(id);
    const pending = this.installs.get(id);
    if (pending && !current.available) await (signal ? abortable(pending, signal) : pending);
    const launch = this.launch(id);
    if (!launch) throw new Error(`Harness ${id} unavailable (${this.status(id).code})`);
    return launch;
  }

  retain(id: DriverId, launch: DriverLaunchOptions, idle: () => boolean): HarnessLease | undefined {
    const updater = this.updater;
    const path = launch.sdkEntrypoint ?? launch.executable;
    let slot: HarnessSlot | undefined;
    try {
      slot = updater?.current(id);
    } catch {
      return;
    }
    if (!updater || !slot || !path || updater.executable(id, slot) !== path) return;
    return {
      path,
      report: (error) => updater.launchResult(id, slot, error),
      release: updater.track({
        driver: id,
        canSwitch: idle,
        usesSlot: (candidate: HarnessSlot) => candidate.directory === slot?.directory,
        // Native hosts own their turn lifecycle and pick up the current slot before the next turn.
        switchVersion: () => Promise.resolve("deferred"),
      }),
    };
  }

  customModels() {
    return this.ids().flatMap((id) => {
      const cfg = this.config(id);
      if (cfg?.driver !== "acp" || cfg.enabled === false) return [];
      const models = cfg.models?.length
        ? cfg.models
        : [{ id: "default", label: cfg.label, default: true }];
      return models.map((model) => ({
        id: `${id}/${model.id}`,
        label: model.label ?? model.id,
        driver: id,
        model: "default" in model ? undefined : model.id,
      }));
    });
  }

  acp(id: DriverId): Driver | undefined {
    const cfg = this.config(id);
    if (cfg?.driver !== "acp" || !cfg.executable) return;
    const driver = createAcpDriver({
      id,
      command: cfg.executable,
      args: cfg.args,
      env: cfg.env,
      proxy: this.proxy(id),
      capabilities: acpCapabilities,
      models: this.customModels().filter((model) => model.driver === id),
    });
    return {
      ...driver,
      probe: async () => {
        const status = this.status(id);
        return status.available
          ? { ...status, ...(await driver.probe()) }
          : { ...status, capabilities: driver.capabilities };
      },
    };
  }

  close(): Promise<void> {
    return this.updater?.stop() ?? Promise.resolve();
  }
}
