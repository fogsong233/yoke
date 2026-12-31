import { tokenField, type UsageResult, type UsageTurn } from "yoke-wire/protocol/usage";
import type { UsageRow } from "./ledger";
import { estimateUsage, type PricingContext } from "./prices";

type Totals = UsageResult["totals"];
type Model = UsageResult["models"][number];
type Window = UsageResult["window"];
const hour = 60 * 60 * 1000;
const detailLimit = 100;

function empty(): Totals {
  return {
    modelRecords: 0,
    tokens: {
      inputTokens: { known: null, reported: 0 },
      outputTokens: { known: null, reported: 0 },
      cacheReadTokens: { known: null, reported: 0 },
      cacheCreationTokens: { known: null, reported: 0 },
      reasoningTokens: { known: null, reported: 0 },
    },
    cost: { officialApiUsd: null, customUsd: null, unpricedRecords: 0, incompletePriceRecords: 0 },
  };
}

function addRecord(total: Totals, record: UsageTurn["usage"][number]) {
  total.modelRecords++;
  for (const field of tokenField.options) {
    const value = record[field];
    if (value === null) continue;
    const measured = total.tokens[field];
    measured.known = (measured.known ?? 0) + value;
    measured.reported++;
  }
  const estimate = record.estimate;
  if (estimate.source === "unknown") {
    total.cost.unpricedRecords++;
  } else {
    if (estimate.coverage !== "complete") total.cost.incompletePriceRecords++;
    if (estimate.usd !== null) {
      const key = estimate.source === "custom" ? "customUsd" : "officialApiUsd";
      total.cost[key] = (total.cost[key] ?? 0) + estimate.usd;
    }
  }
}

function mergeTotals(into: Totals, from: Totals) {
  into.modelRecords += from.modelRecords;
  for (const field of tokenField.options) {
    const target = into.tokens[field];
    const { known, reported } = from.tokens[field];
    if (known !== null) target.known = (target.known ?? 0) + known;
    target.reported += reported;
  }
  for (const key of ["officialApiUsd", "customUsd"] as const) {
    const value = from.cost[key];
    if (value !== null) into.cost[key] = (into.cost[key] ?? 0) + value;
  }
  into.cost.unpricedRecords += from.cost.unpricedRecords;
  into.cost.incompletePriceRecords += from.cost.incompletePriceRecords;
}

class Aggregate {
  private readonly totals = empty();
  private readonly series: UsageResult["series"] = [];
  private readonly models = new Map<string, Model>();
  private readonly turns: UsageTurn[] = [];
  private count = 0;
  private readonly step: number;

  constructor(private readonly window: Window) {
    this.step = window.interval === "hour" ? hour : 24 * hour;
    for (let at = window.start; at <= window.end; at += this.step)
      this.series.push({ start: at, totals: empty() });
  }

  private model({ backend, model, attribution }: Omit<Model, "totals">) {
    const key = JSON.stringify([backend, model, attribution]);
    let target = this.models.get(key);
    if (!target) {
      target = { backend, model, attribution, totals: empty() };
      this.models.set(key, target);
    }
    return target.totals;
  }

  add(row: UsageRow, prices?: PricingContext) {
    const point = this.series[Math.floor((row.timestamp - this.window.start) / this.step)];
    if (!point || row.timestamp > this.window.end) return;
    const { devicePricing, ...turn } = row;
    const usage = row.usage.map((model) => ({
      ...model,
      estimate: estimateUsage(turn, model, prices, devicePricing),
    }));
    for (const item of usage) {
      const model = item.model ?? row.requestedModel;
      const attribution = item.model ? "observed" : model ? "requested" : "unknown";
      addRecord(this.model({ backend: row.backend, model, attribution }), item);
      addRecord(this.totals, item);
      addRecord(point.totals, item);
    }
    this.count++;
    if (this.turns.length < detailLimit) this.turns.push({ ...turn, usage });
  }

  merge(result: UsageResult) {
    if (
      result.window.start !== this.window.start ||
      result.window.end !== this.window.end ||
      result.window.interval !== this.window.interval ||
      result.window.zone !== this.window.zone
    )
      throw Error("Usage result is for a different window");
    mergeTotals(this.totals, result.totals);
    for (const model of result.models) mergeTotals(this.model(model), model.totals);
    for (const point of result.series) {
      const local = this.series[(point.start - this.window.start) / this.step];
      if (local) mergeTotals(local.totals, point.totals);
    }
    this.count += result.turnCount;
    this.turns.push(...result.turns);
  }

  result(unavailableHosts: string[] = []): UsageResult {
    return {
      window: this.window,
      totals: this.totals,
      series: this.series,
      models: [...this.models.values()].sort(
        (a, b) =>
          a.backend.localeCompare(b.backend) ||
          (a.model ?? "").localeCompare(b.model ?? "") ||
          a.attribution.localeCompare(b.attribution),
      ),
      turnCount: this.count,
      turns: this.turns
        .sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id))
        .slice(0, detailLimit),
      unavailableHosts,
    };
  }
}

export function aggregateUsage(rows: Iterable<UsageRow>, window: Window, prices?: PricingContext) {
  const accumulator = new Aggregate(window);
  for (const row of rows) accumulator.add(row, prices);
  return accumulator.result();
}

export function mergeUsage(window: Window, results: UsageResult[], unavailable: string[]) {
  const accumulator = new Aggregate(window);
  for (const result of results) accumulator.merge(result);
  return accumulator.result(unavailable);
}
