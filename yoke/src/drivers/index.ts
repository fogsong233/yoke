import { accessSync } from "node:fs";
import type { Driver, DriverLaunchOptions } from "../session";
import type {
  BuiltinDriverId,
  CommandDescriptor,
  DriverCapabilities,
  QuotaSnapshot,
  SessionSpec,
} from "../types";
import { errorMessage } from "../transport/json-rpc";
import { agyBinary } from "./agy/executable";
import { codexBinary } from "./codex/executable";
import { AgySession } from "./agy/session";
import { ClaudeSession } from "./claude/session";
import { CodexSession, readCodexRateLimits } from "./codex/session";
import { CursorSession } from "./cursor/session";
import { QoderSession, readQoderUsage } from "./qoder/session";
import { MODEL_OPTIONS } from "../models";
import { NativeSession, type NativeBackend } from "./shared/session";
import type { RateLimitWindow, SessionState } from "./shared/session-state";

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
    effort: ["low", "medium", "high"],
    mcp: ["stdio"],
    backgroundTasks: true,
    scheduledWake: true,
  },
  qoder: defaults,
} as const satisfies Record<BuiltinDriverId, DriverCapabilities>;

function driver(
  id: BuiltinDriverId,
  restore: (snapshot: SessionState) => NativeBackend,
  probe: () => unknown,
  quota: () => Promise<readonly QuotaSnapshot[]> = () => Promise.resolve([]),
): Driver {
  const capabilities = BUILTIN_CAPABILITIES[id];
  const commandLists = new Map<string, readonly CommandDescriptor[]>();
  const definition = {
    capabilities,
    restore,
    commands: (cwd: string, list: readonly CommandDescriptor[]) => {
      commandLists.set(cwd, list);
    },
  };
  const open = (spec: SessionSpec, launch: DriverLaunchOptions = {}) => {
    if (spec.driver !== id) throw new Error("Harness driver mismatch");
    return new NativeSession(definition, spec, launch);
  };
  return {
    id,
    capabilities,
    probe() {
      try {
        probe();
        return Promise.resolve({ id, capabilities, available: true });
      } catch (error) {
        return Promise.resolve({ id, capabilities, available: false, reason: errorMessage(error) });
      }
    },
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
    quota,
    commands: (cwd) => Promise.resolve(commandLists.get(cwd) ?? []),
    open,
    resume(snapshot, launch = {}) {
      if (snapshot.driver !== id || snapshot.spec.driver !== id)
        throw new Error("Harness driver mismatch");
      return new NativeSession(definition, snapshot.spec, launch, snapshot);
    },
  };
}

export function createClaudeDriver(): Driver {
  return driver(
    "claude",
    (state) => ClaudeSession.fromState(state),
    () => {
      const executable = process.env.AGENT_TEAM_CLAUDE_EXECUTABLE?.trim();
      return executable
        ? accessSync(executable)
        : require.resolve("@anthropic-ai/claude-agent-sdk");
    },
  );
}

function quotaWindow(window: RateLimitWindow | null) {
  return window && { usedPercent: window.usedPercent, resetsAt: window.resetsAt ?? undefined };
}

export function createCodexDriver(): Driver {
  return driver(
    "codex",
    (state) => CodexSession.fromState(state),
    codexBinary,
    async () => {
      const limits = await readCodexRateLimits();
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
    },
  );
}

export function createCursorDriver(): Driver {
  return driver(
    "cursor",
    (state) => CursorSession.fromState(state),
    () => require.resolve("@cursor/sdk"),
  );
}

export function createAgyDriver(): Driver {
  return driver("agy", (state) => AgySession.fromState(state, undefined, false), agyBinary);
}

export function createQoderDriver(): Driver {
  return driver(
    "qoder",
    (state) => QoderSession.fromState(state),
    () => require.resolve("@qodercn-ai/qodercn-agent-sdk"),
    async () => {
      const info = await readQoderUsage();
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
    },
  );
}

export function createBuiltinDrivers(): readonly Driver[] {
  return [
    createClaudeDriver(),
    createCodexDriver(),
    createCursorDriver(),
    createAgyDriver(),
    createQoderDriver(),
  ];
}
