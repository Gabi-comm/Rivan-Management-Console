"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Search } from "lucide-react";
import { InfoLink } from "@/components/console/InfoLink";
import type { CatalogServiceSummary } from "@/lib/iam-types";
import { field } from "./common";
import { loadServices } from "./PolicyEditor";

type ServiceSummary = { prefix: string; service: string; accessLevel: string; resource: string; condition: string; actions: string[] };
export type Summary = { allow: ServiceSummary[]; deny: ServiceSummary[]; totalServices: number };

export async function fetchSummary(document: string, kind: "identity" | "trust" = "identity", limit?: number) {
  const r = await fetch("/api/iam/policy-tools", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ document, kind, limit }) });
  const j = await r.json().catch(() => ({}));
  return { errors: (j.errors as string[]) ?? [j.error ?? "Validation failed."], summary: (j.summary as Summary | null) ?? null };
}

/** "Permissions defined in this policy": Allow and Deny tables by service, like the IAM console. */
export function PolicySummary({ document, summary: given }: { document?: string; summary?: Summary | null }) {
  const [fetched, setFetched] = useState<{ doc: string; summary: Summary | null } | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    if (given !== undefined || !document) return;
    let live = true;
    fetchSummary(document).then((r) => live && setFetched({ doc: document, summary: r.summary }));
    return () => {
      live = false;
    };
  }, [document, given]);
  const summary = given !== undefined ? given : fetched && fetched.doc === document ? fetched.summary : null;
  if (!summary) return <p className="text-sm text-[#414d5c]">Loading summary…</p>;
  return (
    <div>
      <p className="text-sm text-[#414d5c]">
        Permissions defined in this policy document specify which actions are allowed or denied. To define permissions for an IAM identity (user, user group, or role), attach a policy to it.
        <InfoLink topic="permissions-defined-in-this-policy" />
      </p>
      <label className="relative mt-3 block max-w-md">
        <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-black/50" />
        <input className={`${field} pl-8`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search services" />
      </label>
      <EffectTable effect="Allow" rows={summary.allow} total={summary.totalServices} q={q} />
      {summary.deny.length > 0 && <EffectTable effect="Deny" rows={summary.deny} total={summary.totalServices} q={q} />}
    </div>
  );
}

function EffectTable({ effect, rows, total, q }: { effect: "Allow" | "Deny"; rows: ServiceSummary[]; total: number; q: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const [rest, setRest] = useState(false);
  const [all, setAll] = useState<CatalogServiceSummary[]>([]);
  useEffect(() => {
    if (rest && !all.length) loadServices().then((s) => setAll(s.services));
  }, [rest, all.length]);
  const query = q.trim().toLowerCase();
  const shown = rows.filter((r) => !query || r.service.toLowerCase().includes(query) || r.prefix.includes(query));
  const have = new Set(rows.map((r) => r.prefix));
  const remaining = all.filter((s) => !have.has(s.prefix) && (!query || s.name.toLowerCase().includes(query)));
  return (
    <div className="mt-4">
      <h3 className="font-bold">
        {effect} ({rows.length} of {total} services)
      </h3>
      {effect === "Allow" && rows.length < total && (
        <button type="button" className="mt-1 text-sm text-link hover:underline" onClick={() => setRest(!rest)}>
          {rest ? "Hide" : "Show"} remaining {total - rows.length} services
        </button>
      )}
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead>
            <tr className="border-b border-[#c6c6cd] text-[#414d5c]">
              <th className="py-2 pr-4">Service</th>
              <th className="py-2 pr-4">Access level</th>
              <th className="py-2 pr-4">Resource</th>
              <th className="py-2 pr-4">Request condition</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <SummaryRow key={r.prefix} r={r} open={open === r.prefix} onToggle={() => setOpen(open === r.prefix ? null : r.prefix)} />
            ))}
            {rest &&
              remaining.map((s) => (
                <tr key={s.prefix} className="border-b border-[#ebebf0] text-[#414d5c]">
                  <td className="py-2 pr-4">{s.name.replace(/^(AWS|Amazon) /, "")}</td>
                  <td className="py-2 pr-4">None</td>
                  <td className="py-2 pr-4">-</td>
                  <td className="py-2 pr-4">-</td>
                </tr>
              ))}
          </tbody>
        </table>
        {!shown.length && !rest && <p className="py-4 text-center text-sm text-[#414d5c]">No services {effect === "Allow" ? "allowed" : "denied"}.</p>}
      </div>
    </div>
  );
}

function SummaryRow({ r, open, onToggle }: { r: ServiceSummary; open: boolean; onToggle: () => void }) {
  return (
    <>
      <tr className="border-b border-[#ebebf0] align-top">
        <td className="py-2 pr-4">
          <button type="button" onClick={onToggle} aria-expanded={open} className="inline-flex items-center gap-1 text-link hover:underline">
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            {r.service}
          </button>
        </td>
        <td className="py-2 pr-4">{r.accessLevel}</td>
        <td className="whitespace-pre-line break-all py-2 pr-4">{r.resource}</td>
        <td className="whitespace-pre-line break-all py-2 pr-4">{r.condition}</td>
      </tr>
      {open && (
        <tr className="border-b border-[#ebebf0] bg-[#fbfbfc]">
          <td colSpan={4} className="px-6 py-3">
            <div className="text-xs font-bold text-[#414d5c]">{r.actions.length} actions</div>
            <div className="mt-1 grid gap-x-6 font-mono text-xs sm:grid-cols-2 xl:grid-cols-3">
              {r.actions.slice(0, 600).map((a) => (
                <span key={a}>{r.prefix}:{a}</span>
              ))}
            </div>
            {r.actions.length > 600 && <p className="mt-1 text-xs">…and {r.actions.length - 600} more.</p>}
          </td>
        </tr>
      )}
    </>
  );
}
