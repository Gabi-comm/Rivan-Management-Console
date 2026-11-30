"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { LineChart, type Series } from "@/components/charts/LineChart";
import { useDismiss } from "@/components/console/useDismiss";
import { CopyButton, KeyValue, Tabs, send } from "@/components/vpc/ui";
import { btn } from "@/components/vpc/styles";
import { DbActionDialog, DbStatus, type DbRow } from "./DatabaseList";

export type DbDetailData = {
  row: DbRow;
  engineLabel: string;
  endpoint: { host: string; port: number; where: string };
  connect: { label: string; command: string }[];
  config: [string, string][];
  network: [string, string][];
  backups: [string, string][];
  events: { time: string; category: string; message: string }[];
  snapshots: { name: string; time: string; kind: string; size: string }[];
  simulated: boolean;
  tags: { key: string; value: string }[];
};

const TABS = [
  { id: "connectivity", label: "Connectivity & security" },
  { id: "monitoring", label: "Monitoring" },
  { id: "logs", label: "Logs & events" },
  { id: "configuration", label: "Configuration" },
  { id: "maintenance", label: "Maintenance & backups" },
  { id: "tags", label: "Tags" },
];
const TRANSITIONAL = ["creating", "starting", "stopping", "rebooting", "modifying", "backing-up"];

function Grid({ items }: { items: [string, string][] }) {
  return (
    <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
      {items.map(([k, v]) => (
        <KeyValue key={k} label={k}><span className="whitespace-pre-wrap break-words">{v}</span></KeyValue>
      ))}
    </div>
  );
}

