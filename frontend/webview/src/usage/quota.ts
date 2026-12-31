import type { SessionController } from "../core/controllers/useSessionController";
import { findModelOption } from "yoke-wire/presets";
import type { AgentInfo, QuotaEntry, useServer } from "../state/useServer";

export type UsageProps = {
  server: Pick<
    ReturnType<typeof useServer>,
    | "accounts"
    | "defaultAccount"
    | "setDefaultAccount"
    | "systemStatus"
    | "connected"
    | "usageClient"
  >;
  session: Pick<
    SessionController,
    "device" | "deviceName" | "missingDevice" | "activeWs" | "deviceModels" | "member"
  >;
  targetAgent?: AgentInfo;
};

export interface Limit {
  entry: QuotaEntry;
  period: "5h" | "7d" | "Credits";
  utilization: number;
  resetAt?: number;
}

export function orderedLimits(quota: readonly QuotaEntry[]) {
  const limits: Limit[] = [];
  for (const entry of quota) {
    if (typeof entry?.label !== "string") continue;
    for (const [period, window] of [
      ["5h", entry.fiveHour],
      ["7d", entry.sevenDay],
    ] as const) {
      if (window && Number.isFinite(window.utilization))
        limits.push({
          entry,
          period,
          utilization: Math.max(0, Math.min(1, window.utilization)),
          resetAt: window.resetsAt,
        });
    }
    const credits = entry.credits;
    if (
      credits &&
      Number.isFinite(credits.total) &&
      Number.isFinite(credits.remaining) &&
      credits.total > 0 &&
      credits.remaining >= 0 &&
      credits.remaining <= credits.total
    ) {
      limits.push({
        entry,
        period: "Credits",
        utilization: (credits.total - credits.remaining) / credits.total,
        resetAt: credits.resetsAt,
      });
    }
  }
  return limits.sort((a, b) => b.utilization - a.utilization);
}

const providers = { claude: "Claude", codex: "Codex", agy: "Antigravity", qoder: "Qoder CN" };

export function accountName(entry: QuotaEntry) {
  const provider = providers[entry.source ?? "claude"];
  if (!entry.label || entry.label === provider) return provider;
  return !entry.source || entry.source === "claude" || entry.source === "agy"
    ? provider + " · " + entry.label
    : entry.label;
}

export function quotaSelection({ server, session, targetAgent }: UsageProps) {
  const { device, missingDevice, activeWs, member, deviceModels } = session;
  const local = !missingDevice && device?.type !== "remote";
  const online = server.connected && !missingDevice && device?.connected !== false;
  const defaultAccount = local ? server.defaultAccount : device?.defaultAccount;
  const limits = orderedLimits(
    device?.quota ?? (local ? server.systemStatus?.quota : undefined) ?? [],
  );
  const entries = Array.from(new Set(limits.map((limit) => limit.entry)));
  const agent =
    targetAgent ?? member ?? activeWs?.agents.find((a) => a.isDefault) ?? activeWs?.agents[0];
  const model = agent && findModelOption(agent.model, deviceModels);
  const backend = agent?.backend ?? model?.backend;
  const account = agent?.account ?? defaultAccount ?? "local";
  // A backend can expose multiple model pools without an explicit model-to-pool
  // relation. Never infer this relation from a label or the most depleted pool.
  const matches = entries.filter(
    (entry) =>
      (entry.source ?? "claude") === backend && (backend !== "claude" || entry.label === account),
  );
  const current = !agent ? entries[0] : matches.length === 1 ? matches[0] : undefined;
  return {
    online,
    limits,
    entries,
    current,
    agent,
    model,
    accounts: device?.accounts ?? (local ? server.accounts : []),
    defaultAccount,
  };
}
