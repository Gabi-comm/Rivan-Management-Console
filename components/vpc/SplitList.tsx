"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Settings } from "lucide-react";
import { FilterBar } from "./VpcDetails";
import { RefreshButton, useLastUpdated } from "./VpcList";
import { btn, btnPrimary } from "./styles";

export type Column<T> = [string, (t: T) => ReactNode];

/**
 * Console list with multi-select, filter, Copy ARNs, Actions and a split-pane
 * details view for the selected row (Subnets, Route tables…).
 */
export function SplitList<T extends { id: string; name: string; arn: string }>({
  title,
  noun,
  items,
  columns,
  search,
  actions,
  createHref,
  createLabel,
  pane,
  initialId,
  filterNote,
}: {
  title: string;
  noun: string; // "subnet"
  items: T[];
  columns: Column<T>[];
  search: (t: T) => string;
  actions: (selected: T[], clear: () => void) => ReactNode;
  createHref: string;
  createLabel: string;
  pane: (t: T) => ReactNode;
  initialId?: string;
  filterNote?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>(initialId && items.some((i) => i.id === initialId) ? [initialId] : []);
  const [open, setOpen] = useState(true);
  const [copied, setCopied] = useState(false);
  const updated = useLastUpdated();

  const rows = items.filter((t) => search(t).toLowerCase().includes(query.toLowerCase()));
  const chosen = items.filter((t) => selected.includes(t.id));
  const allOn = rows.length > 0 && rows.every((r) => selected.includes(r.id));
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  function copyArns() {
    navigator.clipboard?.writeText((chosen.length ? chosen : rows).map((t) => t.arn).join("\n")).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div>
      <div className="px-4 pt-3 sm:px-6">
        <div className="flex flex-wrap items-start gap-3">
          <h1 className="text-2xl font-bold">
            {title} <span className="font-normal text-muted">({chosen.length}/{rows.length})</span>
            <InfoLink title={title} />
          </h1>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="text-right text-xs leading-tight text-muted">
              Last updated
              <br />
              {updated.label}
            </span>
            <RefreshButton onRefresh={updated.touch} />
            <button className={btn} onClick={copyArns} disabled={!rows.length}>
              {copied ? "Copied" : "Copy ARNs"}
            </button>
            {actions(chosen, () => setSelected([]))}
            <Link href={createHref} className={btnPrimary}>
              {createLabel}
            </Link>
          </div>
        </div>
        {filterNote}
        <div className="mt-3">
          <FilterBar value={query} onChange={setQuery} placeholder={`Find ${noun}s by attribute or tag`} />
        </div>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[1300px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="w-10 py-2 pl-3">
                  <input
                    type="checkbox"
                    aria-label={`Select all ${noun}s`}
                    checked={allOn}
                    ref={(el) => {
                      if (el) el.indeterminate = !allOn && chosen.length > 0;
                    }}
                    onChange={() => setSelected(allOn ? [] : rows.map((r) => r.id))}
                  />
                </th>
                {columns.map(([h]) => (
                  <th key={h} className="whitespace-nowrap border-l border-line px-3 py-2 font-bold first:border-0">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => {
                const on = selected.includes(t.id);
                return (
                  <tr
                    key={t.id}
                    onClick={() => {
                      setSelected(on && selected.length === 1 ? [] : [t.id]);
                      setOpen(true);
                    }}
                    className={`cursor-pointer border-b border-line ${on ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link" : "hover:bg-[#f9f9fa]"}`}
                  >
                    <td className="py-2 pl-3">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => toggle(t.id)}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`Select ${t.id}`}
                      />
                    </td>
                    {columns.map(([h, cell]) => (
                      <td key={h} className="max-w-[260px] truncate whitespace-nowrap px-3 py-2">
                        {cell(t)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length === 0 && (
            <div className="py-8 text-center text-sm">
              <p className="font-bold">No {noun}s found in this Region</p>
              {!query && (
                <Link href={createHref} className={`${btn} mt-3`}>
                  {createLabel}
                </Link>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="mt-6 border-t border-[#c6c6cd] bg-console px-4 pb-6 pt-4 sm:px-6">
        {chosen.length === 1 ? (
          <>
            <div className="flex items-center gap-3">
              <h2 className="min-w-0 truncate text-lg font-bold">
                {chosen[0].id}
                {chosen[0].name && ` / ${chosen[0].name}`}
              </h2>
              <Settings size={17} className="ml-auto shrink-0" aria-hidden />
              <button onClick={() => setOpen((o) => !o)} aria-label={open ? "Collapse details" : "Expand details"} aria-expanded={open}>
                {open ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
              </button>
            </div>
            {open && (
              <div className="mt-3" key={chosen[0].id}>
                {pane(chosen[0])}
              </div>
            )}
          </>
        ) : (
          <p className="py-6 text-center text-lg font-bold text-[#414d5c]">
            {chosen.length > 1 ? `${chosen.length} ${noun}s selected` : `Select a ${noun} above`}
          </p>
        )}
      </div>
    </div>
  );
}

/** Dropdown "Actions" menu with optional section headings. */
export function ActionsMenu({
  items,
}: {
  items: ({ label: string; onClick?: () => void; href?: string; disabled?: boolean } | { heading: string } | "divider")[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <button className={btn} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        Actions {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-72 rounded-lg border border-line bg-white py-1 shadow-lg" role="menu">
          {items.map((it, i) => {
            if (it === "divider") return <div key={i} className="my-1 border-t border-line" />;
            if ("heading" in it) return <p key={i} className="px-4 pb-1 pt-2 text-sm font-bold">{it.heading}</p>;
            const cls = "block w-full px-4 py-1.5 text-left text-sm hover:bg-[#f3f3f7] disabled:text-[#b4b4bb] disabled:hover:bg-white";
            return it.href && !it.disabled ? (
              <Link key={i} href={it.href} className={cls} role="menuitem" onClick={() => setOpen(false)}>
                {it.label}
              </Link>
            ) : (
              <button
                key={i}
                role="menuitem"
                disabled={it.disabled}
                className={cls}
                onClick={() => {
                  setOpen(false);
                  it.onClick?.();
                }}
              >
                {it.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
