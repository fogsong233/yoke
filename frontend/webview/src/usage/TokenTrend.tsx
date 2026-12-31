import { Fragment, useEffect, useMemo, useState, type PointerEvent } from "react";
import { z } from "zod";
import {
  usagePeriod,
  type UsagePeriod,
  type UsageResult,
  type UsageScope,
} from "yoke-wire/protocol/usage";
import { readSetting, writeSetting } from "../core/settings";
import { t, useLocale } from "../i18n";
import type { UsageClient } from "../state/usage-client";
import type { Workspace } from "../state/useServer";
import { useUsageLedger } from "./useModelUsage";

const scopes = z.enum(["session", "project", "all"]);
const metrics = z.enum([
  "total",
  "inputTokens",
  "cacheReadTokens",
  "cacheCreationTokens",
  "outputTokens",
  "reasoningTokens",
]);
const filters = z
  .object({
    scope: scopes.catch("session"),
    period: usagePeriod.catch("today"),
    metric: metrics.catch("total"),
  })
  .catch({ scope: "session", period: "today", metric: "total" });
const filtersKey = "yoke.usage.filters";
type UsageMetric = z.infer<typeof metrics>;

function readFilters() {
  try {
    return filters.parse(JSON.parse(readSetting(filtersKey) ?? "null"));
  } catch {
    return filters.parse(null);
  }
}
type Totals = UsageResult["totals"];

const count = new Intl.NumberFormat("en-US");
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function metricName(metric: UsageMetric) {
  switch (metric) {
    case "total":
      return t("usageTotalTokens");
    case "inputTokens":
      return t("usageUncachedInput");
    case "cacheReadTokens":
      return t("usageCacheRead");
    case "cacheCreationTokens":
      return t("usageCacheWrite");
    case "outputTokens":
      return t("output");
    case "reasoningTokens":
      return t("usageReasoning");
  }
}

function metricValue(totals: Totals, metric: UsageMetric): number | null {
  if (metric !== "total") return totals.tokens[metric].known;
  const parts = [
    totals.tokens.inputTokens.known,
    totals.tokens.cacheReadTokens.known,
    totals.tokens.cacheCreationTokens.known,
    totals.tokens.outputTokens.known,
  ].filter((value): value is number => value !== null);
  return parts.length ? parts.reduce((sum, value) => sum + value, 0) : null;
}

function costSummary(cost: Totals["cost"]): { text: string; title: string } {
  const { officialApiUsd, customUsd } = cost;
  if (officialApiUsd === null && customUsd === null) {
    return { text: "—", title: t("usageFeeUnavailable") };
  }
  const total = (officialApiUsd ?? 0) + (customUsd ?? 0);
  const text = total > 0 && total < 0.005 ? "<$0.01" : currency.format(total);
  const notes: string[] = [];
  if (officialApiUsd !== null) notes.push(t("apiEquivalentEstimate"));
  if (customUsd !== null) notes.push(t("customRateEstimate"));
  return { text, title: notes.join(" · ") };
}

