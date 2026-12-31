import type { SessionController } from "../core/controllers/useSessionController";
import type { NamedQuotaWindow } from "yoke-wire/protocol/device";
import { backendForModel, findModelOption } from "yoke-wire/presets";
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
  kind: "window" | "credits";
  id?: string;
  period?: string;
  utilization: number;
  resetAt?: number;
}

export function orderedLimits(quota: readonly QuotaEntry[]) {
  const limits: Limit[] = [];
  for (const entry of quota) {
    if (typeof entry?.label !== "string") continue;
    const windows: NamedQuotaWindow[] = entry.windows ?? [
      ...(entry.fiveHour ? [{ ...entry.fiveHour, period: "5h" }] : []),
      ...(entry.sevenDay ? [{ ...entry.sevenDay, period: "7d" }] : []),
    ];
    for (const window of windows) {
      if (window && Number.isFinite(window.utilization))
        limits.push({
          entry,
          kind: "window",
          id: window.id,
          period: window.name ?? window.period,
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
        kind: "credits",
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

function tokens(text: string) {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((part) => /\p{L}/u.test(part));
}

function modelIdForSource(model: string, source?: QuotaEntry["source"]) {
  const id = model.toLowerCase();
  return source && id.startsWith(source + "/") ? id.slice(source.length + 1) : id;
}

function modelMatches(entries: QuotaEntry[], modelId: string, label?: string) {
  const explicit = entries.filter(({ models, source }) => {
    const id = modelIdForSource(modelId, source);
    return models?.some((model) => modelIdForSource(model, source) === id);
  });
  if (explicit.length) return explicit;
  const names = new Set([...tokens(modelId.split("/").at(-1) ?? ""), ...tokens(label ?? "")]);
  const matches = entries.map((entry) => {
    const terms = new Set([entry.label, entry.id ?? "", ...(entry.models ?? [])].flatMap(tokens));
    return { entry, score: Array.from(names).filter((name) => terms.has(name)).length };
  });
  const best = Math.max(0, ...matches.map(({ score }) => score));
  return best ? matches.filter(({ score }) => score === best).map(({ entry }) => entry) : [];
}

export function quotaSelection({ server, session, targetAgent }: UsageProps) {
  const { device, missingDevice, activeWs, member, deviceModels } = session;
  const local = !missingDevice && device?.type !== "remote";
  const online = server.connected && !missingDevice && device?.connected !== false;
  const defaultAccount = local ? server.defaultAccount : device?.defaultAccount;
  const entries = (device?.quota ?? (local ? server.systemStatus?.quota : undefined) ?? []).filter(
    (entry) => typeof entry?.label === "string",
  );
  const limits = orderedLimits(entries);
  const agent =
    targetAgent ?? member ?? activeWs?.agents.find((a) => a.isDefault) ?? activeWs?.agents[0];
  const model = agent && findModelOption(agent.model, deviceModels);
  const backend = agent && (agent.backend ?? backendForModel(agent.model, deviceModels));
  const account = agent?.account ?? defaultAccount ?? "local";
  const candidates = agent
    ? entries.filter((entry) => (entry.source ?? "claude") === backend)
    : entries;
  const matches = !agent
    ? []
    : backend === "claude"
      ? candidates.filter((entry) => entry.label === account)
      : candidates.length === 1
        ? candidates
        : modelMatches(candidates, agent.model, model?.label);
  const fallback = matches.length > 0 ? matches : candidates;
  const ranked = limits.filter(({ entry }) => fallback.includes(entry));
  const current =
    matches.length === 1
      ? matches[0]
      : (ranked.find(({ entry }) => entry.primary)?.entry ?? ranked[0]?.entry ?? fallback[0]);
  return {
    online,
    limits,
    entries,
    current,
    currentLimit: limits.find(({ entry }) => entry === current),
    inferred: Boolean(agent && current && matches.length !== 1),
    agent,
    model,
    accounts: device?.accounts ?? (local ? server.accounts : []),
    defaultAccount,
  };
}
