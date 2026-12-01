"use client";

import { InfoLink } from "@/components/console/InfoLink";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { useDismiss } from "@/components/console/useDismiss";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { RefreshButton } from "@/components/vpc/VpcList";
import { ErrorAlert, KeyValue, Modal, Tabs, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import { RDS_CLASSES } from "@/lib/rds-catalog";

export type BackupRow = {
  instanceId: string;
  instance: string;
  earliest: string;
  latest: string;
  engine: string;
  zone: string;
  retention: number;
  retained: boolean;
  count: number;
};

export function AutomatedBackups({ current, retained, subnetGroups }: { current: BackupRow[]; retained: BackupRow[]; subnetGroups: { id: string; label: string }[] }) {
  const router = useRouter();
  const [tab, setTab] = useState("current");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const ref = useDismiss<HTMLDivElement>(menu, () => setMenu(false));
  const rows = (tab === "current" ? current : tab === "retained" ? retained : []).filter((r) =>
    [r.instance, r.engine, r.zone].join(" ").toLowerCase().includes(query.toLowerCase()),
  );
  const row = rows.find((r) => r.instanceId === selected) ?? null;
  const title = tab === "current" ? "Current Region backups" : tab === "replicated" ? "Replicated backups" : "Retained backups";

  return (
    <div className="space-y-4 px-4 pb-10 pt-4 sm:px-6">
      <h1 className="text-2xl font-bold">Automated Backups</h1>
      <Tabs tabs={[{ id: "current", label: "Current Region" }, { id: "replicated", label: "Replicated" }, { id: "retained", label: "Retained" }]} active={tab} onChange={(t) => { setTab(t); setSelected(null); }} />
      {notice && <div role="status" className="rounded-lg border-l-4 border-link bg-[#f0f7ff] px-4 py-3 text-sm">{notice}</div>}
      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <h2 className="text-xl font-bold">{title} <span className="font-normal text-muted">({rows.length})</span> <InfoLink topic="automated-backups" /></h2>
          <div className="ml-auto flex gap-2">
            <RefreshButton />
            <div ref={ref} className="relative">
              <button className={btn} disabled={!row} onClick={() => setMenu((m) => !m)} aria-expanded={menu}>Actions <ChevronDown size={15} /></button>
              {menu && row && (
                <div className="absolute right-0 z-30 mt-1 w-60 rounded-lg border border-line bg-white py-1 shadow-lg">
                  <button className="block w-full px-3 py-1.5 text-left text-sm hover:bg-[#f3f3f7]" onClick={() => { setMenu(false); setRestoring(true); }}>
                    Restore to point in time
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="mt-3"><FilterBar value={query} onChange={setQuery} placeholder={`Filter by ${title.toLowerCase()}`} /></div>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[900px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="w-10" aria-label="Select" />
                {["DB instance or cluster", "Earliest restorable time", "Latest restorable time", "Engine", "Zone", "Backups kept", "Encrypted"].map((c) => (
                  <th key={c} className="whitespace-nowrap px-3 py-2 font-bold">{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const on = r.instanceId === selected;
                return (
                  <tr key={r.instanceId} onClick={() => setSelected(on ? null : r.instanceId)} className={`cursor-pointer border-b border-line ${on ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link" : "hover:bg-[#f9f9fa]"}`}>
                    <td className="pl-3"><input type="radio" checked={on} onChange={() => setSelected(r.instanceId)} aria-label={`Select ${r.instance}`} /></td>
                    <td className="px-3 py-2">{r.instance}</td>
                    <td className="whitespace-nowrap px-3 py-2">{r.earliest}</td>
                    <td className="whitespace-nowrap px-3 py-2">{r.latest}</td>
                    <td className="whitespace-nowrap px-3 py-2">{r.engine}</td>
                    <td className="px-3 py-2">{r.zone}</td>
                    <td className="px-3 py-2">{r.count} (retention {r.retention} days)</td>
                    <td className="px-3 py-2">Yes</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length === 0 && (
            <p className="py-6 text-center text-sm">
              {tab === "replicated" ? "Cross-Region backup replication isn't available in this lab." : `No ${title.toLowerCase()} found`}
            </p>
          )}
        </div>
      </section>
      {row && restoring && (
        <RestoreDialog row={row} subnetGroups={subnetGroups} onClose={() => setRestoring(false)} onDone={(msg) => { setRestoring(false); setNotice(msg); router.refresh(); }} />
      )}
    </div>
  );
}

function RestoreDialog({ row, subnetGroups, onClose, onDone }: { row: BackupRow; subnetGroups: { id: string; label: string }[]; onClose: () => void; onDone: (m: string) => void }) {
  const [identifier, setIdentifier] = useState(`${row.instance}-restored`);
  const [instanceClass, setClass] = useState("db.t3.micro");
  const [password, setPassword] = useState("");
  const [subnetGroupId, setSng] = useState(subnetGroups[0]?.id ?? "");
  const [isPublic, setPublic] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    const res = await send(`/api/rds/instances/${row.instanceId}`, "POST", { action: "restore-latest", identifier, instanceClass, password, subnetGroupId, public: isPublic });
    setBusy(false);
    if (!res.ok) return setError(res.error ?? "Couldn't restore.");
    onDone(`Restoring ${row.instance} to ${identifier}. It appears in Databases.`);
  }
  return (
    <Modal title="Restore to point in time" onClose={onClose} footer={<><button className={btn} onClick={onClose}>Cancel</button><button className={btnPrimary} disabled={busy} onClick={go}>{busy ? "Restoring…" : "Restore"}</button></>}>
      <ErrorAlert message={error} />
      <KeyValue label="Source">{row.instance}</KeyValue>
      <KeyValue label="Restore time">Latest restorable time ({row.latest})</KeyValue>
      <div className="mt-4 space-y-3 text-sm">
        <label className="block"><span className="font-bold">New DB instance identifier</span><input className={`${field} mt-1`} value={identifier} onChange={(e) => setIdentifier(e.target.value)} /></label>
        <label className="block"><span className="font-bold">DB instance class</span>
          <select className={`${field} mt-1`} value={instanceClass} onChange={(e) => setClass(e.target.value)}>{RDS_CLASSES.map((c) => <option key={c.id} value={c.id}>{c.id}</option>)}</select>
        </label>
        <label className="block"><span className="font-bold">Master password</span><span className="block text-xs text-muted">The restored instance keeps the master username. Set its password.</span>
          <input type="password" className={`${field} mt-1`} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </label>
        <label className="block"><span className="font-bold">DB subnet group</span>
          <select className={`${field} mt-1`} value={subnetGroupId} onChange={(e) => setSng(e.target.value)}>{subnetGroups.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
        </label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={isPublic} onChange={(e) => setPublic(e.target.checked)} /> Publicly accessible</label>
      </div>
    </Modal>
  );
}
