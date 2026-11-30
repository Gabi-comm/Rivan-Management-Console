"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ChevronDown, Info, Zap } from "lucide-react";
import { useDismiss } from "@/components/console/useDismiss";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { RefreshButton } from "@/components/vpc/VpcList";
import { ErrorAlert, KeyValue, Modal, StatusText, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";

export type DbRow = {
  id: string;
  identifier: string;
  state: string;
  engine: string;
  az: string;
  region: string;
  size: string;
  recommendations: number;
  cpu: number | null;
  vpcId: string | null;
  deletionProtection: boolean;
  backupRetention: number;
};

const TRANSITIONAL = ["creating", "starting", "stopping", "rebooting", "modifying", "backing-up", "deleting"];

export function CreateDatabaseMenu({ primary = true }: { primary?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false));
  return (
    <div ref={ref} className="relative">
      <button className={primary ? btnPrimary : btn} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        Create database <ChevronDown size={15} />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-72 rounded-lg border border-line bg-white py-1 text-left shadow-lg">
          <Link href="/console/rds/databases/create?mode=standard" className="block px-3 py-2 text-sm hover:bg-[#f3f3f7]">
            <span className="font-semibold">Standard create</span>
            <span className="block text-xs text-muted">Choose every setting yourself.</span>
          </Link>
          <Link href="/console/rds/databases/create?mode=easy" className="block px-3 py-2 text-sm hover:bg-[#f3f3f7]">
            <span className="font-semibold">Easy create</span>
            <span className="block text-xs text-muted">Recommended settings; change them later.</span>
          </Link>
        </div>
      )}
    </div>
  );
}