export function DbDetail({ data }: { data: DbDetailData }) {
  const router = useRouter();
  const { row } = data;
  const [tab, setTab] = useState("connectivity");
  const [menu, setMenu] = useState(false);
  const [dialog, setDialog] = useState<"stop" | "reboot" | "delete" | "snapshot" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const ref = useDismiss<HTMLDivElement>(menu, () => setMenu(false));

  useEffect(() => {
    if (!TRANSITIONAL.includes(row.state)) return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [row.state, router]);

  const can = (states: string[]) => states.includes(row.state);
  const item = (label: string, onClick: () => void, enabled: boolean) => (
    <button disabled={!enabled} onClick={onClick} className="block w-full px-3 py-1.5 text-left text-sm hover:bg-[#f3f3f7] disabled:text-[#8c8c94] disabled:hover:bg-white">
      {label}
    </button>
  );

  return (
    <div className="space-y-4 px-4 pb-10 pt-4 sm:px-6">
      {notice && <div role="status" className="rounded-lg border-l-4 border-link bg-[#f0f7ff] px-4 py-3 text-sm">{notice}</div>}
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">{row.identifier}</h1>
        <div className="ml-auto flex gap-2">
          <Link href={`/console/rds/databases/${row.id}/modify`} className={btn}>Modify</Link>
          <div ref={ref} className="relative">
            <button className={btn} onClick={() => setMenu((m) => !m)} aria-expanded={menu}>Actions <ChevronDown size={15} /></button>
            {menu && (
              <div className="absolute right-0 z-30 mt-1 w-56 rounded-lg border border-line bg-white py-1 shadow-lg">
                {item("Stop temporarily", () => { setMenu(false); setDialog("stop"); }, can(["available", "incompatible-parameters"]))}
                {item("Start", async () => {
                  setMenu(false);
                  const res = await send(`/api/rds/instances/${row.id}`, "POST", { action: "start" });
                  setNotice(res.ok ? "Starting the DB instance." : res.error ?? "Couldn't start it.");
                  router.refresh();
                }, can(["stopped"]))}
                {item("Reboot", () => { setMenu(false); setDialog("reboot"); }, can(["available", "incompatible-parameters"]))}
                {item("Take snapshot", () => { setMenu(false); setDialog("snapshot"); }, can(["available"]))}
                <div className="my-1 border-t border-line" />
                {item("Delete", () => { setMenu(false); setDialog("delete"); }, !can(["creating", "modifying", "backing-up"]))}
              </div>
            )}
          </div>
        </div>
      </div>

      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <h2 className="text-lg font-bold">Summary</h2>
        <div className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <KeyValue label="DB identifier">{row.identifier}</KeyValue>
          <KeyValue label="Status"><DbStatus state={row.state} /></KeyValue>
          <KeyValue label="Role">Instance</KeyValue>
          <KeyValue label="Engine">{data.engineLabel}</KeyValue>
          <KeyValue label="Class">{row.size}</KeyValue>
          <KeyValue label="Region & AZ">{row.az}</KeyValue>
          <KeyValue label="CPU">{row.cpu === null ? "–" : `${row.cpu.toFixed(1)}%`}</KeyValue>
          <KeyValue label="Recommendations">{row.recommendations ? <Link className="text-link underline" href="/console/rds/recommendations">{row.recommendations} suggestions</Link> : "–"}</KeyValue>
        </div>
      </section>

      <Tabs tabs={TABS} active={tab} onChange={setTab} />

      {tab === "connectivity" && (
        <div className="space-y-4">
          <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
            <h2 className="text-lg font-bold">Endpoint & port</h2>
            <div className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-3">
              <KeyValue label="Endpoint"><span className="inline-flex items-center gap-2 break-all">{data.endpoint.host} <CopyButton value={data.endpoint.host} /></span></KeyValue>
              <KeyValue label="Port">{data.endpoint.port}</KeyValue>
              <KeyValue label="Reachable">{data.endpoint.where}</KeyValue>
            </div>
            {data.simulated && <p className="mt-3 text-sm text-[#8a4b00]">Simulation mode: this database isn&apos;t running, so these connection details won&apos;t answer.</p>}
            <h3 className="mt-5 text-sm font-bold">Connect</h3>
            <div className="mt-2 space-y-2">
              {data.connect.map((c) => (
                <div key={c.label}>
                  <p className="text-xs text-muted">{c.label}</p>
                  <div className="flex items-center gap-2 rounded-lg bg-[#0f141a] px-3 py-2 font-mono text-xs text-white">
                    <code className="flex-1 break-all">{c.command}</code>
                    <span className="text-white"><CopyButton value={c.command} /></span>
                  </div>
                </div>
              ))}
            </div>
          </section>
          <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
            <h2 className="text-lg font-bold">Networking & security</h2>
            <div className="mt-3"><Grid items={data.network} /></div>
          </section>
        </div>
      )}

      {tab === "monitoring" && <Monitoring id={row.id} simulated={data.simulated} />}

      {tab === "logs" && (
        <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
          <h2 className="text-lg font-bold">Recent events ({data.events.length})</h2>
          <table className="mt-3 w-full text-sm">
            <thead><tr className="border-b border-line text-left"><th className="py-2 pr-4">Time</th><th className="py-2 pr-4">Category</th><th className="py-2">Message</th></tr></thead>
            <tbody>
              {data.events.map((e, i) => (
                <tr key={i} className="border-b border-line last:border-0"><td className="whitespace-nowrap py-2 pr-4">{e.time}</td><td className="py-2 pr-4">{e.category}</td><td className="py-2">{e.message}</td></tr>
              ))}
            </tbody>
          </table>
          {data.events.length === 0 && <p className="py-4 text-center text-sm text-muted">No events yet.</p>}
        </section>
      )}

      {tab === "configuration" && (
        <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
          <h2 className="text-lg font-bold">Instance configuration</h2>
          <div className="mt-3"><Grid items={data.config} /></div>
        </section>
      )}

      {tab === "maintenance" && (
        <div className="space-y-4">
          <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
            <h2 className="text-lg font-bold">Backup</h2>
            <div className="mt-3"><Grid items={data.backups} /></div>
          </section>
          <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
            <h2 className="text-lg font-bold">Snapshots ({data.snapshots.length})</h2>
            <table className="mt-3 w-full text-sm">
              <thead><tr className="border-b border-line text-left"><th className="py-2 pr-4">Snapshot name</th><th className="py-2 pr-4">Type</th><th className="py-2 pr-4">Created</th><th className="py-2">Size</th></tr></thead>
              <tbody>
                {data.snapshots.map((s) => (
                  <tr key={s.name} className="border-b border-line last:border-0"><td className="py-2 pr-4">{s.name}</td><td className="py-2 pr-4">{s.kind}</td><td className="py-2 pr-4">{s.time}</td><td className="py-2">{s.size}</td></tr>
                ))}
              </tbody>
            </table>
            {data.snapshots.length === 0 && <p className="py-4 text-center text-sm text-muted">No snapshots yet.</p>}
          </section>
        </div>
      )}

      {tab === "tags" && (
        <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
          <h2 className="text-lg font-bold">Tags ({data.tags.length})</h2>
          {data.tags.length ? (
            <ul className="mt-2 text-sm">{data.tags.map((t) => <li key={t.key}>{t.key} = {t.value}</li>)}</ul>
          ) : <p className="mt-2 text-sm text-muted">No tags.</p>}
        </section>
      )}

      {dialog && (
        <DbActionDialog
          row={row}
          kind={dialog}
          onClose={() => setDialog(null)}
          onDone={(msg) => {
            setDialog(null);
            if (dialog === "delete") router.push("/console/rds/databases");
            else {
              setNotice(msg);
              router.refresh();
            }
          }}
        />
      )}
    </div>
  );
}

function Monitoring({ id, simulated }: { id: string; simulated: boolean }) {
  const [minutes, setMinutes] = useState(180);
  const [series, setSeries] = useState<{ cpu: Series; mem: Series } | null>(null);
  const load = useCallback(async () => {
    const res = await fetch(`/api/cloudwatch/metrics?id=${id}&minutes=${minutes}`, { cache: "no-store" });
    const data = (await res.json().catch(() => ({ metrics: {} }))) as { metrics: Record<string, { t: number; cpu: number; memMb: number; memPct: number }[]> };
    const pts = data.metrics?.[id] ?? [];
    setSeries({
      cpu: { label: "CPU utilization", color: "#0972d3", points: pts.map((p) => ({ t: p.t, v: p.cpu })) },
      mem: { label: "Memory used", color: "#8456ce", points: pts.map((p) => ({ t: p.t, v: p.memMb })) },
    });
  }, [id, minutes]);
  useEffect(() => {
    // Fetch on mount and every minute; setState happens after the request resolves.
    const first = setTimeout(load, 0);
    const t = setInterval(load, 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load]);

  return (
    <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-bold">CloudWatch metrics</h2>
        <div className="ml-auto flex overflow-hidden rounded-lg border border-[#8c8c94] text-sm">
          {[[30, "30m"], [180, "3h"], [720, "12h"], [1440, "1d"]].map(([m, l]) => (
            <button key={m} onClick={() => setMinutes(Number(m))} className={`px-3 py-1 ${minutes === m ? "bg-[#0f141a] font-bold text-white" : "hover:bg-[#f3f3f7]"}`}>{l}</button>
          ))}
        </div>
      </div>
      {simulated ? (
        <p className="mt-4 text-sm text-muted">Simulation mode: there&apos;s no running database to measure.</p>
      ) : (
        <div className="mt-4 grid gap-6 lg:grid-cols-2">
          <div>
            <h3 className="mb-2 text-sm font-bold">CPU utilization (%)</h3>
            {series && <LineChart series={[series.cpu]} unit="%" max={100} />}
          </div>
          <div>
            <h3 className="mb-2 text-sm font-bold">Memory used (MiB)</h3>
            {series && <LineChart series={[series.mem]} />}
          </div>
        </div>
      )}
      <p className="mt-3 text-xs text-muted">More views in <Link href="/console/cloudwatch/database-insights" className="text-link underline">CloudWatch Database Insights</Link>.</p>
    </section>
  );
}