function Chart({
  series,
  metric,
  period,
}: {
  series: UsageResult["series"];
  metric: UsageMetric;
  period: UsagePeriod;
}) {
  const locale = useLocale();
  const [index, setIndex] = useState<number>();
  const samples = series.flatMap((bucket) => {
    const value = metricValue(bucket.totals, metric);
    return value === null ? [] : [{ time: bucket.start, value }];
  });
  if (!samples.length) return <div className="usage-empty">{t("usageEmpty")}</div>;
  const last = samples.length - 1;
  const top = Math.max(1, ...samples.map((p) => p.value));
  const step = 10 ** Math.floor(Math.log10(top)) / 2;
  const max = Math.ceil(top / step) * step;
  const format = new Intl.DateTimeFormat(
    locale,
    period === "today"
      ? { timeZone: "UTC", hourCycle: "h23", hour: "2-digit", minute: "2-digit" }
      : { timeZone: "UTC", month: "numeric", day: "numeric" },
  );
  const span = samples[last].time - samples[0].time;
  const points = samples.map(({ time, value }) => ({
    label: format.format(time),
    value,
    x: last && span > 0 ? (100 * (time - samples[0].time)) / span : 50,
    y: 100 - (94 * value) / max,
  }));
  const pos = Math.min(last, index ?? last);
  const point = points[pos];
  function inspect(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const target = ((e.clientX - box.left) * 100) / box.width;
    let closest = 0;
    for (let i = 1; i < points.length; i++)
      if (Math.abs(target - points[i].x) < Math.abs(target - points[closest].x)) closest = i;
    setIndex(closest);
  }
  return (
    <div className="usage-chart">
      <aside>
        {[max, max / 2, 0].map((v) => (
          <span key={v}>{compact.format(v)}</span>
        ))}
      </aside>
      <div
        className="usage-plot"
        role="slider"
        aria-label={metricName(metric)}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={pos}
        aria-valuetext={t("usageSample", {
          time: point.label,
          metric: metricName(metric),
          value: count.format(point.value),
        })}
        tabIndex={0}
        onPointerMove={inspect}
        onPointerDown={inspect}
        onPointerLeave={(e) => {
          if (e.pointerType !== "touch") setIndex(undefined);
        }}
        onPointerCancel={() => setIndex(undefined)}
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible")) setIndex(last);
        }}
        onBlur={() => setIndex(undefined)}
        onKeyDown={(e) => {
          const next: Record<string, number> = {
            ArrowLeft: pos - 1,
            ArrowRight: pos + 1,
            ArrowDown: pos - 1,
            ArrowUp: pos + 1,
            Home: 0,
            End: last,
          };
          if (e.key === "Escape" && index !== undefined) {
            e.stopPropagation();
            setIndex(undefined);
          }
          if (Object.hasOwn(next, e.key)) {
            e.preventDefault();
            setIndex(Math.max(0, Math.min(last, next[e.key])));
          }
        }}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" fill="none" aria-hidden="true">
          <path
            d="M0 6H100M0 53H100M0 100H100"
            stroke="var(--border-hairline)"
            vectorEffect="non-scaling-stroke"
          />
          <polyline
            points={points.map((p) => p.x + "," + p.y).join(" ")}
            stroke="currentColor"
            strokeWidth="1.35"
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
        <div className="usage-ticks">
          <span>{points[0].label}</span>
          {last > 0 && <span>{points[last].label}</span>}
        </div>
        {index !== undefined || !last ? (
          <span className="usage-cursor" style={{ left: point.x + "%" }}>
            <i style={{ top: point.y + "%" }} />
          </span>
        ) : null}
        {index !== undefined && (
          <div className="usage-tip" style={point.x > 50 ? { left: 0 } : { right: 0 }}>
            {point.label} · {count.format(point.value)}
          </div>
        )}
      </div>
    </div>
  );
}

