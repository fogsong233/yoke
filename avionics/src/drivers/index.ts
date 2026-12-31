import type { Driver, DriverLaunchOptions } from "../session";
import type {
  BuiltinDriverId,
  CommandDescriptor,
  DriverCapabilities,
  QuotaSnapshot,
  SessionSpec,
} from "../types";
import { HarnessRuntime } from "../harness/runtime";
import { readCodexRateLimits } from "./codex/session";
import { readQoderUsage } from "./qoder/session";
import { MODEL_OPTIONS } from "../models";
import { NativeSession } from "./shared/session";
import { restoreNativeSession } from "./host";
import type { RateLimitWindow, SessionState } from "./shared/session-state";

export { createNativeHost, type NativeHostOptions, type NativeHostSession } from "./host";

const defaults = {
  steer: "queue",
  effort: [],
  fastMode: false,
  attachments: [],
  mcp: ["http", "stdio"],
  backgroundTasks: false,
  scheduledWake: false,
  autoUpdate: true,
} as const satisfies DriverCapabilities;

export const BUILTIN_CAPABILITIES = {
  claude: {
    ...defaults,
    effort: ["low", "medium", "high", "xhigh", "max"],
    fastMode: true,
    backgroundTasks: true,
    scheduledWake: true,
  },
  codex: {
    ...defaults,
    steer: "native",
    effort: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
    fastMode: true,
    mcp: ["stdio"],
  },
  cursor: {
    ...defaults,
    effort: ["low", "medium", "high", "xhigh", "max"],
    fastMode: true,
    autoUpdate: false,
  },
  agy: {
    ...defaults,
    approval: "prompt",
    effort: ["low", "medium", "high"],
    mcp: ["stdio"],
    backgroundTasks: true,
    scheduledWake: true,
  },
  qoder: defaults,
} as const satisfies Record<BuiltinDriverId, DriverCapabilities>;

function driver(
  id: BuiltinDriverId,
  runtime?: HarnessRuntime,
  quota: (launch: DriverLaunchOptions) => Promise<readonly QuotaSnapshot[]> = () =>
    Promise.resolve([]),
): Driver {
  const harnesses = runtime ?? new HarnessRuntime();
  const capabilities = BUILTIN_CAPABILITIES[id];
  const commandLists = new Map<string, readonly CommandDescriptor[]>();
  const definition = {
    capabilities,
    restore: (state: SessionState) => restoreNativeSession(id, state),
    commands: (cwd: string, list: readonly CommandDescriptor[]) => {
      commandLists.set(cwd, list);
    },
    async launch(overrides: DriverLaunchOptions) {
      if (overrides.executable || overrides.sdkEntrypoint) return overrides;
      const resolved = runtime ? await runtime.launchForTurn(id) : harnesses.launch(id);
      return {
        ...resolved,
        ...overrides,
        proxy: overrides.proxy ?? resolved?.proxy,
        runtimeEnv: { ...resolved?.runtimeEnv, ...overrides.runtimeEnv },
      };
    },
  };
  const open = (spec: SessionSpec, launch: DriverLaunchOptions = {}) => {
    if (spec.driver !== id) throw new Error("Harness driver mismatch");
    return new NativeSession(definition, spec, launch);
  };
  return {
    id,
    capabilities,
    probe: () => Promise.resolve({ ...harnesses.status(id), capabilities }),
    models: () =>
      Promise.resolve(
        MODEL_OPTIONS.filter((model) => model.backend === id).map((model) => ({
          id: model.id,
          label: model.label,
          driver: id,
          effortLevels: model.effortLevels,
          defaultEffort: model.defaultEffort,
          fastMode: model.cursorParams?.fast ?? Boolean(model.fastTier || id === "claude"),
          contextWindow: model.contextWindow,
        })),
      ),
    quota: async () => {
      const launch = harnesses.launch(id);
      return launch ? quota(launch) : [];
    },
    commands: (cwd) => Promise.resolve(commandLists.get(cwd) ?? []),
    open,
    resume(snapshot, launch = {}) {
      if (snapshot.driver !== id || snapshot.spec.driver !== id)
        throw new Error("Harness driver mismatch");
      return new NativeSession(definition, snapshot.spec, launch, snapshot);
    },
  };
}

export function createClaudeDriver(runtime?: HarnessRuntime): Driver {
  return driver("claude", runtime);
}

function quotaWindow(window: RateLimitWindow | null) {
  return window && { usedPercent: window.usedPercent, resetsAt: window.resetsAt ?? undefined };
}

export function createCodexDriver(runtime?: HarnessRuntime): Driver {
  return driver("codex", runtime, async (launch) => {
    const limits = await readCodexRateLimits(process.env, launch);
    if (!limits) return [];
    const windows = [limits.primary, limits.secondary].filter((window) => Boolean(window));
    return [
      {
        driver: "codex",
        label: limits.planType ?? "Codex",
        fiveHour:
          quotaWindow(
            windows.find((window) => (window?.windowDurationMins ?? 0) <= 24 * 60) ?? null,
          ) ?? undefined,
        sevenDay:
          quotaWindow(
            windows.find((window) => (window?.windowDurationMins ?? 0) > 24 * 60) ?? null,
          ) ?? undefined,
      },
    ];
  });
}

export function createCursorDriver(runtime?: HarnessRuntime): Driver {
  return driver("cursor", runtime);
}

export function createAgyDriver(runtime?: HarnessRuntime): Driver {
  return driver("agy", runtime);
}

export function createQoderDriver(runtime?: HarnessRuntime): Driver {
  return driver("qoder", runtime, async (launch) => {
    const info = await readQoderUsage(launch);
    const credits = info?.userQuota;
    return credits?.remaining !== undefined && credits.total !== undefined
      ? [
          {
            driver: "qoder",
            label: "Qoder CN",
            credits: { remaining: credits.remaining, total: credits.total },
          },
        ]
      : [];
  });
}

export function createBuiltinDrivers(runtime?: HarnessRuntime): readonly Driver[] {
  return [
    createClaudeDriver(runtime),
    createCodexDriver(runtime),
    createCursorDriver(runtime),
    createAgyDriver(runtime),
    createQoderDriver(runtime),
  ];
}
