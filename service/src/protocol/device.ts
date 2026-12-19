import type { CommandInfo } from "./session";
import type { Channel } from "./channel";
import { z } from "zod";
import type { HostSessionHandle } from "./host";
import type { PanelToolset } from "../project/tools";
import type { ProjectsConfig } from "../config/config";
export interface QuotaWindow {
  utilization: number;
  resetsAt: number;
}

export interface QuotaEntry {
  label: string;
  // Absent: a Claude login (entries from before it was added).
  source?: "claude" | "codex" | "agy" | "qoder";
  credits?: { remaining: number; total: number; resetsAt?: number };
  fiveHour: QuotaWindow | null;
  sevenDay: QuotaWindow | null;
  fetchedAt: number;
}

export function serializeTools({ instructions, workerReporting, tools }: PanelToolset) {
  return {
    instructions,
    workerReporting,
    tools: tools.map(({ name, description, shape, subagentRefusal }) => ({
      name,
      description,
      subagentRefusal,
      schema: z.toJSONSchema(z.object(shape)),
    })),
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
export type DeviceSettings = {
  taskChat?: true;
  pdfImages?: true;
  shares?: import("./shares").ShareInfo[];
  peerPool?: 1;
  metrics?: z.infer<typeof metrics>;
  accounts: string[];
  defaultAccount: string | null;
  projects: ProjectsConfig;
  quota: QuotaEntry[];
};

export interface RemoteDevice {
  readonly connected: boolean;
  readonly settings: DeviceSettings;
  readonly channel: Pick<Channel, "notify">;
  commands: CommandInfo[];
  request<T>(method: string, payload: unknown): Promise<T>;
}
