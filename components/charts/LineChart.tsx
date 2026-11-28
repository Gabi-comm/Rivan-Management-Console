"use client";

import { useId, useState } from "react";

export type Series = { label: string; color: string; points: { t: number; v: number }[] };

/**
 * Small responsive line chart for metrics (CPU %, memory…). Hover shows the nearest values.
 * Times are shown in local time or UTC.
 */
export function LineChart({
  series,
  unit = "",
  max,
  height = 180,
  utc = false,
  xAxis = "time",
  integerY = false,
  empty = "No data points yet. Metrics are collected once a minute.",
}: {
  series: Series[];
  unit?: string;
  max?: number;
  height?: number;
  utc?: boolean;
  xAxis?: "time" | "date";
  integerY?: boolean;
  empty?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const clip = useId();
  const all = series.flatMap((s) => s.points);
  if (all.length < 2) {
    return <div className="grid place-items-center rounded-lg border border-dashed border-line text-sm text-muted" style={{ height }}>{empty}</div>;
  }
  const W = 600;
  const H = height;
  const pad = { l: unit.length > 1 ? 52 : 44, r: 10, t: 10, b: 24 };
  const t0 = Math.min(...all.map((p) => p.t));
  const t1 = Math.max(...all.map((p) => p.t));
  let yMax: number;
  let ticks: number[];
  if (integerY) {
    const rawMax = max ?? Math.max(0, ...all.map((p) => p.v));
    if (max !== undefined) {
      yMax = Math.max(1, Math.ceil(max));
      const step = Math.max(1, Math.ceil(yMax / 4));
      ticks = [];
      for (let v = 0; v < yMax; v += step) ticks.push(v);
      if (ticks.at(-1) !== yMax) ticks.push(yMax);
    } else if (rawMax <= 0) {
      yMax = 4;
      ticks = [0, 1, 2, 3, 4];
    } else if (rawMax <= 3) {
      yMax = Math.ceil(rawMax) + 1;
      ticks = Array.from({ length: yMax + 1 }, (_, i) => i);
    } else {
      const step = Math.ceil(Math.ceil(rawMax * 1.15) / 4);
      yMax = step * 4;
      ticks = [0, step, step * 2, step * 3, yMax];
    }
  } else {
    yMax = max ?? Math.max(1, ...all.map((p) => p.v)) * 1.15;
    ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => yMax * f);
  }
  const x = (t: number) => pad.l + ((t - t0) / Math.max(1, t1 - t0)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - v / yMax) * (H - pad.t - pad.b);
  const fmt = (t: number) =>
    xAxis === "date"
      ? new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: utc ? "UTC" : undefined })
      : new Date(t).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: utc ? "UTC" : undefined });
  const hoverT = hover === null ? null : t0 + ((hover - pad.l) / (W - pad.l - pad.r)) * (t1 - t0);
  const nearest = (s: Series) =>
    hoverT === null ? null : s.points.reduce((a, b) => (Math.abs(b.t - hoverT) < Math.abs(a.t - hoverT) ? b : a), s.points[0]);

  return (
    <div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full"
        role="img"
        aria-label={`${series.map((s) => s.label).join(", ")} over time`}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHover(((e.clientX - r.left) / r.width) * W);
        }}
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          <clipPath id={clip}><rect x={pad.l} y={pad.t} width={W - pad.l - pad.r} height={H - pad.t - pad.b} /></clipPath>
        </defs>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="#e9ebed" />
            <text x={pad.l - 6} y={y(v) + 4} textAnchor="end" fontSize="10" fill="#656871">
              {integerY ? Math.round(v).toLocaleString("en-US") : v >= 100 ? v.toFixed(0) : v.toFixed(1)}{unit}
            </text>
          </g>
        ))}
        {[t0, (t0 + t1) / 2, t1].map((t, idx) => (
          <text
            key={idx}
            x={x(t)}
            y={H - 6}
            textAnchor={xAxis === "date" ? (idx === 0 ? "start" : idx === 2 ? "end" : "middle") : "middle"}
            fontSize="10"
            fill="#656871"
          >
            {fmt(t)}
          </text>
        ))}
        <g clipPath={`url(#${clip})`}>
          {series.map((s) => (
            <polyline
              key={s.label}
              fill="none"
              stroke={s.color}
              strokeWidth="2"
              strokeLinejoin="round"
              points={s.points.map((p) => `${x(p.t)},${y(p.v)}`).join(" ")}
            />
          ))}
        </g>
        {hover !== null && hover >= pad.l && hover <= W - pad.r && (
          <line x1={hover} x2={hover} y1={pad.t} y2={H - pad.b} stroke="#8c8c94" strokeDasharray="3 3" />
        )}
      </svg>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {series.map((s) => {
          const n = nearest(s) ?? s.points.at(-1)!;
          return (
            <span key={s.label} className="inline-flex items-center gap-1.5">
              <span className="h-2 w-3 rounded-sm" style={{ background: s.color }} />
              {s.label}: <b>{integerY ? Math.round(n.v).toLocaleString("en-US") : n.v.toFixed(1)}{unit}</b>
              <span className="text-muted">{xAxis === "date" ? "on" : "at"} {fmt(n.t)}</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}
