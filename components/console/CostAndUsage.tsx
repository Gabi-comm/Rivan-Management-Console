"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, RefreshCw } from "lucide-react";
import { usd, type CostSummary } from "@/lib/cost";
import { CostChart } from "./CostChart";
import { useDismiss } from "./useDismiss";
import { Widget } from "./Widget";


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
      info={
        <>
          Month-to-date is every resource&apos;s hourly rate times the hours it ran this month (UTC). The forecast adds what
          running resources will cost until the month ends. See each resource in Billing and Cost Management.
        </>
      }
      link={{ label: "Go to Billing", href: "/console/billing" }}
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
          <CostChart summary={summary} />
        </div>
      </div>
    </Widget>
  );
}
