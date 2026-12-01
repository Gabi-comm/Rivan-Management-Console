"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { FilterBar } from "./VpcDetails";
import { RefreshButton } from "./VpcList";
import { KeyValue, Modal } from "./ui";
import { btn, btnPrimary } from "./styles";

export type StaticRow = { id: string; cells: string[]; details?: [string, string][] };

/**
 * A read-only table for tabs that list things the user doesn't create directly here:
 * Rivan managed domain lists, Automated Allowlists, Internet firewalls.
 */
export function StaticTable({
  title,
  description,
  columns,
  rows,
  empty,
  emptyHint,
  emptyLink,
  refresh,
  externalCreate,
}: {
  title: string;
  description?: string;
  columns: string[];
  rows: StaticRow[];
  empty: string;
  emptyHint?: string;
  emptyLink?: { label: string; href: string };
  refresh?: boolean;
  /** A create button for a service this console doesn't run (shown disabled, with why). */
  externalCreate?: { label: string; why: string };
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [viewing, setViewing] = useState(false);
  const visible = rows.filter((r) => [r.id, ...r.cells].join(" ").toLowerCase().includes(query.toLowerCase()));
  const row = rows.find((r) => r.id === selected);

  return (
    <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
      <div className="flex flex-wrap items-start gap-3">
        <div>
          <h2 className="text-xl font-bold">
            {title} <span className="font-normal text-muted">({rows.length})</span>
            <InfoLink title={title} />
          </h2>
          {description && <p className="mt-0.5 text-sm text-[#414d5c]">{description}</p>}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {refresh && <RefreshButton />}
          {externalCreate ? (
            <>
              <button className={btn} disabled>Actions</button>
              <button className={btnPrimary} disabled title={externalCreate.why}>
                {externalCreate.label} <ExternalLink size={14} />
              </button>
            </>
          ) : (
            <button className={btn} disabled={!row} onClick={() => setViewing(true)}>
              View details
            </button>
          )}
        </div>
      </div>
      <div className="mt-3">
        <FilterBar value={query} onChange={setQuery} placeholder="Filter resources" />
      </div>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[700px] text-sm">
          <thead>
            <tr className="border-b border-[#c6c6cd] text-left">
              <th className="w-10" aria-label="Select" />
              {columns.map((c) => (
                <th key={c} className="whitespace-nowrap px-3 py-2 font-bold">{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => {
              const on = r.id === selected;
              return (
                <tr
                  key={r.id}
                  onClick={() => setSelected(on ? null : r.id)}
                  className={`cursor-pointer border-b border-line ${on ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link" : "hover:bg-[#f9f9fa]"}`}
                >
                  <td className="pl-3">
                    <input type="radio" checked={on} onChange={() => setSelected(r.id)} onClick={(e) => e.stopPropagation()} aria-label={`Select ${r.id}`} />
                  </td>
                  {r.cells.map((c, i) => (
                    <td key={i} className="whitespace-nowrap px-3 py-2">{c}</td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
        {visible.length === 0 && (
          <div className="py-8 text-center text-sm">
            <p className="font-bold">{empty}</p>
            {emptyHint && <p className="mt-1 text-[#414d5c]">{emptyHint}</p>}
            {emptyLink && (
              <Link href={emptyLink.href} className={`${btn} mt-3`}>
                {emptyLink.label}
              </Link>
            )}
            {externalCreate && <p className="mt-1 text-xs text-muted">{externalCreate.why}</p>}
          </div>
        )}
      </div>
      {row && viewing && (
        <Modal title={row.cells[0] ?? row.id} onClose={() => setViewing(false)} wide footer={<button className={btn} onClick={() => setViewing(false)}>Close</button>}>
          <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
            <KeyValue label="ID">{row.id}</KeyValue>
            {(row.details ?? []).map(([k, v]) => (
              <KeyValue key={k} label={k}>
                <span className="whitespace-pre-wrap break-words">{v}</span>
              </KeyValue>
            ))}
          </div>
        </Modal>
      )}
    </section>
  );
}
