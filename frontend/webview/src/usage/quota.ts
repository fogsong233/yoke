import type { SessionController } from "../core/controllers/useSessionController";
import type { DeviceMetrics, QuotaEntry, useServer } from "../state/useServer";

export type UsageProps = {
  server: Pick<
    ReturnType<typeof useServer>,
    "accounts" | "defaultAccount" | "setDefaultAccount" | "systemStatus" | "connected"
  >;
  session: Pick<SessionController, "device" | "deviceName" | "missingDevice">;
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

export function deviceUsage({ server, session }: UsageProps) {
  const { device, missingDevice } = session;
  const online = server.connected && !missingDevice && device?.connected !== false;
  const local = !missingDevice && device?.type !== "remote";
  const status = server.systemStatus;
  const metrics: DeviceMetrics | undefined = online
    ? local && status && "cpuUsage" in status
      ? status
      : device?.metrics
    : undefined;
  const limits = orderedLimits(device?.quota ?? (local ? status?.quota : undefined) ?? []);
  const summary = new Map<Limit["period"], Limit>();
  for (const limit of limits) {
    if (!summary.has(limit.period)) summary.set(limit.period, limit);
  }
  return {
    online,
    metrics,
    limits,
    summary: Array.from(summary.values()),
    accounts: device?.accounts ?? (local ? server.accounts : []),
    defaultAccount: local ? server.defaultAccount : device?.defaultAccount,
  };
}
