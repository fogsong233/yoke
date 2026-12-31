import { useMemo, useState, type PointerEvent } from "react";
import { t, useLocale } from "../i18n";
import type { Workspace } from "../state/useServer";
import { tokenSeries, type Days, type Scope, type Metric } from "./tokens";

const count = new Intl.NumberFormat("en-US");
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
type TokenSeries = ReturnType<typeof tokenSeries>;
type ChartProps = { series: TokenSeries; metric: Metric; days: Days };
const metricName = (metric: Metric) => (metric === "peak" ? t("usagePeak") : t("usageThinking"));
function Chart({ series, metric, days }: ChartProps) {
  const locale = useLocale();
  const [index, setIndex] = useState<number>();
  const samples = series.points.flatMap((p) =>
    p[metric] === undefined ? [] : [{ time: p.time, value: p[metric] }],
  );
  if (!samples.length) return <div className="usage-empty">{t("usageEmpty")}</div>;
  const last = samples.length - 1;
  const top = Math.max(1, ...samples.map((p) => p.value));
  const step = 10 ** Math.floor(Math.log10(top)) / 2;
  const max = Math.ceil(top / step) * step;
  const format = new Intl.DateTimeFormat(
    locale,
    days === 1
      ? { hourCycle: "h23", hour: "2-digit", minute: "2-digit" }
      : { month: "numeric", day: "numeric" },
  );
  const points = samples.map(({ time, value }) => ({
    label: format.format(time),
    value,
    x: last ? (100 * (time - samples[0].time)) / (samples[last].time - samples[0].time) : 50,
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

export function TokenTrend({
  workspaces,
  active,
  now,
}: {
  workspaces: readonly Workspace[];
  active?: Workspace;
  now: number;
}) {
  useLocale();
  const [picked, setScope] = useState<Scope>("session");
  const [days, setDays] = useState<Days>(1);
  const [metric, setMetric] = useState<Metric>("peak");
  const scope = picked === "project" && !active?.projectLink ? "session" : picked;
  const series = useMemo(
    () => tokenSeries(workspaces, active, scope, days, now),
    [workspaces, active, scope, days, now],
  );
  return (
    <section className="usage-trend">
      <div className="usage-line">
        <select
          className="usage-select"
          aria-label={t("usageMetric")}
          value={metric}
          onChange={(e) => setMetric(e.target.value === "thinking" ? "thinking" : "peak")}
        >
          <option value="peak">{metricName("peak")}</option>
          <option value="thinking">{metricName("thinking")}</option>
        </select>
        <div className="usage-tabs">
          {(["session", "project", "all"] as const).map((s) => (
            <button
              key={s}
              disabled={s === "project" && !active?.projectLink}
              type="button"
              aria-pressed={scope === s}
              onClick={() => setScope(s)}
            >
              {t(s === "all" ? "usageAll" : s)}
            </button>
          ))}
        </div>
      </div>
      <div className="usage-line usage-value">
        <span>{series[metric] === undefined ? "—" : count.format(series[metric])}</span>
        <small>{t("usageTokens")}</small>
        <select
          className="usage-select"
          aria-label={t("usagePeriod")}
          value={days}
          onChange={(e) => setDays(e.target.value === "7" ? 7 : e.target.value === "30" ? 30 : 1)}
        >
          <option value={1}>{t("sessionToday")}</option>
          <option value={7}>{t("usageWeek")}</option>
          <option value={30}>{t("usageMonth")}</option>
        </select>
      </div>
      <Chart
        key={JSON.stringify([scope, days, metric, active?.id])}
        series={series}
        metric={metric}
        days={days}
      />
      <table>
        <thead>
          <tr>
            <th>{t("model")}</th>
            <th>{t("usageTokens")}</th>
            <th title={t("usageFeeUnavailable")}>{t("usageFee")}</th>
          </tr>
        </thead>
        <tbody>
          {series.models.map(({ model, ...values }) => (
            <tr key={model ?? ""}>
              <td title={model}>{model || t("usageUnknownModel")}</td>
              <td title={values[metric] === undefined ? undefined : count.format(values[metric])}>
                {values[metric] === undefined ? "—" : compact.format(values[metric])}
              </td>
              <td title={t("usageFeeUnavailable")}>—</td>
            </tr>
          ))}
        </tbody>
      </table>
      <small>{t("usageLoaded")}</small>
    </section>
  );
}
