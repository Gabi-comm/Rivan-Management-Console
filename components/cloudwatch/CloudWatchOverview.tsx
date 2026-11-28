"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Bell, CheckCircle2, ChevronDown, ChevronRight, FileText, LayoutDashboard, Maximize2, RotateCw, ScrollText, Sparkles } from "lucide-react";
import { LineChart } from "@/components/charts/LineChart";
import { useDismiss } from "@/components/console/useDismiss";
import { CHART_COLORS, formatBytes, scaleByteSeries } from "@/components/s3/format";
import { btn, field } from "@/components/vpc/styles";
import type { MetricsResponse } from "@/lib/cloudwatch";
import type { S3Metrics } from "@/lib/s3-types";

const RANGES: [string, number][] = [["1h", 60], ["3h", 180], ["12h", 720], ["1d", 1440], ["1w", 10080]];

export function CloudWatchOverview({ s3Metrics }: { s3Metrics?: S3Metrics }) {
  const router = useRouter();
  const [minutes, setMinutes] = useState(180);
  const [utc, setUtc] = useState(true);
  const [groupFilter, setGroupFilter] = useState("");
  const [data, setData] = useState<MetricsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [actions, setActions] = useState(false);
  const [howOpen, setHowOpen] = useState(false);
  const ref = useDismiss<HTMLDivElement>(actions, () => setActions(false));

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/cloudwatch/metrics?minutes=${minutes}`, { cache: "no-store" });
      if (res.ok) setData((await res.json()) as MetricsResponse);
    } finally {
      setLoading(false);
    }
  }, [minutes]);
  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  const instances = data?.instances ?? [];
  const inAlarm = instances.filter((i) => i.alarm === "ALARM").length;
  const s3Buckets = s3Metrics?.buckets ?? [];
  const totalS3Bytes = s3Buckets.reduce((sum, b) => sum + (b.points.at(-1)?.bytes ?? 0), 0);
  const totalS3Objects = s3Buckets.reduce((sum, b) => sum + (b.points.at(-1)?.objects ?? 0), 0);
  const s3SizeChart = scaleByteSeries(
    s3Buckets.map((b, idx) => ({
      label: b.name,
      color: CHART_COLORS[idx % CHART_COLORS.length],
      points: b.points.map((p) => ({ t: p.t, bytes: p.bytes })),
    })),
  );
  const s3ObjectsSeries = s3Buckets.map((b, idx) => ({
    label: b.name,
    color: CHART_COLORS[idx % CHART_COLORS.length],
    points: b.points.map((p) => ({ t: p.t, v: p.objects })),
  }));

  const card = (icon: React.ReactNode, text: React.ReactNode, link: string, label: string) => (
    <div className="flex flex-col items-center rounded-xl border border-line bg-white px-5 py-5 text-center shadow-sm">
      <span className="text-[#414d5c]">{icon}</span>
      <p className="mt-3 flex-1 text-sm">{text}</p>
      <Link href={link} className="mt-3 text-sm underline hover:text-link">{label}</Link>
    </div>
  );

  return (
    <div className="min-h-[calc(100vh-56px)] bg-[#f9f9fa]">
      <div className="border-b border-line bg-white px-4 py-3 sm:px-6">
        <nav className="text-sm">CloudWatch</nav>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold">Overview <span className="ml-1 text-xs font-bold text-link">info</span></h1>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-[#8c8c94] text-sm">
              {RANGES.map(([l, m]) => (
                <button key={l} onClick={() => setMinutes(m)} className={`px-4 py-1 ${minutes === m ? "font-bold" : "text-[#414d5c] hover:text-black"}`} aria-pressed={minutes === m}>{l}</button>
              ))}
            </div>
            <select className={`${field} w-auto`} value={utc ? "utc" : "local"} onChange={(e) => setUtc(e.target.value === "utc")} aria-label="Time zone">
              <option value="utc">UTC timezone</option>
              <option value="local">Local timezone</option>
            </select>
            <button className={`${btn} px-2`} onClick={load} aria-label="Refresh"><RotateCw size={15} className={loading ? "animate-spin" : ""} /></button>
            <button className={`${btn} px-2`} aria-label="Full screen" onClick={() => document.documentElement.requestFullscreen?.().catch(() => {})}><Maximize2 size={15} /></button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <select className={`${field} w-56`} value="overview" onChange={(e) => e.target.value === "insights" && router.push("/console/cloudwatch/database-insights")} aria-label="Dashboard">
            <option value="overview">Overview</option>
            <option value="insights">Database Insights</option>
          </select>
          <select
            className={`${field} w-64 ${groupFilter ? "" : "italic"}`}
            value={groupFilter}
            onChange={(e) => setGroupFilter(e.target.value)}
            aria-label="Filter by resource group"
          >
            <option value="">Filter by resource group</option>
            <option value="rds">RDS databases</option>
            <option value="s3">S3 buckets</option>
          </select>
          <div ref={ref} className="relative ml-auto">
            <button className={btn} onClick={() => setActions((a) => !a)} aria-expanded={actions}>Actions <ChevronDown size={15} /></button>
            {actions && (
              <div className="absolute right-0 z-30 mt-1 w-56 rounded-lg border border-line bg-white py-1 shadow-lg">
                <Link href="/console/cloudwatch/database-insights" className="block px-3 py-1.5 text-sm hover:bg-[#f3f3f7]">Open Database Insights</Link>
                <Link href="/console/s3/storage-lens" className="block px-3 py-1.5 text-sm hover:bg-[#f3f3f7]">Open S3 Storage Lens</Link>
                <Link href="/console/rds/events" className="block px-3 py-1.5 text-sm hover:bg-[#f3f3f7]">View RDS events</Link>
                <button onClick={() => { setActions(false); load(); router.refresh(); }} className="block w-full px-3 py-1.5 text-left text-sm hover:bg-[#f3f3f7]">Refresh data</button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="space-y-6 px-4 py-5 sm:px-6">
        <section className="relative overflow-hidden rounded-xl bg-gradient-to-r from-[#0f1b2d] via-[#13294b] to-[#0f1b2d] px-6 py-5 text-white">
          <div className="flex flex-wrap items-center gap-5">
            <span className="grid h-16 w-16 place-items-center rounded-full bg-white/10"><Sparkles size={30} /></span>
            <div className="flex-1">
              <p className="text-lg font-bold">Rivan CloudWatch: one place for your database metrics <span className="ml-2 rounded-full bg-[#539fe5] px-2 py-0.5 text-xs">New</span></p>
              <p className="mt-1 text-sm text-white/85">CPU and memory for every RDS database, collected each minute, with alarm states and a dashboard per instance.</p>
            </div>
            <Link href="/console/cloudwatch/database-insights" className="rounded-lg border border-white/70 px-3.5 py-1.5 text-sm font-bold hover:bg-white/10">Open Database Insights</Link>
          </div>
        </section>

        {instances.length > 0 && groupFilter !== "s3" && (
          <section>
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-lg font-semibold">Database instances</h2>
              <span className={`inline-flex items-center gap-1 text-sm ${inAlarm ? "text-[#db0000]" : "text-[#00802f]"}`}>
                {inAlarm ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {inAlarm} in alarm
              </span>
            </div>
            <div className="mt-3 grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
              {instances.map((i) => {
                const pts = data?.metrics[i.id] ?? [];
                return (
                  <div key={i.id} className="rounded-xl border border-line bg-white px-4 py-3 shadow-sm">
                    <div className="flex items-center gap-2 text-sm">
                      <Link href={`/console/rds/databases/${i.id}`} className="font-bold text-link hover:underline">{i.identifier}</Link>
                      <span className="text-muted">{i.engineLabel}</span>
                      <span className={`ml-auto ${i.alarm === "ALARM" ? "text-[#db0000]" : i.alarm === "OK" ? "text-[#00802f]" : "text-muted"}`}>{i.alarm === "ALARM" ? "In alarm" : i.alarm === "OK" ? "OK" : "No data"}</span>
                    </div>
                    <p className="mt-2 text-xs font-bold">CPUUtilization (%)</p>
                    <LineChart height={130} utc={utc} max={100} unit="%" series={[{ label: "CPU", color: "#0972d3", points: pts.map((p) => ({ t: p.t, v: p.cpu })) }]} empty={i.simulated ? "No metrics in simulation mode." : undefined} />
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {groupFilter !== "rds" && (
          <section>
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-lg font-semibold">S3 storage</h2>
              <span className="text-sm text-muted">
                {s3Buckets.length} {s3Buckets.length === 1 ? "bucket" : "buckets"} · {formatBytes(totalS3Bytes)} ·{" "}
                {totalS3Objects.toLocaleString()} {totalS3Objects === 1 ? "object" : "objects"}
              </span>
              <Link href="/console/s3/storage-lens" className="ml-auto text-sm font-semibold text-link underline">
                Open S3 Storage Lens
              </Link>
            </div>
            {s3Buckets.length === 0 ? (
              <div className="mt-3 rounded-xl border border-line bg-white px-5 py-4 text-sm text-[#414d5c] shadow-sm">
                No S3 buckets yet.{" "}
                <Link href="/console/s3/buckets/create" className="font-semibold text-link underline">
                  Create a bucket
                </Link>{" "}
                to track daily <code>BucketSizeBytes</code> and <code>NumberOfObjects</code> metrics here.
              </div>
            ) : (
              <div className="mt-3 grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-line bg-white px-4 py-3 shadow-sm">
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <p className="font-bold">BucketSizeBytes ({s3SizeChart.unit.trim()})</p>
                    <span className="text-xs text-muted">Total: {formatBytes(totalS3Bytes)}</span>
                  </div>
                  <div className="mt-2">
                    <LineChart
                      height={160}
                      utc={utc}
                      xAxis="date"
                      integerY={s3SizeChart.unit === " B"}
                      unit={s3SizeChart.unit}
                      series={s3SizeChart.series}
                      empty="No S3 storage metric points yet."
                    />
                  </div>
                </div>
                <div className="rounded-xl border border-line bg-white px-4 py-3 shadow-sm">
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <p className="font-bold">NumberOfObjects</p>
                    <span className="text-xs text-muted">Total: {totalS3Objects.toLocaleString()}</span>
                  </div>
                  <div className="mt-2">
                    <LineChart
                      height={160}
                      utc={utc}
                      xAxis="date"
                      integerY
                      series={s3ObjectsSeries}
                      empty="No S3 object count metric points yet."
                    />
                  </div>
                </div>
              </div>
            )}
          </section>
        )}

        <section>
          <h2 className="text-lg font-semibold">
            Get started with CloudWatch <Link href="/console/cloudwatch/database-insights" className="ml-2 text-sm font-normal underline">View Database Insights</Link>
          </h2>
          <p className="text-sm text-[#414d5c]">
            {instances.length ? "Metrics, alarm states and events for your resources are below." : "You don't have any metrics yet. Create an RDS database and its metrics appear here within a few minutes."}
          </p>
          <div className="mt-4 rounded-xl border border-line bg-white px-5 py-4 shadow-sm">
            <div className="flex flex-wrap items-start gap-3">
              <h3 className="text-lg font-semibold">Collect database metrics</h3>
              <Link href="/console/rds/databases/create" className={`${btn} ml-auto`}>Create a database</Link>
            </div>
            <p className="mt-2 text-sm">
              Rivan CloudWatch collects CPU and memory for every RDS database automatically, once a minute, and keeps 24 hours of data. There&apos;s no agent to install.
            </p>
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {card(<Bell size={40} strokeWidth={1.3} />, "Every database gets built-in alarm states: CPU above 80% or memory above 90% puts it in alarm.", "/console/cloudwatch/database-insights", "View alarm states")}
            {card(<LayoutDashboard size={40} strokeWidth={1.3} />, <>Open the <b>Database Instance</b> or <b>Fleet Health</b> dashboard for charts across any time range.</>, "/console/cloudwatch/database-insights", "Open dashboards")}
            {card(<ScrollText size={40} strokeWidth={1.3} />, "See what happened to your databases: creation, backups, reboots, changes and failures.", "/console/rds/events", "View events")}
            {card(<FileText size={40} strokeWidth={1.3} />, "Get an email when events happen, for example a failure or a finished backup.", "/console/rds/event-subscriptions", "Create a subscription")}
          </div>
          <div className="mt-4 rounded-xl border border-line bg-white px-5 py-4 shadow-sm">
            <div className="flex flex-wrap items-start gap-3">
              <h3 className="text-lg font-semibold">Get started with Application Insights <span className="ml-1 text-xs font-bold text-link">info</span></h3>
              <button className={`${btn} ml-auto`} disabled title="Application Insights comes in a later Rivan release.">Configure Application Insights</button>
            </div>
            <p className="mt-1 text-sm">Set up monitors and dashboards to detect issues in applications, databases and workloads.</p>
            <button className="mt-2 flex items-center gap-1 text-sm font-semibold" onClick={() => setHowOpen((o) => !o)} aria-expanded={howOpen}>
              {howOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />} How it works
            </button>
            {howOpen && (
              <ol className="mt-2 list-decimal space-y-1 pl-8 text-sm text-[#414d5c]">
                <li>Choose an application or a group of resources to monitor.</li>
                <li>Rivan picks the metrics and log patterns that matter for each component.</li>
                <li>Problems show up as insights with the likely cause and the resources involved.</li>
              </ol>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
