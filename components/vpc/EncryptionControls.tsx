"use client";

import { InfoLink } from "@/components/console/InfoLink";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { FilterBar } from "./VpcDetails";
import { RefreshButton, useLastUpdated } from "./VpcList";
import { ErrorAlert, Modal, StatusText, send } from "./ui";
import { btn, btnPrimary, field } from "./styles";

export type EncryptionRow = { id: string; name: string; vpcId: string; vpcName: string; mode: string; state: string; exclusions: string };

export function EncryptionControls({
  controls,
  vpcs,
}: {
  controls: EncryptionRow[];
  vpcs: { id: string; name: string; hasControl: boolean }[];
}) {
  const [how, setHow] = useState(false);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const updated = useLastUpdated();
  const rows = controls.filter((c) => [c.name, c.id, c.vpcId, c.vpcName, c.mode].join(" ").toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="space-y-4 px-4 pt-2 sm:px-6">
      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <button onClick={() => setHow((h) => !h)} aria-expanded={how} className="flex items-center gap-1.5 text-lg font-bold">
          {how ? <ChevronDown size={18} /> : <ChevronRight size={18} />} How it works
        </button>
        {how && (
          <ol className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
            {[
              ["Create an encryption control", "Attach a control to a VPC to audit how traffic inside it is encrypted."],
              ["Monitor", "Monitor mode reports unencrypted traffic without blocking anything."],
              ["Enforce", "Enforce mode only allows resources that encrypt traffic in transit."],
            ].map(([t, d], i) => (
              <li key={t} className="rounded-xl border border-line p-3">
                <p className="font-bold">{i + 1}. {t}</p>
                <p className="mt-1 text-[#414d5c]">{d}</p>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <h2 className="text-lg font-bold">
            VPC encryption controls <span className="font-normal text-muted">({rows.length})</span>
            <InfoLink topic="vpc-encryption-controls" />
          </h2>
          <div className="ml-auto flex items-center gap-2">
            <span className="text-right text-xs leading-tight text-muted">Last updated<br />{updated.label}</span>
            <RefreshButton onRefresh={updated.touch} />
            <button className={btnPrimary} onClick={() => setCreating(true)}>Create encryption control</button>
          </div>
        </div>
        <div className="mt-3">
          <FilterBar value={query} onChange={setQuery} placeholder="Filter encryption controls" />
        </div>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[800px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                {["Name", "Encryption control ID", "VPC ID", "Mode", "State", "Exclusions"].map((h) => (
                  <th key={h} className="px-3 py-2 font-bold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} className="border-b border-line">
                  <td className="px-3 py-2">{c.name || "–"}</td>
                  <td className="px-3">{c.id}</td>
                  <td className="px-3">{c.vpcId}{c.vpcName && <span className="text-muted"> / {c.vpcName}</span>}</td>
                  <td className="px-3">{c.mode[0].toUpperCase() + c.mode.slice(1)}</td>
                  <td className="px-3"><StatusText state={c.state} /></td>
                  <td className="px-3">{c.exclusions}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length === 0 && (
            <div className="py-8 text-center text-sm">
              <p className="font-bold">No encryption controls</p>
              <p className="text-muted">You don&apos;t have any VPC encryption controls in this Region.</p>
              <button className={`${btn} mt-3`} onClick={() => setCreating(true)}>Create encryption control</button>
            </div>
          )}
        </div>
      </section>
      {creating && <CreateModal vpcs={vpcs} onClose={() => setCreating(false)} />}
    </div>
  );
}

function CreateModal({ vpcs, onClose }: { vpcs: { id: string; name: string; hasControl: boolean }[]; onClose: () => void }) {
  const router = useRouter();
  const open = vpcs.filter((v) => !v.hasControl);
  const [vpcId, setVpcId] = useState(open[0]?.id ?? "");
  const [mode, setMode] = useState<"monitor" | "enforce">("monitor");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  async function create() {
    const res = await send("/api/vpc/encryption-controls", "POST", { vpcId, mode, name });
    if (!res.ok) return setError(res.error ?? "Couldn't create the encryption control.");
    router.refresh();
    onClose();
  }
  return (
    <Modal
      title="Create encryption control"
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={!vpcId} onClick={create}>Create encryption control</button>
        </>
      }
    >
      <ErrorAlert message={error} />
      {open.length === 0 && <p className="mb-3 text-sm text-muted">Every VPC in this Region already has an encryption control. Create a VPC first.</p>}
      <label className="block text-sm font-bold">
        Name <span className="font-normal italic text-muted">- optional</span>
        <input className={`${field} mt-1 font-normal`} value={name} onChange={(e) => setName(e.target.value)} placeholder="my-encryption-control" />
      </label>
      <label className="mt-4 block text-sm font-bold">
        VPC
        <select className={`${field} mt-1 font-normal`} value={vpcId} onChange={(e) => setVpcId(e.target.value)}>
          {open.map((v) => (
            <option key={v.id} value={v.id}>{v.name ? `${v.id} (${v.name})` : v.id}</option>
          ))}
        </select>
      </label>
      <fieldset className="mt-4">
        <legend className="text-sm font-bold">Mode</legend>
        {(["monitor", "enforce"] as const).map((m) => (
          <label key={m} className="mt-1 flex items-start gap-2 text-sm">
            <input type="radio" className="mt-1" checked={mode === m} onChange={() => setMode(m)} />
            <span>
              <b>{m === "monitor" ? "Monitor" : "Enforce"}</b>
              <span className="block text-muted">
                {m === "monitor" ? "Report the encryption status of traffic." : "Allow only encrypted traffic in this VPC."}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
    </Modal>
  );
}
