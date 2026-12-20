import type { QuotaEntry } from "../state/useServer";

export interface Limit {
  key: string;
  account: string;
  period: "5h" | "7d" | "Credits";
  utilization: number;
  resetAt?: number;
  credits?: QuotaEntry["credits"];
}

export function orderedLimits(quota: QuotaEntry[]): Limit[] {
  const limits: Limit[] = [];
  for (const q of quota) {
    const account =
      q.label ||
      { codex: "Codex", agy: "agy", qoder: "Qoder CN", claude: "Claude" }[q.source ?? "claude"];
    const key = (q.source ?? "claude") + "-" + account;
    for (const [period, limit] of [
      ["5h", q.fiveHour],
      ["7d", q.sevenDay],
    ] as const) {
      if (limit)
        limits.push({
          key: key + "-" + period,
          account,
          period,
          utilization: limit.utilization,
          resetAt: limit.resetsAt,
        });
    }
    const credits = q.credits;
    if (
      credits &&
      credits.total > 0 &&
      credits.remaining >= 0 &&
      credits.remaining <= credits.total
    ) {
      limits.push({
        key: key + "-credits",
        account,
        period: "Credits",
        credits,
        utilization: (credits.total - credits.remaining) / credits.total,
        resetAt: credits.resetsAt,
      });
    }
  }
  return limits.sort((a, b) => b.utilization - a.utilization);
}
