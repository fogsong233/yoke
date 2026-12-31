import type { Workspace } from "../state/useServer";

export type Scope = "session" | "project" | "all";
export type Days = 1 | 7 | 30;
export type Metric = "peak" | "thinking";

type Totals = { peak?: number; thinking?: number };

function record(target: Totals, context?: number, thinking?: number) {
  // Context is a window snapshot, never a billable increment.
  if (context !== undefined && Number.isSafeInteger(context) && context >= 0)
    target.peak = Math.max(target.peak ?? 0, context);
  if (thinking !== undefined && Number.isSafeInteger(thinking) && thinking >= 0)
    target.thinking = (target.thinking ?? 0) + thinking;
}

export function tokenSeries(
  workspaces: readonly Workspace[],
  active: Workspace | undefined,
  scope: Scope,
  days: Days,
  now: number,
) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - days + 1);
  const projectId = active?.projectLink?.projectId;
  const totals: Totals = {};
  const points = new Map<number, Totals>();
  const models = new Map<string | undefined, Totals>();
  for (const ws of workspaces) {
    if (scope === "session" && active?.id !== ws.id) continue;
    if (scope === "project" && (!projectId || ws.projectLink?.projectId !== projectId)) continue;
    for (const message of ws.messages) {
      const { timestamp, model, kind } = message;
      if (
        kind !== "agent" ||
        !Number.isFinite(timestamp) ||
        timestamp < start.getTime() ||
        timestamp > now
      )
        continue;
      const context = message.context?.tokens,
        thinking = message.thinking?.tokens;
      if (context == null && thinking == null) continue;
      const bucket =
        days === 1
          ? Math.floor(timestamp / 60_000) * 60_000
          : new Date(timestamp).setHours(0, 0, 0, 0);
      const point = points.get(bucket) ?? {},
        row = models.get(model) ?? {};
      record(point, context, thinking);
      record(row, context, thinking);
      record(totals, context, thinking);
      if (point.peak !== undefined || point.thinking !== undefined) points.set(bucket, point);
      if (row.peak !== undefined || row.thinking !== undefined) models.set(model, row);
    }
  }
  return {
    ...totals,
    points: Array.from(points, ([time, v]) => ({ time, ...v })).sort((a, b) => a.time - b.time),
    models: Array.from(models, ([model, v]) => ({ model, ...v })),
  };
}