export function DatabaseList({ rows, simulated }: { rows: DbRow[]; simulated: boolean }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [grouped, setGrouped] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [dialog, setDialog] = useState<"stop" | "reboot" | "delete" | "snapshot" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const menuRef = useDismiss<HTMLDivElement>(menu, () => setMenu(false));
  const selected = rows.find((r) => r.id === selectedId) ?? null;
  const visible = rows.filter((r) => [r.identifier, r.engine, r.state, r.az].join(" ").toLowerCase().includes(query.toLowerCase()));

  // Keep statuses moving while something is starting, stopping or being created.
  const busy = rows.some((r) => TRANSITIONAL.includes(r.state));
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [busy, router]);

  async function start() {
    setMenu(false);
    const res = await send(`/api/rds/instances/${selected!.id}`, "POST", { action: "start" });
    setNotice(res.ok ? `Starting ${selected!.identifier}.` : res.error ?? "Couldn't start it.");
    router.refresh();
  }

  const item = (label: string, onClick: () => void, enabled: boolean) => (
    <button
      disabled={!enabled}
      onClick={onClick}
      className="block w-full px-3 py-1.5 text-left text-sm hover:bg-[#f3f3f7] disabled:text-[#8c8c94] disabled:hover:bg-white"
    >
      {label}
    </button>
  );

  return (
    <div className="px-4 pb-10 pt-4 sm:px-6">
      {simulated && (
        <div role="status" className="mb-4 flex gap-3 rounded-lg border-l-4 border-[#ed7100] bg-[#fffaf5] px-4 py-3 text-sm">
          <Info size={17} className="mt-0.5 shrink-0 text-[#ed7100]" />
          <p>
            <b>Simulation mode.</b> The RDS agent isn&apos;t configured on this server (no <code>RDS_AGENT_URL</code>), so databases
            are recorded but not started. On the Rivan VM, Docker Compose runs the agent and every DB instance is a real database.
          </p>
        </div>
      )}
      {notice && (
        <div role="status" className="mb-4 rounded-lg border-l-4 border-link bg-[#f0f7ff] px-4 py-3 text-sm">{notice}</div>
      )}
      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-bold">
            Databases <span className="font-normal text-muted">({rows.length})</span>
          </h1>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <label className="mr-1 inline-flex cursor-pointer items-center gap-2 text-sm font-semibold">
              <button
                type="button"
                role="switch"
                aria-checked={grouped}
                onClick={() => setGrouped((g) => !g)}
                className={`relative h-4 w-7 rounded-full transition ${grouped ? "bg-link" : "bg-[#414d5c]"}`}
              >
                <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${grouped ? "left-3.5" : "left-0.5"}`} />
              </button>
              Group resources
            </label>
            <span className={`${btn} px-2 py-1.5`} title="Rivan RDS runs DB instances; there are no clusters to group." aria-hidden>
              <Zap size={15} />
            </span>
            <RefreshButton />
            {selected ? (
              <Link href={`/console/rds/databases/${selected.id}/modify`} className={btn}>Modify</Link>
            ) : (
              <button className={btn} disabled>Modify</button>
            )}
            <div ref={menuRef} className="relative">
              <button className={btn} onClick={() => setMenu((m) => !m)} disabled={!selected} aria-expanded={menu}>
                Actions <ChevronDown size={15} />
              </button>
              {menu && selected && (
                <div className="absolute right-0 z-30 mt-1 w-56 rounded-lg border border-line bg-white py-1 shadow-lg">
                  {item("Stop temporarily", () => { setMenu(false); setDialog("stop"); }, ["available", "incompatible-parameters"].includes(selected.state))}
                  {item("Start", start, selected.state === "stopped")}
                  {item("Reboot", () => { setMenu(false); setDialog("reboot"); }, ["available", "incompatible-parameters"].includes(selected.state))}
                  {item("Take snapshot", () => { setMenu(false); setDialog("snapshot"); }, selected.state === "available")}
                  <div className="my-1 border-t border-line" />
                  {item("Delete", () => { setMenu(false); setDialog("delete"); }, !["creating", "modifying", "backing-up"].includes(selected.state))}
                </div>
              )}
            </div>
            <CreateDatabaseMenu />
          </div>
        </div>
        <div className="mt-3">
          <FilterBar value={query} onChange={setQuery} placeholder="Filter by databases" />
        </div>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[1100px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="w-10" aria-label="Select" />
                {["DB identifier", "Status", "Role", "Engine", "Region & AZ", "Size", "Recommendations", "CPU"].map((c) => (
                  <th key={c} className="whitespace-nowrap px-3 py-2 font-bold">{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => {
                const on = r.id === selectedId;
                return (
                  <tr
                    key={r.id}
                    onClick={() => setSelectedId(on ? null : r.id)}
                    className={`cursor-pointer border-b border-line ${on ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link" : "hover:bg-[#f9f9fa]"}`}
                  >
                    <td className="pl-3">
                      <input type="radio" checked={on} onChange={() => setSelectedId(r.id)} onClick={(e) => e.stopPropagation()} aria-label={`Select ${r.identifier}`} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <Link href={`/console/rds/databases/${r.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-link hover:underline">
                        {r.identifier}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2"><DbStatus state={r.state} /></td>
                    <td className="whitespace-nowrap px-3 py-2">Instance</td>
                    <td className="whitespace-nowrap px-3 py-2">{r.engine}</td>
                    <td className="whitespace-nowrap px-3 py-2">{r.az}</td>
                    <td className="whitespace-nowrap px-3 py-2">{r.size}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {r.recommendations ? (
                        <Link href="/console/rds/recommendations" onClick={(e) => e.stopPropagation()} className="text-link underline">
                          {r.recommendations} {r.recommendations === 1 ? "suggestion" : "suggestions"}
                        </Link>
                      ) : "–"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {r.cpu === null ? "–" : (
                        <span className="inline-flex items-center gap-2">
                          <span className="h-2 w-16 overflow-hidden rounded-full bg-[#e9ebed]">
                            <span className={`block h-full ${r.cpu > 80 ? "bg-[#db0000]" : "bg-link"}`} style={{ width: `${Math.max(2, r.cpu)}%` }} />
                          </span>
                          {r.cpu.toFixed(1)}%
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length === 0 && (
            <div className="flex flex-col items-center py-10 text-center text-sm">
              <EmptyArt />
              <p className="mt-4 font-bold">No resources</p>
              <p className="mt-1 text-[#414d5c]">No resources to display</p>
              <div className="mt-3"><CreateDatabaseMenu primary={false} /></div>
            </div>
          )}
          {rows.length > 0 && visible.length === 0 && <p className="py-8 text-center text-sm font-bold">No matches</p>}
        </div>
      </section>

      {selected && dialog && (
        <DbActionDialog
          row={selected}
          kind={dialog}
          onClose={() => setDialog(null)}
          onDone={(msg) => {
            setDialog(null);
            setNotice(msg);
            if (dialog === "delete") setSelectedId(null);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

export function DbStatus({ state }: { state: string }) {
  const label = state.replace(/-/g, " ");
  if (state === "failed" || state === "incompatible-parameters") {
    return <span className="font-semibold text-[#db0000]">{label.charAt(0).toUpperCase() + label.slice(1)}</span>;
  }
  if (TRANSITIONAL.includes(state)) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[#0972d3]">
        <span className="h-3 w-3 animate-spin rounded-full border-2 border-link border-t-transparent" aria-hidden />
        {label.charAt(0).toUpperCase() + label.slice(1)}
      </span>
    );
  }
  return <StatusText state={state} />;
}

function EmptyArt() {
  return (
    <svg width="220" height="140" viewBox="0 0 220 140" aria-hidden>
      <ellipse cx="110" cy="70" rx="95" ry="58" fill="#d1f1ff" />
      <g fill="#fff" stroke="#0f141a" strokeWidth="3">
        <ellipse cx="110" cy="48" rx="34" ry="12" />
        <path d="M76 48v52c0 6.6 15.2 12 34 12s34-5.4 34-12V48" />
        <path d="M76 74c0 6.6 15.2 12 34 12s34-5.4 34-12" fill="none" />
      </g>
      <circle cx="132" cy="96" r="4" fill="#0972d3" />
      <path d="M168 118c4-10 14-12 20-6" stroke="#037f0c" strokeWidth="3" fill="none" />
    </svg>
  );
}

export function DbActionDialog({
  row,
  kind,
  onClose,
  onDone,
}: {
  row: DbRow;
  kind: "stop" | "reboot" | "delete" | "snapshot";
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState("");
  const [finalSnap, setFinalSnap] = useState(true);
  const [snapName, setSnapName] = useState(`${row.identifier}-final-snapshot`);
  const [retain, setRetain] = useState(false);
  const [name, setName] = useState(`${row.identifier}-snapshot-${new Date().toISOString().slice(0, 10)}`);

  async function go() {
    setBusy(true);
    setError(null);
    const res =
      kind === "delete"
        ? await send(`/api/rds/instances/${row.id}`, "DELETE", { finalSnapshotName: finalSnap ? snapName : "", retainBackups: retain })
        : kind === "snapshot"
          ? await send(`/api/rds/instances/${row.id}`, "POST", { action: "snapshot", snapshotName: name })
          : await send(`/api/rds/instances/${row.id}`, "POST", { action: kind });
    setBusy(false);
    if (!res.ok) return setError(res.error ?? "That didn't work.");
    onDone(
      kind === "delete" ? `Deleted ${row.identifier}.`
      : kind === "snapshot" ? `Snapshot ${name} created.`
      : kind === "stop" ? `Stopping ${row.identifier}. It starts again only when you start it.`
      : `Rebooting ${row.identifier}.`,
    );
  }

  const titles = { stop: "Stop DB instance temporarily", reboot: "Reboot DB instance", delete: `Delete ${row.identifier}?`, snapshot: "Take DB snapshot" };
  const blocked = kind === "delete" && (confirm !== "delete me" || row.deletionProtection);
  return (
    <Modal
      title={titles[kind]}
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={busy || blocked} onClick={go}>
            {busy ? "Working…" : kind === "delete" ? "Delete" : kind === "snapshot" ? "Take snapshot" : kind === "stop" ? "Stop temporarily" : "Confirm"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <KeyValue label="DB instance">{row.identifier}</KeyValue>
      {kind === "stop" && <p className="mt-3 text-sm">The database stops accepting connections. You keep paying for storage, not for instance hours, while it&apos;s stopped.</p>}
      {kind === "reboot" && <p className="mt-3 text-sm">The database restarts and is briefly unavailable. Pending parameter group changes are applied.</p>}
      {kind === "snapshot" && (
        <label className="mt-4 block text-sm">
          <span className="font-bold">Snapshot name</span>
          <input className={`${field} mt-1`} value={name} onChange={(e) => setName(e.target.value)} />
          <span className="mt-1 block text-xs text-muted">Takes a full dump of the databases. Large databases take longer.</span>
        </label>
      )}
      {kind === "delete" && (
        <div className="mt-4 space-y-3 text-sm">
          {row.deletionProtection && <ErrorAlert message="Deletion protection is on. Turn it off with Modify first." />}
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={finalSnap} onChange={(e) => setFinalSnap(e.target.checked)} />
            <span>Create final snapshot<span className="block text-xs text-muted">Keeps a copy of the data you can restore later.</span></span>
          </label>
          {finalSnap && <input className={field} value={snapName} onChange={(e) => setSnapName(e.target.value)} aria-label="Final snapshot name" />}
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={retain} onChange={(e) => setRetain(e.target.checked)} />
            <span>Retain automated backups<span className="block text-xs text-muted">System snapshots stay until their retention period ends.</span></span>
          </label>
          <p>To confirm deletion, type <b>delete me</b></p>
          <input className={field} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="delete me" />
        </div>
      )}
    </Modal>
  );
}
