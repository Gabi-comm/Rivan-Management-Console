"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { CheckCircle2, ChevronLeft, ChevronRight, Minus, Plus, RefreshCw, Search, X } from "lucide-react";
import { InfoLink } from "@/components/console/InfoLink";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import { Modal, send } from "@/components/vpc/ui";
import type { IamTag, ManagedPolicyView } from "@/lib/iam-types";

export { btn, btnPrimary, field, fieldError };

// ---------- formatting ----------

export const fmtDate = (ms: number | null | undefined) =>
  ms
    ? new Date(ms).toLocaleString("en-US", { month: "long", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short" })
    : "-";

export function ago(ms: number | null | undefined) {
  if (!ms) return "-";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return "Now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

export const policyNameFromArn = (arn: string) => arn.split("/").pop() ?? arn;
export const policyHref = (arn: string) => `/console/iam/policies/details?arn=${encodeURIComponent(arn)}`;

// ---------- data loading ----------

export function useJson<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!url) return;
    let live = true;
    fetch(url, { cache: "no-store" })
      .then(async (res) => {
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || `Request failed (${res.status})`);
        if (!live) return;
        setData(j as T);
        setError(null);
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : "Request failed"))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [url, tick]);
  const reload = useCallback(() => {
    setLoading(true);
    setTick((t) => t + 1);
  }, []);
  return { data, error, loading, reload, setData };
}

/** PATCH/POST/DELETE wrapper that returns the error message, if any. */
export async function mutate(url: string, method: string, body?: unknown): Promise<string | null> {
  const r = await send(url, method, body);
  return r.ok ? null : String(r.error ?? "Request failed.");
}

// ---------- layout ----------

