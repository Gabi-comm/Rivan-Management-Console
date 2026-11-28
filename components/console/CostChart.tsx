"use client";

import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { usd, type CostSummary } from "@/lib/cost";
import { COST_SERVICES } from "@/lib/pricing";

/** Monthly cost, stacked by service (Console Home widget and the Billing page). */
export function CostChart({ summary, height = "h-60" }: { summary: CostSummary; height?: string }) {
  return (
    <div>
      <p className="text-sm font-bold">Cost ($)</p>
      <div className={`relative mt-2 ${height}`}>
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
  );
}
