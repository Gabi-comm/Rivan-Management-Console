"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarDays, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Database, Hexagon, Maximize2, RotateCw, Search, Settings, X } from "lucide-react";
import { LineChart } from "@/components/charts/LineChart";
import { useDismiss } from "@/components/console/useDismiss";
import { Modal } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import type { InsightInstance, MetricsResponse } from "@/lib/cloudwatch";

const RANGES: [string, number][] = [["5m", 5], ["30m", 30], ["3h", 180], ["12h", 720]];
const CUSTOM: [string, number][] = [["1 hour", 60], ["6 hours", 360], ["1 day", 1440]];
const REFRESH: [string, number][] = [["Off", 0], ["10 seconds", 10], ["1 minute", 60], ["5 minutes", 300]];
const COLUMNS = ["DB Load Utilization", "Alarm state", "Engine", "Engine version", "Size", "Instance Role"] as const;
type Column = (typeof COLUMNS)[number];
type Prefs = { pageSize: number; visible: Record<Column, boolean> };
const DEFAULT_PREFS: Prefs = {
  pageSize: 10,
  visible: { "DB Load Utilization": true, "Alarm state": true, Engine: true, "Engine version": false, Size: false, "Instance Role": true },
};
const PREFS_KEY = "rivan.dbinsights.prefs";

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
  } catch {
    // storage unavailable
  }
  return DEFAULT_PREFS;
}

function AlarmBadge({ i }: { i: InsightInstance }) {
  if (i.alarm === "ALARM") return <span className="inline-flex items-center gap-1 text-[#db0000]"><AlertTriangle size={13} /> In alarm</span>;
  if (i.alarm === "OK") return <span className="inline-flex items-center gap-1 text-[#00802f]"><CheckCircle2 size={13} /> Ok</span>;
  return <span className="text-muted">Insufficient data</span>;
}

const loadColor = (v: number | null) => (v === null ? "#c6c6cd" : v > 80 ? "#db0000" : v > 50 ? "#ed7100" : "#037f0c");