export function PageHeader({ title, topic, count, actions, description }: { title: ReactNode; topic?: string; count?: number; actions?: ReactNode; description?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start gap-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold">
          {title}
          {count !== undefined && <span className="font-normal text-muted"> ({count})</span>}
          {topic && <InfoLink topic={topic} />}
        </h1>
        {description && <p className="mt-1 max-w-4xl text-sm text-[#414d5c]">{description}</p>}
      </div>
      {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Page({ children, crumbs }: { children: ReactNode; crumbs: { label: string; href?: string }[] }) {
  return (
    <div className="mx-auto max-w-[1500px] px-4 pb-16 sm:px-6">
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 py-3 text-sm">
        {[{ label: "IAM", href: "/console/iam" }, ...crumbs].map((c, i, all) => (
          <span key={i} className="flex items-center gap-2">
            {i > 0 && <ChevronRight size={14} className="text-black/40" />}
            {c.href && i < all.length - 1 ? (
              <Link href={c.href} className="text-link hover:underline">
                {c.label}
              </Link>
            ) : (
              <span className="text-[#414d5c]">{c.label}</span>
            )}
          </span>
        ))}
      </nav>
      {children}
    </div>
  );
}

export function Card({ title, topic, actions, children, description, className = "" }: { title?: ReactNode; topic?: string; actions?: ReactNode; children: ReactNode; description?: ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-line bg-white shadow-sm ${className}`}>
      {(title || actions) && (
        <div className="flex flex-wrap items-start gap-3 px-5 pb-2 pt-4">
          <div className="min-w-0">
            <h2 className="text-lg font-bold">
              {title}
              {topic !== undefined && <InfoLink topic={topic || undefined} title={typeof title === "string" ? title : undefined} />}
            </h2>
            {description && <p className="mt-0.5 text-sm text-[#414d5c]">{description}</p>}
          </div>
          {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className="px-5 pb-5">{children}</div>
    </section>
  );
}

export function Flash({ message, onClose, tone = "success" }: { message: ReactNode; onClose: () => void; tone?: "success" | "error" | "info" }) {
  const style = { success: "border-[#00802f] bg-[#effff1] text-[#00802f]", error: "border-[#db0000] bg-[#fff7f7] text-[#db0000]", info: "border-[#0972d3] bg-[#f0f7ff] text-[#0f141a]" }[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`mb-4 flex items-start gap-2 rounded-lg border-2 px-3 py-2 text-sm ${style}`}>
      {tone === "success" && <CheckCircle2 size={18} className="mt-0.5 shrink-0" />}
      <div className="min-w-0 flex-1 text-[#0f141a]">{message}</div>
      <button onClick={onClose} aria-label="Dismiss" className="rounded p-0.5 hover:bg-black/5">
        <X size={16} />
      </button>
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="py-8 text-center">
      <div className="font-bold">{title}</div>
      {children && <div className="mt-1 text-sm text-[#414d5c]">{children}</div>}
    </div>
  );
}

// ---------- table ----------

export type Column<T> = { header: ReactNode; cell: (row: T) => ReactNode; sort?: (row: T) => string | number; className?: string };

export function DataTable<T>({
  rows,
  columns,
  rowKey,
  select,
  selected = [],
  onSelect,
  search,
  placeholder = "Search",
  pageSize = 10,
  empty,
  toolbar,
  loading,
  onRefresh,
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  select?: "single" | "multi";
  selected?: string[];
  onSelect?: (keys: string[]) => void;
  search?: (row: T, q: string) => boolean;
  placeholder?: string;
  pageSize?: number;
  empty?: ReactNode;
  toolbar?: ReactNode;
  loading?: boolean;
  onRefresh?: () => void;
}) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ i: number; dir: 1 | -1 } | null>(null);
  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    let out = query && search ? rows.filter((r) => search(r, query)) : rows;
    if (sort && columns[sort.i]?.sort) {
      const f = columns[sort.i].sort!;
      out = [...out].sort((a, b) => (f(a) > f(b) ? 1 : f(a) < f(b) ? -1 : 0) * sort.dir);
    }
    return out;
  }, [rows, q, search, sort, columns]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages);
  const visible = filtered.slice((current - 1) * pageSize, current * pageSize);
  const toggle = (k: string) => {
    if (!onSelect) return;
    if (select === "single") onSelect(selected[0] === k ? [] : [k]);
    else onSelect(selected.includes(k) ? selected.filter((x) => x !== k) : [...selected, k]);
  };
  const allOnPage = visible.length > 0 && visible.every((r) => selected.includes(rowKey(r)));

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 pb-3">
        {search && (
          <label className="relative min-w-[200px] max-w-md flex-1">
            <span className="sr-only">{placeholder}</span>
            <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-black/50" />
            <input
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
              placeholder={placeholder}
              className={`${field} pl-8`}
            />
          </label>
        )}
        {toolbar}
        <div className="ml-auto flex items-center gap-2 text-sm">
          {onRefresh && (
            <button type="button" onClick={onRefresh} aria-label="Refresh" className={btn}>
              <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
            </button>
          )}
          <button type="button" aria-label="Previous page" disabled={current <= 1} onClick={() => setPage(current - 1)} className="rounded p-1 disabled:text-black/25">
            <ChevronLeft size={18} />
          </button>
          <span className="min-w-5 text-center font-bold">{current}</span>
          <button type="button" aria-label="Next page" disabled={current >= pages} onClick={() => setPage(current + 1)} className="rounded p-1 disabled:text-black/25">
            <ChevronRight size={18} />
          </button>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead>
            <tr className="border-b border-[#c6c6cd]">
              {select && (
                <th className="w-10 py-2 pl-2">
                  {select === "multi" && (
                    <input
                      type="checkbox"
                      aria-label="Select all on this page"
                      checked={allOnPage}
                      onChange={() =>
                        onSelect?.(allOnPage ? selected.filter((k) => !visible.some((r) => rowKey(r) === k)) : [...new Set([...selected, ...visible.map(rowKey)])])
                      }
                    />
                  )}
                </th>
              )}
              {columns.map((c, i) => (
                <th key={i} className={`py-2 pr-4 font-bold text-[#414d5c] ${c.className ?? ""}`}>
                  {c.sort ? (
                    <button type="button" className="inline-flex items-center gap-1 hover:text-black" onClick={() => setSort(sort?.i === i ? { i, dir: sort.dir === 1 ? -1 : 1 } : { i, dir: 1 })}>
                      {c.header}
                      <span aria-hidden className="text-xs">{sort?.i === i ? (sort.dir === 1 ? "▲" : "▼") : "△"}</span>
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => {
              const k = rowKey(r);
              const on = selected.includes(k);
              return (
                <tr key={k} className={`border-b border-[#ebebf0] ${on ? "bg-[#f0f7ff]" : ""}`}>
                  {select && (
                    <td className="py-2 pl-2 align-top">
                      <input type={select === "single" ? "radio" : "checkbox"} aria-label={`Select ${k}`} checked={on} onChange={() => toggle(k)} />
                    </td>
                  )}
                  {columns.map((c, i) => (
                    <td key={i} className={`py-2 pr-4 align-top ${c.className ?? ""}`}>
                      {c.cell(r)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!visible.length && <div className="py-6 text-center text-sm">{loading ? "Loading…" : empty ?? <Empty title="No resources" />}</div>}
      </div>
    </div>
  );
}

// ---------- tags ----------

export function TagsEditor({ tags, onChange, max = 50 }: { tags: IamTag[]; onChange: (t: IamTag[]) => void; max?: number }) {
  return (
    <div>
      {tags.length === 0 && <p className="text-sm text-[#414d5c]">No tags associated with the resource.</p>}
      <div className="space-y-2">
        {tags.map((t, i) => (
          <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
            <label className="text-sm">
              {i === 0 && <span className="mb-1 block font-bold">Key</span>}
              <input className={field} value={t.key} maxLength={128} onChange={(e) => onChange(tags.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} placeholder="Enter key" />
            </label>
            <label className="text-sm">
              {i === 0 && <span className="mb-1 block font-bold">Value - optional</span>}
              <input className={field} value={t.value} maxLength={256} onChange={(e) => onChange(tags.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} placeholder="Enter value" />
            </label>
            <button type="button" className={btn} onClick={() => onChange(tags.filter((_, j) => j !== i))}>
              Remove
            </button>
          </div>
        ))}
      </div>
      <button type="button" className={`${btn} mt-3`} disabled={tags.length >= max} onClick={() => onChange([...tags, { key: "", value: "" }])}>
        Add new tag
      </button>
      <p className="mt-1 text-xs text-[#414d5c]">You can add up to {max - tags.length} more tags.</p>
    </div>
  );
}

// ---------- JSON ----------

export function JsonBlock({ value, className = "" }: { value: string; className?: string }) {
  const lines = value.split("\n");
  return (
    <pre className={`overflow-auto rounded-lg border border-line bg-[#fbfbfc] py-2 font-mono text-[13px] leading-5 ${className}`}>
      {lines.map((l, i) => (
        <div key={i} className="flex">
          <span className="w-10 shrink-0 select-none pr-3 text-right text-black/40">{i + 1}</span>
          <span className="whitespace-pre">{l}</span>
        </div>
      ))}
    </pre>
  );
}

// ---------- policies ----------

export function usePolicies() {
  return useJson<{ policies: ManagedPolicyView[] }>("/api/iam/policies");
}

export const POLICY_TYPES = ["All types", "AWS managed", "AWS managed - job function", "Customer managed"] as const;

/** Permissions policy table used in the create wizards and "Add permissions". */
export function PolicyPicker({ selected, onChange, max = 10, exclude = [], single }: { selected: string[]; onChange: (arns: string[]) => void; max?: number; exclude?: string[]; single?: boolean }) {
  const { data, loading, reload } = usePolicies();
  const [type, setType] = useState<(typeof POLICY_TYPES)[number]>("All types");
  const [open, setOpen] = useState<string | null>(null);
  const rows = (data?.policies ?? []).filter((p) => !exclude.includes(p.arn) && (type === "All types" || p.type === type));
  return (
    <div>
      <DataTable
        rows={rows}
        rowKey={(p) => p.arn}
        select={single ? "single" : "multi"}
        selected={selected}
        onSelect={(k) => onChange(single ? k : k.slice(0, max))}
        loading={loading}
        onRefresh={reload}
        search={(p, q) => p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q)}
        placeholder="Filter by policy name"
        toolbar={
          <select className={`${field} w-auto`} value={type} onChange={(e) => setType(e.target.value as (typeof POLICY_TYPES)[number])} aria-label="Filter by type">
            {POLICY_TYPES.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        }
        columns={[
          {
            header: "Policy name",
            sort: (p) => p.name.toLowerCase(),
            cell: (p) => (
              <div>
                <button type="button" onClick={() => setOpen(open === p.arn ? null : p.arn)} className="mr-1 inline-flex align-middle text-black/60" aria-label={open === p.arn ? "Hide policy" : "Show policy"}>
                  {open === p.arn ? <Minus size={14} /> : <Plus size={14} />}
                </button>
                <Link href={policyHref(p.arn)} target="_blank" className="text-link hover:underline">
                  {p.name}
                </Link>
                {open === p.arn && <JsonBlock value={p.document} className="mt-2 max-h-72 max-w-[640px]" />}
              </div>
            ),
          },
          { header: "Type", cell: (p) => p.type, sort: (p) => p.type },
          { header: "Attached entities", cell: (p) => p.attachmentCount, sort: (p) => p.attachmentCount },
          { header: "Description", cell: (p) => <span className="line-clamp-2">{p.description || "-"}</span> },
        ]}
      />
      {!single && <p className="mt-2 text-sm text-[#414d5c]">{selected.length} of {max} selected.</p>}
    </div>
  );
}

// ---------- delete ----------

export function ConfirmDelete({
  kind,
  name,
  children,
  onConfirm,
  onClose,
}: {
  kind: string;
  name: string;
  children?: ReactNode;
  onConfirm: () => Promise<string | null>;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal
      title={`Delete ${name}?`}
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>
            Cancel
          </button>
          <button
            className={btnPrimary}
            disabled={typed !== name || busy}
            onClick={async () => {
              setBusy(true);
              const e = await onConfirm();
              setBusy(false);
              if (e) setErr(e);
              else onClose();
            }}
          >
            Delete
          </button>
        </>
      }
    >
      {err && <div role="alert" className="mb-3 rounded-lg border-2 border-[#db0000] bg-[#fff7f7] px-3 py-2 text-sm text-[#db0000]">{err}</div>}
      <div className="space-y-3 text-sm">
        {children ?? <p>Deleting the {kind} {name} can&apos;t be undone. Anything that uses it will lose access.</p>}
        <label className="block">
          To confirm deletion, enter <b>{name}</b> in the text input field.
          <input className={`${field} mt-1`} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={name} />
        </label>
      </div>
    </Modal>
  );
}

/** Three-step / four-step wizard rail like the IAM console's. */
export function Steps({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="space-y-4 text-sm">
      {steps.map((s, i) => (
        <li key={s}>
          <div className="text-xs text-[#414d5c]">Step {i + 1}</div>
          <div className={i === current ? "font-bold" : i < current ? "text-link" : "text-[#8c8c94]"}>{s}</div>
        </li>
      ))}
    </ol>
  );
}
