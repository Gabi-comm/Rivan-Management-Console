"use client";

import { InfoLink } from "@/components/console/InfoLink";
import { useState, type ReactNode } from "react";
import { FilterBar } from "./VpcDetails";
import { RefreshButton, useLastUpdated } from "./VpcList";

export type TableRow = { id: string; search: string; cells: ReactNode[] };

/** Read-only console table: filter, single select, refresh. */
export function ResourceTable({
  title,
  columns,
  rows,
  noun,
  note,
}: {
  title: string;
  columns: string[];
  rows: TableRow[];
  noun: string;
  note?: string;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const updated = useLastUpdated();
  const visible = rows.filter((r) => r.search.toLowerCase().includes(query.toLowerCase()));

  return (
    <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
      <div className="flex flex-wrap items-start gap-3">
        <h2 className="text-xl font-bold">
          {title} <span className="font-normal text-muted">({selected ? 1 : 0}/{visible.length})</span>
          <InfoLink title={title} />
        </h2>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-right text-xs leading-tight text-muted">
            Last updated
            <br />
            {updated.label}
          </span>
          <RefreshButton onRefresh={updated.touch} />
        </div>
      </div>
      {note && <p className="mt-1 text-sm text-[#414d5c]">{note}</p>}
      <div className="mt-3">
        <FilterBar value={query} onChange={setQuery} placeholder={`Filter ${noun}`} />
      </div>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[900px] text-sm">
          <thead>
            <tr className="border-b border-[#c6c6cd] text-left">
              <th className="w-10" aria-label="Select" />
              {columns.map((c) => (
                <th key={c} className="whitespace-nowrap px-3 py-2 font-bold">
                  {c}
                </th>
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
                    <input
                      type="radio"
                      checked={on}
                      onChange={() => setSelected(r.id)}
                      onClick={(e) => e.stopPropagation()}
                      aria-label={`Select ${r.id}`}
                    />
                  </td>
                  {r.cells.map((c, i) => (
                    <td key={i} className="whitespace-nowrap px-3 py-2">
                      {c}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
        {visible.length === 0 && (
          <p className="py-8 text-center text-sm font-bold">No {noun} found in this Region</p>
        )}
      </div>
    </section>
  );
}