export function DatabaseInsights() {
  const [view, setView] = useState<"fleet" | "instance">("instance");
  const [panelOpen, setPanelOpen] = useState(true);
  const [minutes, setMinutes] = useState(180);
  const [customOpen, setCustomOpen] = useState(false);
  const [utc, setUtc] = useState(false);
  const [refreshEvery, setRefreshEvery] = useState(0);
  const [refreshMenu, setRefreshMenu] = useState(false);
  const [showAlarm, setShowAlarm] = useState(true);
  const [showOk, setShowOk] = useState(true);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"alarms" | "load">("alarms");
  const [sortOpen, setSortOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [data, setData] = useState<MetricsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const customRef = useDismiss<HTMLDivElement>(customOpen, () => setCustomOpen(false));
  const refreshRef = useDismiss<HTMLDivElement>(refreshMenu, () => setRefreshMenu(false));
  const sortRef = useDismiss<HTMLDivElement>(sortOpen, () => setSortOpen(false));

  useEffect(() => {
    const t = setTimeout(() => setPrefs(loadPrefs()), 0);
    return () => clearTimeout(t);
  }, []);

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
    const first = setTimeout(load, 0);
    const timer = refreshEvery ? setInterval(load, refreshEvery * 1000) : null;
    return () => {
      clearTimeout(first);
      if (timer) clearInterval(timer);
    };
  }, [load, refreshEvery]);

  const instances = useMemo(() => {
    const all = (data?.instances ?? []).filter((i) => {
      if (!showAlarm && i.alarm === "ALARM") return false;
      if (!showOk && i.alarm !== "ALARM") return false;
      return [i.identifier, i.engineLabel, i.instanceClass].join(" ").toLowerCase().includes(query.toLowerCase());
    });
    const rank = (i: InsightInstance) => (i.alarm === "ALARM" ? 0 : i.alarm === "INSUFFICIENT_DATA" ? 1 : 2);
    return all.sort((a, b) => (sort === "alarms" ? rank(a) - rank(b) || a.identifier.localeCompare(b.identifier) : (b.load ?? -1) - (a.load ?? -1)));
  }, [data, showAlarm, showOk, query, sort]);

  const pages = Math.max(1, Math.ceil(instances.length / prefs.pageSize));
  const current = Math.min(page, pages - 1);
  const pageItems = instances.slice(current * prefs.pageSize, (current + 1) * prefs.pageSize);
  const chosen = instances.find((i) => i.id === selected) ?? instances[0] ?? null;
  const points = chosen ? data?.metrics[chosen.id] ?? [] : [];
  const rangeLabel = RANGES.find(([, m]) => m === minutes)?.[0] ?? CUSTOM.find(([, m]) => m === minutes)?.[0];

  return (
    <div ref={rootRef} className="min-h-[calc(100vh-56px)] bg-[#f9f9fa]">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3 border-b border-line bg-white px-4 py-3 sm:px-6">
        <h1 className="text-xl font-semibold">Database Insights</h1>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="flex h-8 items-stretch rounded-lg border border-[#8c8c94] text-sm">
            {RANGES.map(([l, m]) => (
              <button key={l} onClick={() => setMinutes(m)} className={`px-5 ${minutes === m ? "font-bold" : "text-[#414d5c] hover:text-black"}`} aria-pressed={minutes === m}>{l}</button>
            ))}
            <div ref={customRef} className="relative flex">
              <button onClick={() => setCustomOpen((o) => !o)} className={`inline-flex items-center gap-1.5 px-4 ${CUSTOM.some(([, m]) => m === minutes) ? "font-bold" : "text-[#414d5c] hover:text-black"}`}>
                {CUSTOM.find(([, m]) => m === minutes)?.[0] ?? "Custom"} <CalendarDays size={15} />
              </button>
              {customOpen && (
                <div className="absolute right-0 top-full z-30 mt-1 w-40 rounded-lg border border-line bg-white py-1 shadow-lg">
                  {CUSTOM.map(([l, m]) => (
                    <button key={l} onClick={() => { setMinutes(m); setCustomOpen(false); }} className="block w-full px-3 py-1.5 text-left text-sm hover:bg-[#f3f3f7]">Last {l}</button>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="relative">
            <select className="h-8 appearance-none rounded-lg border border-[#8c8c94] bg-white pl-3 pr-9 text-sm outline-none focus:border-link focus:ring-1 focus:ring-link" value={utc ? "utc" : "local"} onChange={(e) => setUtc(e.target.value === "utc")} aria-label="Time zone">
              <option value="local">Local timezone</option>
              <option value="utc">UTC timezone</option>
            </select>
            <ChevronDown size={15} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
          </div>
          <div ref={refreshRef} className="relative flex">
            <button className={`${btn} h-8 rounded-r-none px-2`} onClick={load} aria-label="Refresh"><RotateCw size={15} className={loading ? "animate-spin" : ""} /></button>
            <button className={`${btn} h-8 rounded-l-none border-l-0 px-1.5`} onClick={() => setRefreshMenu((o) => !o)} aria-label="Auto refresh"><ChevronDown size={15} /></button>
            {refreshMenu && (
              <div className="absolute right-0 top-9 z-30 w-44 rounded-lg border border-line bg-white py-1 shadow-lg">
                <p className="px-3 py-1 text-xs font-bold text-muted">Auto refresh</p>
                {REFRESH.map(([l, s]) => (
                  <button key={l} onClick={() => { setRefreshEvery(s); setRefreshMenu(false); }} className="flex w-full justify-between px-3 py-1.5 text-left text-sm hover:bg-[#f3f3f7]">
                    {l} {refreshEvery === s && "✓"}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button className={`${btn} h-8 px-2`} aria-label="Full screen" onClick={() => rootRef.current?.requestFullscreen?.().catch(() => {})}><Maximize2 size={15} /></button>
        </div>
      </div>

      {data?.simulated && (
        <p className="mx-4 mt-3 rounded-lg border-l-4 border-[#ed7100] bg-[#fffaf5] px-4 py-2 text-sm sm:mx-6">
          Simulation mode: the RDS agent isn&apos;t configured here, so there are no live metrics. On the Rivan VM, metrics are collected every minute.
        </p>
      )}

      <div className="flex flex-col lg:flex-row">
        {/* Left panel */}
        {panelOpen && (
          <aside className="w-full shrink-0 border-b border-line bg-white px-4 py-4 lg:w-[380px] lg:border-b-0 lg:border-r">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-1 font-semibold"><ChevronDown size={16} /> Database Views</h2>
              <button onClick={() => setPanelOpen(false)} aria-label="Close panel" className="rounded p-1 hover:bg-black/5"><X size={18} /></button>
            </div>
            <div className="mt-3 space-y-3">
              {([["fleet", "Fleet Health", <Hexagon key="f" size={22} />], ["instance", "Database Instance", <Database key="d" size={22} className="text-link" />]] as const).map(([id, label, icon]) => (
                <label key={id} className="flex items-center gap-3">
                  <span className="w-6">{icon}</span>
                  <span className={`flex flex-1 cursor-pointer items-center gap-2 rounded-lg border-2 px-3 py-2 text-sm ${view === id ? "border-link bg-[#f0f7ff]" : "border-[#c6c6cd]"}`}>
                    <input type="radio" checked={view === id} onChange={() => setView(id)} className="accent-[#0972d3]" />
                    {label}
                  </span>
                </label>
              ))}
            </div>

            <h2 className="mt-6 flex items-center gap-1 border-b border-line pb-2 font-semibold"><ChevronDown size={16} /> Filters</h2>
            <div className="mt-3 text-sm">
              <p className="font-bold">Cross-account cross-region mode <span className="ml-1 text-xs font-normal text-link">New</span></p>
              <p className="text-xs text-muted">View database resources across several accounts and Regions.</p>
              <label className="mt-1 flex items-center gap-2 text-muted" title="Rivan accounts are separate; cross-account views aren't available.">
                <span className="h-4 w-7 rounded-full bg-[#e9ebed]" /> Enable cross-account cross-region mode
              </label>
            </div>
            <fieldset className="mt-4 text-sm">
              <legend className="font-bold">Select alarm states to show on dashboard</legend>
              <div className="mt-1 flex gap-4">
                <label className="flex items-center gap-1.5"><input type="checkbox" checked={showAlarm} onChange={(e) => { setShowAlarm(e.target.checked); setPage(0); }} /> <span className="inline-flex items-center gap-1 text-[#db0000]"><AlertTriangle size={13} /> In Alarm</span></label>
                <label className="flex items-center gap-1.5"><input type="checkbox" checked={showOk} onChange={(e) => { setShowOk(e.target.checked); setPage(0); }} /> <span className="inline-flex items-center gap-1 text-[#00802f]"><CheckCircle2 size={13} /> Ok</span></label>
              </div>
            </fieldset>
            <label className="mt-4 block text-sm">
              <span className="font-bold">Search by properties and tags</span>
              <span className="block text-xs text-muted">Search by name, engine or instance class.</span>
              <span className="relative mt-1 block">
                <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
                <input className={`${field} pl-8 italic`} placeholder="Choose" value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} />
              </span>
            </label>
            <div ref={sortRef} className="relative mt-3">
              <button className={`${field} flex items-center justify-between text-left`} onClick={() => setSortOpen((o) => !o)} aria-expanded={sortOpen}>
                Sort by: {sort === "alarms" ? "alarms" : "DB load utilization"} <ChevronDown size={15} />
              </button>
              {sortOpen && (
                <div className="absolute left-0 right-0 z-30 mt-1 rounded-lg border border-line bg-white py-1 shadow-lg">
                  {([["alarms", "Sort by: alarms"], ["load", "Sort by: DB load utilization"]] as const).map(([k, l]) => (
                    <button key={k} onClick={() => { setSort(k); setSortOpen(false); }} className="flex w-full items-center justify-between px-3 py-1.5 text-left text-sm hover:bg-[#f3f3f7]">
                      {l} {sort === k && <span className="text-link">✓</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="mt-4 flex items-center gap-3 text-sm">
              <button disabled={current === 0} onClick={() => setPage(current - 1)} aria-label="Previous page" className="disabled:text-[#c6c6cd]"><ChevronLeft size={16} /></button>
              <span className="font-bold">{current + 1}</span>
              <button disabled={current >= pages - 1} onClick={() => setPage(current + 1)} aria-label="Next page" className="disabled:text-[#c6c6cd]"><ChevronRight size={16} /></button>
              <button className="ml-auto rounded p-1 hover:bg-black/5" onClick={() => setPrefsOpen(true)} aria-label="Preferences"><Settings size={16} /></button>
            </div>
            <ul className="mt-3 space-y-2">
              {pageItems.map((i) => {
                const on = chosen?.id === i.id;
                return (
                  <li key={i.id}>
                    <button
                      onClick={() => { setSelected(i.id); setView("instance"); }}
                      className={`w-full rounded-lg border-2 px-3 py-2 text-left text-sm ${on && view === "instance" ? "border-link bg-[#f0f7ff]" : "border-line hover:border-[#8c8c94]"}`}
                    >
                      <span className="block font-bold">{i.identifier}</span>
                      <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-[#414d5c]">
                        {prefs.visible["DB Load Utilization"] && (
                          <span className="inline-flex items-center gap-1">
                            <span className="h-1.5 w-10 overflow-hidden rounded-full bg-[#e9ebed]"><span className="block h-full" style={{ width: `${Math.max(3, i.load ?? 0)}%`, background: loadColor(i.load) }} /></span>
                            {i.load === null ? "–" : `${i.load.toFixed(0)}%`}
                          </span>
                        )}
                        {prefs.visible["Alarm state"] && <AlarmBadge i={i} />}
                        {prefs.visible.Engine && <span>{i.engine}</span>}
                        {prefs.visible["Engine version"] && <span>{i.engineVersion}</span>}
                        {prefs.visible.Size && <span>{i.instanceClass}</span>}
                        {prefs.visible["Instance Role"] && <span>{i.role}</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {instances.length === 0 && <p className="mt-6 text-center text-sm font-bold">No instances found</p>}
          </aside>
        )}

        {/* Main */}
        <main className="min-w-0 flex-1 px-4 py-4 sm:px-6">
          {!panelOpen && (
            <button className={`${btn} mb-3`} onClick={() => setPanelOpen(true)}>Show database views</button>
          )}
          {view === "fleet" ? (
            <>
              <h2 className="text-2xl font-semibold">Fleet Health Dashboard</h2>
              {instances.length === 0 ? (
                <p className="mt-8 text-center font-bold">No instances found</p>
              ) : (
                <>
                  <div className="mt-4 grid gap-4 sm:grid-cols-3">
                    {[
                      ["Instances", String(instances.length)],
                      ["In alarm", String(instances.filter((i) => i.alarm === "ALARM").length)],
                      ["Average DB load", `${(instances.reduce((s, i) => s + (i.load ?? 0), 0) / instances.length).toFixed(1)}%`],
                    ].map(([k, v]) => (
                      <div key={k} className="rounded-2xl border border-line bg-white px-4 py-3 shadow-sm"><p className="text-sm text-muted">{k}</p><p className="text-3xl">{v}</p></div>
                    ))}
                  </div>
                  <section className="mt-4 rounded-2xl border border-line bg-white px-4 py-4 shadow-sm">
                    <h3 className="font-bold">DB load by instance</h3>
                    <p className="text-xs text-muted">Green under 50%, orange under 80%, red above. Choose one to open its dashboard.</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {instances.map((i) => (
                        <button
                          key={i.id}
                          onClick={() => { setSelected(i.id); setView("instance"); }}
                          title={`${i.identifier}: ${i.load === null ? "no data" : `${i.load.toFixed(1)}%`}, ${i.alarmReason}`}
                          className="grid h-20 w-20 place-items-center text-center text-[11px] font-semibold text-white transition hover:scale-105"
                          style={{ background: loadColor(i.load), clipPath: "polygon(25% 5%, 75% 5%, 100% 50%, 75% 95%, 25% 95%, 0 50%)" }}
                        >
                          <span className="px-2">{i.identifier.slice(0, 12)}<br />{i.load === null ? "–" : `${i.load.toFixed(0)}%`}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                </>
              )}
            </>
          ) : (
            <>
              <h2 className="text-2xl font-semibold">Database Instance Dashboard</h2>
              {!chosen ? (
                <p className="mt-8 text-center font-bold">No instances found</p>
              ) : (
                <div className="mt-4 space-y-4">
                  <section className="rounded-2xl border border-line bg-white px-4 py-4 shadow-sm">
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
                      <Link href={`/console/rds/databases/${chosen.id}`} className="text-lg font-bold text-link hover:underline">{chosen.identifier}</Link>
                      <span>{chosen.engineLabel}</span>
                      <span>{chosen.instanceClass}</span>
                      <span>Status: {chosen.state}</span>
                      <AlarmBadge i={chosen} />
                    </div>
                    <p className="mt-1 text-xs text-muted">{chosen.alarmReason}</p>
                  </section>
                  <div className="grid gap-4 xl:grid-cols-2">
                    <section className="rounded-2xl border border-line bg-white px-4 py-4 shadow-sm">
                      <h3 className="mb-2 text-sm font-bold">DB load: CPU utilization (%) · last {rangeLabel}</h3>
                      <LineChart utc={utc} max={100} unit="%" series={[{ label: "CPU", color: "#0972d3", points: points.map((p) => ({ t: p.t, v: p.cpu })) }]} empty={chosen.simulated ? "No metrics in simulation mode." : undefined} />
                    </section>
                    <section className="rounded-2xl border border-line bg-white px-4 py-4 shadow-sm">
                      <h3 className="mb-2 text-sm font-bold">Memory used (MiB)</h3>
                      <LineChart utc={utc} series={[{ label: "Memory", color: "#8456ce", points: points.map((p) => ({ t: p.t, v: p.memMb })) }]} empty={chosen.simulated ? "No metrics in simulation mode." : undefined} />
                    </section>
                    <section className="rounded-2xl border border-line bg-white px-4 py-4 shadow-sm xl:col-span-2">
                      <h3 className="mb-2 text-sm font-bold">Memory utilization (%) with the 90% alarm threshold</h3>
                      <LineChart
                        utc={utc}
                        max={100}
                        unit="%"
                        series={[
                          { label: "Memory %", color: "#c33d69", points: points.map((p) => ({ t: p.t, v: p.memPct })) },
                          { label: "Threshold", color: "#8c8c94", points: points.length ? [{ t: points[0].t, v: 90 }, { t: points.at(-1)!.t, v: 90 }] : [] },
                        ]}
                        empty={chosen.simulated ? "No metrics in simulation mode." : undefined}
                      />
                    </section>
                  </div>
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {prefsOpen && (
        <PreferencesDialog
          prefs={prefs}
          onClose={() => setPrefsOpen(false)}
          onSave={(p) => {
            setPrefs(p);
            setPage(0);
            setPrefsOpen(false);
            try {
              localStorage.setItem(PREFS_KEY, JSON.stringify(p));
            } catch {
              // storage unavailable; keep for this visit only
            }
          }}
        />
      )}
    </div>
  );
}

function PreferencesDialog({ prefs, onClose, onSave }: { prefs: Prefs; onClose: () => void; onSave: (p: Prefs) => void }) {
  const [draft, setDraft] = useState<Prefs>(prefs);
  return (
    <Modal
      title="Preferences"
      wide
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} onClick={() => onSave(draft)}>Confirm</button>
        </>
      }
    >
      <div className="grid gap-6 sm:grid-cols-2">
        <fieldset className="text-sm">
          <legend className="font-bold">Page size</legend>
          {[10, 20, 50, 100].map((n) => (
            <label key={n} className="mt-1.5 flex items-center gap-2">
              <input type="radio" checked={draft.pageSize === n} onChange={() => setDraft({ ...draft, pageSize: n })} className="accent-[#0972d3]" /> {n} Instances
            </label>
          ))}
        </fieldset>
        <div className="text-sm sm:border-l sm:border-line sm:pl-6">
          <p className="font-bold">Select visible content</p>
          <p className="mt-2 text-muted">Options</p>
          <ul className="divide-y divide-line">
            {COLUMNS.map((c) => (
              <li key={c} className="flex items-center justify-between py-2">
                {c}
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.visible[c]}
                  aria-label={c}
                  onClick={() => setDraft({ ...draft, visible: { ...draft.visible, [c]: !draft.visible[c] } })}
                  className={`relative h-4 w-7 rounded-full transition ${draft.visible[c] ? "bg-link" : "bg-[#414d5c]"}`}
                >
                  <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${draft.visible[c] ? "left-3.5" : "left-0.5"}`} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Modal>
  );
}