export function TokenTrend({ client, active }: { client: UsageClient; active?: Workspace }) {
  useLocale();
  const [settings, setFilters] = useState(readFilters);
  const { scope: picked, period, metric } = settings;
  useEffect(() => {
    writeSetting(filtersKey, JSON.stringify(settings));
  }, [settings]);
  const [expandedRow, setExpandedRow] = useState<string>();
  const projectId = active?.projectLink?.projectId;
  const scopeTab = picked === "project" && !projectId ? "session" : picked;
  const ledgerScope = useMemo<UsageScope | undefined>(() => {
    if (scopeTab === "all") return { kind: "all" };
    if (scopeTab === "project") return projectId ? { kind: "project", projectId } : undefined;
    return active ? { kind: "session", workspaceId: active.id } : undefined;
  }, [scopeTab, projectId, active]);

  const { available, result } = useUsageLedger(client, ledgerScope, period);
  const ledger = result && typeof result === "object" ? result : undefined;
  const headline = ledger ? metricValue(ledger.totals, metric) : null;
  const totalCost = ledger ? costSummary(ledger.totals.cost) : null;
  const unavailable =
    !available ||
    (ledgerScope !== undefined &&
      typeof result === "string" &&
      result !== "cancelled" &&
      result !== "unknown-scope");

  return (
    <section className="usage-trend">
      <div className="usage-line">
        <select
          className="usage-select"
          aria-label={t("usageMetric")}
          value={metric}
          onChange={(e) => {
            const choice = metrics.safeParse(e.target.value);
            if (choice.success) setFilters((current) => ({ ...current, metric: choice.data }));
          }}
        >
          {metrics.options.map((value) => (
            <option value={value} key={value}>
              {metricName(value)}
            </option>
          ))}
        </select>
        <div className="usage-tabs">
          {scopes.options.map((s) => (
            <button
              key={s}
              disabled={s === "project" && !projectId}
              type="button"
              aria-pressed={scopeTab === s}
              onClick={() => setFilters((current) => ({ ...current, scope: s }))}
            >
              {t(s === "all" ? "usageAll" : s)}
            </button>
          ))}
        </div>
      </div>
      <div className="usage-line usage-value">
        <span>{headline === null ? "—" : count.format(headline)}</span>
        <small title={totalCost?.title}>
          {totalCost && totalCost.text !== "—"
            ? `${t("usageTokens")} · ${totalCost.text}`
            : t("usageTokens")}
        </small>
        <select
          className="usage-select"
          aria-label={t("usagePeriod")}
          value={period}
          onChange={(e) => {
            const choice = usagePeriod.safeParse(e.target.value);
            if (choice.success) setFilters((current) => ({ ...current, period: choice.data }));
          }}
        >
          <option value="today">{t("sessionToday")}</option>
          <option value="7d">{t("usageWeek")}</option>
          <option value="30d">{t("usageMonth")}</option>
        </select>
      </div>
      {unavailable ? (
        <div className="usage-empty">{t("usageMissing")}</div>
      ) : ledger ? (
        <Chart
          key={JSON.stringify([scopeTab, period, metric, active?.id])}
          series={ledger.series}
          metric={metric}
          period={period}
        />
      ) : (
        <div className="usage-empty">{t("usageEmpty")}</div>
      )}
      <table>
        <thead>
          <tr>
            <th>{t("model")}</th>
            <th>{t("usageTokens")}</th>
            <th title={totalCost?.title ?? t("usageFeeUnavailable")}>{t("usageFee")}</th>
          </tr>
        </thead>
        <tbody>
          {ledger?.models.map((row) => {
            const rowKey = `${row.backend}:${row.model ?? ""}:${row.attribution}`;
            const tokens = metricValue(row.totals, metric);
            const fee = costSummary(row.totals.cost);
            const expanded = expandedRow === rowKey;
            const breakdown: readonly [UsageMetric, number | null][] = [
              ["inputTokens", row.totals.tokens.inputTokens.known],
              ["outputTokens", row.totals.tokens.outputTokens.known],
              ["cacheReadTokens", row.totals.tokens.cacheReadTokens.known],
              ["cacheCreationTokens", row.totals.tokens.cacheCreationTokens.known],
              ["reasoningTokens", row.totals.tokens.reasoningTokens.known],
            ];
            return (
              <Fragment key={rowKey}>
                <tr>
                  <td title={row.model ?? undefined}>
                    <button
                      type="button"
                      className="usage-model-toggle"
                      aria-expanded={expanded}
                      onClick={() => setExpandedRow(expanded ? undefined : rowKey)}
                    >
                      {row.model || t("usageUnknownModel")}
                    </button>
                  </td>
                  <td title={tokens === null ? undefined : count.format(tokens)}>
                    {tokens === null ? "—" : compact.format(tokens)}
                  </td>
                  <td title={fee.title}>{fee.text}</td>
                </tr>
                {expanded && (
                  <tr className="usage-model-detail">
                    <td colSpan={3}>
                      <dl>
                        {breakdown.map(([field, value]) => (
                          <div key={field}>
                            <dt>{metricName(field)}</dt>
                            <dd>{value === null ? "—" : count.format(value)}</dd>
                          </div>
                        ))}
                      </dl>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {ledger && (
        <div className="usage-notes">
          <small>{t("usageUtcLedger")}</small>
          {ledger.totals.cost.unpricedRecords > 0 && (
            <small>{t("usageUnpricedModels", { count: ledger.totals.cost.unpricedRecords })}</small>
          )}
          {ledger.totals.cost.incompletePriceRecords > 0 && (
            <small>
              {t("usageIncompleteEstimates", {
                count: ledger.totals.cost.incompletePriceRecords,
              })}
            </small>
          )}
          {ledger.unavailableHosts.length > 0 && (
            <small>{t("usageUnavailableHosts", { count: ledger.unavailableHosts.length })}</small>
          )}
        </div>
      )}
    </section>
  );
}
