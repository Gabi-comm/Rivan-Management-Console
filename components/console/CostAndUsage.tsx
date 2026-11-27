"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChevronDown, RefreshCw } from "lucide-react";
import type { CostSummary } from "@/lib/cost";
import { COST_SERVICES } from "@/lib/pricing";
import { useDismiss } from "./useDismiss";
import { Widget } from "./Widget";

const usd = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

export function CostAndUsage({ summary }: { summary: CostSummary }) {
  const router = useRouter();
  const [menu, setMenu] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const close = useCallback(() => setMenu(false), []);
  const ref = useDismiss<HTMLDivElement>(menu, close);

  const monthName = new Date().toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  const change =
    summary.lastMonth > 0 ? ((summary.forecast - summary.lastMonth) / summary.lastMonth) * 100 : null;

  function refresh() {
    setMenu(false);
    setRefreshing(true);
    router.refresh();
    setTimeout(() => setRefreshing(false), 700);
  }

  return (
    <Widget
      title="Cost and usage"
      actions={
        <div ref={ref} className="relative">
          <button
            onClick={() => setMenu((m) => !m)}
            className="flex items-center gap-1 rounded-full border border-[#8c8c94] px-3.5 py-1 text-sm font-bold hover:bg-black/[0.03]"
          >
            Actions <ChevronDown size={14} />
          </button>
          {menu && (
            <div className="absolute right-0 top-9 z-20 w-44 rounded-lg border border-line bg-white py-1 shadow-xl">
              <button onClick={refresh} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-[#f0f7ff]">
                <RefreshCw size={14} /> Refresh
              </button>
              <Link href="/console/billing" className="block px-3 py-2 text-sm hover:bg-[#f0f7ff]">
                Go to Billing
              </Link>
            </div>
          )}
        </div>
      }
    >
      <div className={`transition-opacity ${refreshing ? "opacity-50" : ""}`}>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <p className="text-sm text-muted">Current month costs</p>
            <p className="mt-1 text-[28px] font-bold leading-none tracking-tight">{usd(summary.monthToDate)}</p>
            <p className="mt-1.5 text-xs text-muted">{monthName} 1 to today (UTC)</p>
          </div>
          <div>
            <p className="text-sm text-muted">Forecasted month end costs</p>
            <p className="mt-1 text-[28px] font-bold leading-none tracking-tight">{usd(summary.forecast)}</p>
            <p className="mt-1.5 text-xs text-muted">
              {change === null ? (
                summary.runningHourly > 0 ? `Burn rate ${usd(summary.runningHourly)}/hour` : "No running resources"
              ) : (
                <span className={change > 0 ? "text-[#d91515]" : "text-emerald-700"}>
                  {change > 0 ? "↑" : "↓"} {Math.abs(change).toFixed(0)}% compared to last month
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="mt-6">
          <p className="text-sm font-bold">Cost ($)</p>
          <div className="relative mt-2 h-60">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={summary.history} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e9ebed" />
                <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "#8c8c94" }} fontSize={12} />
                <YAxis tickLine={false} axisLine={false} fontSize={12} allowDecimals={false} domain={[0, "auto"]} />
                <Tooltip
                  formatter={(v) => usd(Number(v))}
                  cursor={{ fill: "rgba(9,114,211,0.06)" }}
                  contentStyle={{ borderRadius: 8, fontSize: 12 }}
                />
                <Legend iconType="square" wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />
                {COST_SERVICES.map((s) => (
                  <Bar key={s.name} dataKey={s.name} stackId="cost" fill={s.color} maxBarSize={44} />
                ))}
              </BarChart>
            </ResponsiveContainer>
            {!summary.hasUsage && (
              <p className="pointer-events-none absolute inset-x-0 top-[38%] text-center text-sm text-muted">
                No usage yet. Costs appear here once you launch resources.
              </p>
            )}
          </div>
          <p className="mt-2 text-center text-xs font-semibold">Month (Year)</p>
        </div>
      </div>
    </Widget>
  );
}
