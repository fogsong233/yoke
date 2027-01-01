import type { CommandInfo } from "./session";
import type { Channel } from "./channel";
import { z } from "zod";
import type { HostSessionHandle } from "./host";
import type { PanelToolset } from "./panel-tools";
import type { ProjectsConfig } from "../config";
import type { ModelOption } from "../presets";
import { builtinHarnessIds, harnessId } from "./harness";
export interface QuotaWindow {
  utilization: number;
  resetsAt?: number;
}

export interface NamedQuotaWindow extends QuotaWindow {
  id?: string;
  name?: string;
  period?: string;
}

export interface QuotaEntry {
  label: string;
  // Absent: a Claude login (entries from before it was added).
  source?: "claude" | "codex" | "agy" | "qoder";
  id?: string;
  primary?: boolean;
  models?: string[];
  windows?: NamedQuotaWindow[];
  credits?: { remaining: number; total: number; resetsAt?: number };
  fiveHour: QuotaWindow | null;
  sevenDay: QuotaWindow | null;
  fetchedAt: number;
}

export function serializeTools({ instructions, workerReporting, tools }: PanelToolset) {
  return {
    instructions,
    workerReporting,
    tools: tools.map(
      ({ name, description, shape, subagentRefusal, transient, imageResult, grantId }) => ({
        ...(transient && { transient }),
        ...(grantId && { grantId }),
        ...(imageResult && { imageResult }),
        name,
        description,
        subagentRefusal,
        schema: z.toJSONSchema(z.object(shape)),
      }),
    ),
  };
}

export type RemoteToolset = ReturnType<typeof serializeTools>;

export const events = [
  "event",
  "commands",
  "rateLimit",
  "steered",
  "unread",
  "backgroundTasks",
  "wake",
  "wakeDue",
  "runState",
  "activity",
  "context",
  "unhandled",
] as const;
export function snapshot(s: HostSessionHandle) {
  const state = s.getState();
  return {
    state: { ...state, config: { ...state.config, providerEnv: undefined } },
    running: s.isRunning,
    runState: s.runState,
    nativeSteer: !!s.steer,
    canSteer: !!s.steer && s.canSteer !== false,
    background: s.backgroundTaskList,
    wake: s.wake,
    wakeDue: s.wakeDue,
    effort: s.effectiveEffort,
    next: s.nextTurnOptions,
    pending: s.optionsPending,
    interruptPending: s.interruptPending,
  };
}
export type Wake = ReturnType<NonNullable<HostSessionHandle["takeWake"]>>;
export const metrics = z
  .object({
    cpuUsage: z.number().min(0).max(100),
    memUsed: z.int().nonnegative(),
    memTotal: z.int().positive(),
  })
  .refine((m) => m.memUsed <= m.memTotal);
export const modelOption = z.object({
  id: z.string().min(1).max(200),
  label: z.string().min(1).max(200),
  backend: z.enum([...builtinHarnessIds, "acp"]),
  harness: harnessId.optional(),
  effort: z.string().min(1).max(64).optional(),
  effortLevels: z.array(z.string().min(1).max(64)).max(32).optional(),
  contextWindow: z.number().int().positive().optional(),
  fastTier: z.string().min(1).max(64).optional(),
  defaultEffort: z.string().min(1).max(64).optional(),
  cursorParams: z
    .object({ effort: z.string().min(1).max(64).optional(), fast: z.boolean().optional() })
    .optional(),
});
export type DeviceSettings = {
  plugins?: 1;
  taskChat?: true;
  codexOnly?: true;
  pdfImages?: true;
  shares?: import("./shares").ShareInfo[];
  peerPool?: 1;
  transferWindow?: typeof import("../kernel/bindings").maxWindow;
  peerMedia?: true;
  metrics?: z.infer<typeof metrics>;
  accounts: string[];
  defaultAccount: string | null;
  projects: ProjectsConfig;
  quota: QuotaEntry[];
  models?: ModelOption[];
};

export interface RemoteDevice {
  watchFingerprint?(
    runId: string,
    onProgress: import("./usage").FingerprintProgressListener,
  ): () => void;
  notify?(method: string, payload: unknown): void;
  readonly connected: boolean;
  readonly settings: DeviceSettings;
  readonly channel: Pick<Channel, "notify">;
  commands: CommandInfo[];
  request<T>(method: string, payload: unknown, timeoutMs?: number): Promise<T>;
}
