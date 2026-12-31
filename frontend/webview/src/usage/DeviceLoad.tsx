import { useEffect, useState, type CSSProperties } from "react";
import { formatBytes } from "../format";
import { t, useLocale } from "../i18n";
import type { useServer } from "../state/useServer";
import "./usage.css";

type DeviceProps = {
  server: Pick<ReturnType<typeof useServer>, "connected" | "hosts" | "systemStatus">;
  deviceId?: string;
};
function deviceReadings({ server, deviceId }: DeviceProps) {
  const host = server.hosts.find((h) => h.id === deviceId);
  const local = host?.type === "local" || (!host && !server.hosts.length && deviceId === "local");
  if (!server.connected || (!host && !local) || host?.connected === false) return;
  const system =
    local && server.systemStatus && "cpuUsage" in server.systemStatus
      ? server.systemStatus
      : undefined;
  const metrics = system ?? host?.metrics;
  if (!metrics) return;
  const { cpuUsage, memUsed, memTotal } = metrics;
  const cpu = Number.isFinite(cpuUsage) && cpuUsage >= 0 && cpuUsage <= 100 ? cpuUsage : undefined;
  const memory =
    Number.isFinite(memUsed) &&
    Number.isFinite(memTotal) &&
    memTotal > 0 &&
    memUsed >= 0 &&
    memUsed <= memTotal
      ? (memUsed / memTotal) * 100
      : undefined;
  return {
    cpu,
    memory,
    metrics,
    cores: system?.cpuCores,
    name: host?.label ?? system?.hostname ?? deviceId ?? "",
    reconnects: host?.reconnects,
  };
}
function percent(value?: number) {
  return value == null ? "—" : Math.round(value) + "%";
}

export function DeviceIcon(props: DeviceProps) {
  useLocale();
  const data = deviceReadings(props);
  const label = data
    ? t("usageLoad", { device: data.name, cpu: percent(data.cpu), memory: percent(data.memory) })
    : t("usageMissing");
  return (
    <svg
      className="device-gauge"
      role="img"
      aria-label={label}
      width="16"
      height="16"
      viewBox="-1 -1 26 26"
      fill="none"
    >
      <title>{label}</title>
      {[data?.cpu, data?.memory].map((value, i) => {
        // The tanks rotate about the square's center. Both fills rise from the bottom.
        const gap = 100 - (value ?? 0) + "%";
        const style: CSSProperties = {
          clipPath: i ? "inset(0 0 " + gap + ") fill-box" : "inset(" + gap + " 0 0) fill-box",
        };
        return (
          <g key={i} transform={i ? "rotate(180 12 12)" : undefined}>
            <path
              d="M5.65 1.45H12.48L8.12 22.55H5.65Q1.45 22.55 1.45 18.35V5.65Q1.45 1.45 5.65 1.45Z"
              stroke="currentColor"
              strokeLinejoin="round"
              strokeWidth="1.64"
            />
            <path
              d="M5.65 20.6Q3.4 20.6 3.4 18.35V5.65Q3.4 3.4 5.65 3.4H10.09L6.53 20.6Z"
              fill="currentColor"
              fillOpacity=".59"
              style={style}
            />
          </g>
        );
      })}
    </svg>
  );
}

type Reading = NonNullable<ReturnType<typeof deviceReadings>>;
type Sample = Pick<Reading, "cpu" | "memory"> & { time: number };
function History({ data }: { data: Reading }) {
  const { metrics, cpu, memory, cores } = data;
  const [samples, setSamples] = useState<Sample[]>([]);
  useEffect(() => {
    const time = Date.now();
    setSamples((prev) => [
      ...prev.filter((p) => time - p.time < 60_000 && p.time < time).slice(-119),
      { time, cpu, memory },
    ]);
  }, [metrics, cpu, memory]);
  const latest = samples.at(-1)?.time ?? 0;
  return (
    <section className="device-load">
      {(["cpu", "memory"] as const).map((field) => {
        const value = data[field];
        if (value == null) return null;
        const label = field === "cpu" ? "CPU" : t("usageMemory");
        const amount =
          field === "cpu"
            ? cores
              ? t("usageCores", { count: cores })
              : null
            : formatBytes(metrics.memUsed) + " / " + formatBytes(metrics.memTotal);
        const points = samples.flatMap((p) =>
          p[field] === undefined ? [] : [{ x: 100 - (latest - p.time) / 600, y: 100 - p[field] }],
        );
        const trace = points.map(({ x, y }) => x + "," + y).join(" ");
        return (
          <div key={field}>
            <div className="usage-line">
              <span>{label}</span>
              {field === "cpu" && <small>{amount}</small>}
              <span
                role="meter"
                aria-label={label}
                aria-valuenow={Math.round(value)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuetext={
                  field === "memory" ? amount + " · " + percent(value) : percent(value)
                }
              >
                {field === "cpu" ? percent(value) : amount}
              </span>
              {field === "memory" && <span aria-hidden="true">{percent(value)}</span>}
            </div>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <polyline
                points={points.length === 1 ? trace + " " + trace : trace}
                stroke="currentColor"
                strokeWidth="1.15"
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
                fill="none"
              />
              <polygon
                points={points.length ? points[0].x + ",100 " + trace + " 100,100" : ""}
                fill="currentColor"
                opacity=".07"
              />
            </svg>
          </div>
        );
      })}
      <small className="usage-line">
        <span>{t("usageRecent")}</span>
        {t("usageNow")}
      </small>
    </section>
  );
}

export function DeviceLoad(props: DeviceProps) {
  useLocale();
  const data = deviceReadings(props);
  if (!data || (data.cpu === undefined && data.memory === undefined)) return null;
  return <History key={JSON.stringify([props.deviceId, data.reconnects])} data={data} />;
}
