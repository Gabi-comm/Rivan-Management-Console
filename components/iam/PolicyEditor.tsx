"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Copy, Info, Plus, Search, Trash2, X } from "lucide-react";
import { InfoLink } from "@/components/console/InfoLink";
import { Modal } from "@/components/vpc/ui";
import { ACCESS_LEVELS, type CatalogService, type CatalogServiceSummary, type ConditionKeyInfo, type ManagedPolicyView } from "@/lib/iam-types";
import { btn, btnPrimary, field } from "./common";
import {
  ANY, OPERATORS, anyInAccount, blockActions, blocksToDoc, docText, docToBlocks, newBlock, policySize, resourceTypesFor, servicesIn,
  templateRe, templateVars, type Block, type ConditionRow,
} from "./policy-model";

// ---------- catalog cache ----------

const svcCache = new Map<string, Promise<CatalogService & { prefix: string }>>();
/** Catalogs that have finished loading, readable synchronously. */
const resolved: Record<string, CatalogService> = {};
/** Prefixes that failed to load (unknown services). */
const failed = new Set<string>();
let listCache: Promise<{ services: CatalogServiceSummary[]; globalConditions: ConditionKeyInfo[] }> | null = null;

export function loadServices() {
  listCache ??= fetch("/api/iam/catalog").then((r) => r.json());
  return listCache;
}
export function loadService(prefix: string) {
  if (!svcCache.has(prefix))
    svcCache.set(
      prefix,
      fetch(`/api/iam/catalog/${encodeURIComponent(prefix)}`).then(async (r) => {
        if (!r.ok) {
          failed.add(prefix);
          throw new Error(`Unknown service ${prefix}`);
        }
        const svc = await r.json();
        resolved[prefix] = svc;
        return svc;
      }),
    );
  return svcCache.get(prefix)!;
}

/** Loads the given services' catalogs; re-renders as each arrives. */
function useCatalogs(prefixes: string[]) {
  const [loaded, setLoaded] = useState(0);
  const key = [...new Set(prefixes)].sort().join(",");
  useEffect(() => {
    let live = true;
    const bump = () => live && setLoaded((t) => t + 1);
    for (const p of key ? key.split(",") : []) if (!resolved[p] && !failed.has(p)) loadService(p).then(bump, bump);
    return () => {
      live = false;
    };
  }, [key]);
  return { catalogs: resolved, loaded };
}

// ---------- editor ----------

/**
 * IAM policy editor: Visual (permission blocks by service, actions grouped by access level,
 * resources, request conditions) and JSON, kept in sync. `value` (the JSON text) is the single
 * source of truth: the visual blocks are re-derived whenever the text changes from outside.
 */
export function PolicyEditor({
  value,
  onChange,
  accountId,
  limit = 6144,
  errors = [],
}: {
  value: string;
  onChange: (text: string) => void;
  accountId: string;
  limit?: number;
  errors?: string[];
}) {
  const [mode, setMode] = useState<"visual" | "json">("visual");
  /** Blocks the visual editor produced, with the text they produced. */
  const [own, setOwn] = useState<{ blocks: Block[]; text: string } | null>(null);
  const needed = servicesIn(value);
  const { catalogs, loaded } = useCatalogs([...needed, ...(own?.blocks ?? []).flatMap((b) => (b.service ? [b.service] : []))]);
  const ready = needed.every((p) => catalogs[p] || failed.has(p));
  const stale = !own || own.text !== value;
  const parsed = useMemo(
    () => (stale && ready ? docToBlocks(value, catalogs, accountId) : null),
    // `catalogs` is filled in place; `loaded` changes whenever it grows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stale, ready, value, accountId, loaded],
  );
  const notice = mode === "visual" && parsed && "error" in parsed ? parsed.error : null;
  const effectiveMode = notice ? "json" : mode;
  const blocks = !stale ? own!.blocks : parsed && "blocks" in parsed ? parsed.blocks : null;

  const commit = useCallback(
    (next: Block[]) => {
      const text = docText(blocksToDoc(next, resolved, accountId));
      setOwn({ blocks: next, text });
      onChange(text);
    },
    [accountId, onChange],
  );

  const switchTo = (m: "visual" | "json") => setMode(m);

  const size = policySize(value);

  return (
    <section className="rounded-2xl border border-line bg-white shadow-sm">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3">
        <h2 className="text-lg font-bold">
          Policy editor <InfoLink topic="specify-permissions" />
        </h2>
        <div role="tablist" className="ml-auto inline-flex overflow-hidden rounded-lg border border-[#424650] text-sm font-bold">
          {(["visual", "json"] as const).map((m) => (
            <button key={m} role="tab" aria-selected={effectiveMode === m} type="button" onClick={() => switchTo(m)} className={`px-4 py-1 ${effectiveMode === m ? "bg-[#0f141a] text-white" : "bg-white hover:bg-[#f3f3f7]"}`}>
              {m === "visual" ? "Visual" : "JSON"}
            </button>
          ))}
        </div>
        {effectiveMode === "json" && <JsonActions value={value} onChange={(t) => onChange(t)} />}
      </div>
      {notice && (
        <div role="status" className="mx-5 mt-4 flex gap-2 rounded-lg border-2 border-[#0972d3] bg-[#f0f7ff] px-3 py-2 text-sm">
          <Info size={18} className="shrink-0 text-[#0972d3]" /> {notice}
        </div>
      )}
      {errors.length > 0 && (
        <div role="alert" className="mx-5 mt-4 rounded-lg border-2 border-[#db0000] bg-[#fff7f7] px-3 py-2 text-sm text-[#db0000]">
          <div className="font-bold">
            {errors.length} error{errors.length === 1 ? "" : "s"} in the policy
          </div>
          <ul className="mt-1 list-disc pl-5">
            {errors.map((e, i) => (
              <li key={i} className="whitespace-pre-wrap">{e}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="p-5">
        {effectiveMode === "json" ? (
          <JsonEditor value={value} onChange={onChange} />
        ) : !blocks ? (
          <p className="py-6 text-center text-sm text-[#414d5c]">Loading the service catalog…</p>
        ) : (
          <div className="space-y-4">
            {blocks.map((b, i) => (
              <PermissionBlock
                key={b.id}
                block={b}
                index={i}
                catalog={b.service ? catalogs[b.service] : undefined}
                accountId={accountId}
                onChange={(nb) => commit(blocks.map((x) => (x.id === b.id ? nb : x)))}
                onRemove={blocks.length > 1 ? () => commit(blocks.filter((x) => x.id !== b.id)) : undefined}
                onDuplicate={() => commit([...blocks.slice(0, i + 1), { ...structuredClone(b), id: newBlock().id, sid: null }, ...blocks.slice(i + 1)])}
              />
            ))}
            <button type="button" className={btn} onClick={() => commit([...blocks, newBlock()])}>
              <Plus size={15} /> Add more permissions
            </button>
          </div>
        )}
        <p className={`mt-3 text-xs ${size > limit ? "font-bold text-[#db0000]" : "text-[#414d5c]"}`}>
          {size.toLocaleString()} of {limit.toLocaleString()} characters (whitespace isn&apos;t counted).
        </p>
      </div>
    </section>
  );
}

// ---------- JSON ----------

function JsonEditor({ value, onChange }: { value: string; onChange: (t: string) => void }) {
  const lines = value.split("\n").length;
  const gutter = useRef<HTMLDivElement>(null);
  return (
    <div className="flex max-h-[560px] min-h-[360px] overflow-hidden rounded-lg border border-[#8c8c94] font-mono text-[13px] leading-5 focus-within:border-link focus-within:ring-1 focus-within:ring-link">
      <div ref={gutter} aria-hidden className="w-12 shrink-0 select-none overflow-hidden bg-[#f3f3f7] py-2 pr-2 text-right text-black/45">
        {Array.from({ length: lines }, (_, i) => (
          <div key={i}>{i + 1}</div>
        ))}
      </div>
      <textarea
        aria-label="Policy JSON"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onScroll={(e) => gutter.current && (gutter.current.scrollTop = e.currentTarget.scrollTop)}
        onKeyDown={(e) => {
          if (e.key !== "Tab") return;
          e.preventDefault();
          const t = e.currentTarget;
          const s = t.selectionStart;
          onChange(`${value.slice(0, s)}    ${value.slice(t.selectionEnd)}`);
          requestAnimationFrame(() => t.setSelectionRange(s + 4, s + 4));
        }}
        className="min-h-[360px] flex-1 resize-none whitespace-pre bg-white px-3 py-2 outline-none"
        wrap="off"
      />
    </div>
  );
}

function JsonActions({ value, onChange }: { value: string; onChange: (t: string) => void }) {
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const tidy = (space: number) => {
    try {
      onChange(JSON.stringify(JSON.parse(value), null, space));
    } catch {
      /* keep the text; validation shows the error */
    }
    setOpen(false);
  };
  return (
    <div className="relative">
      <button type="button" className={btn} aria-expanded={open} onClick={() => setOpen(!open)}>
        Actions <ChevronDown size={15} />
      </button>
      {open && (
        <ul className="absolute right-0 z-20 mt-1 w-60 rounded-lg border border-line bg-white py-1 text-sm shadow-lg">
          <li>
            <button type="button" className="w-full px-3 py-1.5 text-left hover:bg-[#f0f7ff]" onClick={() => (setImporting(true), setOpen(false))}>
              Import policy
            </button>
          </li>
          <li>
            <button type="button" className="w-full px-3 py-1.5 text-left hover:bg-[#f0f7ff]" onClick={() => tidy(4)}>
              Optimize for readability
            </button>
          </li>
          <li>
            <button type="button" className="w-full px-3 py-1.5 text-left hover:bg-[#f0f7ff]" onClick={() => tidy(0)}>
              Optimize for size
            </button>
          </li>
        </ul>
      )}
      {importing && <ImportPolicy current={value} onImport={onChange} onClose={() => setImporting(false)} />}
    </div>
  );
}

function ImportPolicy({ current, onImport, onClose }: { current: string; onImport: (t: string) => void; onClose: () => void }) {
  const [policies, setPolicies] = useState<ManagedPolicyView[]>([]);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/iam/policies").then((r) => r.json()).then((j) => setPolicies(j.policies ?? []));
  }, []);
  const shown = policies.filter((p) => p.name.toLowerCase().includes(q.toLowerCase())).slice(0, 50);
  return (
    <Modal
      title="Import policy"
      wide
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button
            className={btnPrimary}
            disabled={!pick}
            onClick={() => {
              const src = policies.find((p) => p.arn === pick)!;
              let base: { Statement: unknown[] } = { Statement: [] };
              try {
                const parsed = JSON.parse(current);
                base = { ...parsed, Statement: [parsed.Statement].flat().filter((s: { Action?: unknown[] }) => !(Array.isArray(s?.Action) && s.Action.length === 0)) };
              } catch {}
              const add = [JSON.parse(src.document).Statement].flat();
              onImport(JSON.stringify({ Version: "2012-10-17", ...base, Statement: [...base.Statement, ...add] }, null, 4));
              onClose();
            }}
          >
            Import policy
          </button>
        </>
      }
    >
      <p className="mb-3 text-sm text-[#414d5c]">Copy the statements of a managed policy into this policy. You can edit them after importing.</p>
      <input className={field} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter policies" aria-label="Filter policies" />
      <ul className="mt-3 max-h-80 divide-y divide-line overflow-y-auto text-sm">
        {shown.map((p) => (
          <li key={p.arn}>
            <label className="flex cursor-pointer items-start gap-2 py-2">
              <input type="radio" name="import" checked={pick === p.arn} onChange={() => setPick(p.arn)} className="mt-1" />
              <span>
                <span className="font-bold">{p.name}</span> <span className="text-[#414d5c]">· {p.type}</span>
                <span className="block text-xs text-[#414d5c]">{p.description}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

// ---------- visual block ----------

function PermissionBlock({
  block: b,
  index,
  catalog,
  accountId,
  onChange,
  onRemove,
  onDuplicate,
}: {
  block: Block;
  index: number;
  catalog: CatalogService | undefined;
  accountId: string;
  onChange: (b: Block) => void;
  onRemove?: () => void;
  onDuplicate: () => void;
}) {
  const [open, setOpen] = useState(true);
  const [services, setServices] = useState<CatalogServiceSummary[]>([]);
  useEffect(() => {
    loadServices().then((s) => setServices(s.services));
  }, []);
  const name = services.find((s) => s.prefix === b.service)?.name ?? b.service;
  const chosen = blockActions(b, catalog);

  return (
    <div className="rounded-xl border border-[#c6c6cd]">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#ebebf0] px-4 py-2.5">
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="inline-flex items-center gap-1.5 text-left font-bold">
          {open ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
          {b.service ? name : "Select a service"}
        </button>
        {b.service && (
          <span className="text-sm text-[#414d5c]">
            · {b.effect} {b.all ? "all" : chosen.length} action{chosen.length === 1 && !b.all ? "" : "s"}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          <button type="button" onClick={onDuplicate} aria-label={`Duplicate permission block ${index + 1}`} title="Duplicate" className="rounded p-1.5 hover:bg-black/5">
            <Copy size={16} />
          </button>
          {onRemove && (
            <button type="button" onClick={onRemove} aria-label={`Remove permission block ${index + 1}`} title="Remove" className="rounded p-1.5 hover:bg-black/5">
              <Trash2 size={16} />
            </button>
          )}
        </div>
      </div>
      {open && (
        <div className="space-y-5 p-4">
          {!b.service ? (
            <ServicePicker services={services} onPick={(p) => void loadService(p).then(() => onChange({ ...newBlock(), id: b.id, sid: b.sid, effect: b.effect, service: p }))} />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-bold">Service</span>
                <span>{name}</span>
                <button type="button" className="text-link hover:underline" onClick={() => onChange({ ...newBlock(), id: b.id, sid: b.sid, effect: b.effect })}>
                  Change service
                </button>
              </div>
              {!catalog ? <p className="text-sm text-[#414d5c]">Loading actions…</p> : <>
                <ActionsSection b={b} catalog={catalog} onChange={onChange} />
                <ResourcesSection b={b} catalog={catalog} accountId={accountId} onChange={onChange} />
                <ConditionsSection b={b} catalog={catalog} onChange={onChange} />
              </>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const POPULAR = ["s3", "ec2", "iam", "rds", "eks", "sts", "cloudwatch", "logs", "lambda", "dynamodb", "sns", "sqs", "kms", "secretsmanager"];

function ServicePicker({ services, onPick }: { services: CatalogServiceSummary[]; onPick: (p: string) => void }) {
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const list = query
    ? services.filter((s) => s.name.toLowerCase().includes(query) || s.prefix.includes(query))
    : [...POPULAR.map((p) => services.find((s) => s.prefix === p)).filter((s): s is CatalogServiceSummary => !!s)];
  return (
    <div>
      <div className="text-sm font-bold">
        Service <InfoLink variant="dotted" content={{ title: "Service", body: ["Choose the AWS service whose actions this block allows or denies. Each block covers one service; add more permissions for other services."] }} />
      </div>
      <p className="text-sm text-[#414d5c]">Specify what actions can be performed on specific resources in a service.</p>
      <label className="relative mt-2 block max-w-xl">
        <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-black/50" />
        <input autoFocus className={`${field} pl-8`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Choose a service" aria-label="Choose a service" />
      </label>
      <div className="mt-2 text-xs font-bold text-[#414d5c]">{query ? `${list.length} matches` : "Popular services"}</div>
      <ul className="mt-1 grid max-h-72 gap-1 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
        {list.slice(0, 120).map((s) => (
          <li key={s.prefix}>
            <button type="button" onClick={() => onPick(s.prefix)} className="w-full rounded-lg px-2 py-1.5 text-left text-sm hover:bg-[#f0f7ff]">
              <span className="text-link">{s.name}</span> <span className="text-xs text-[#414d5c]">({s.count} actions)</span>
            </button>
          </li>
        ))}
      </ul>
      {!query && <p className="mt-1 text-xs text-[#414d5c]">Search to choose from all {services.length} services.</p>}
    </div>
  );
}

function ActionsSection({ b, catalog, onChange }: { b: Block; catalog: CatalogService; onChange: (b: Block) => void }) {
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [manual, setManual] = useState("");
  const [showManual, setShowManual] = useState(false);
  const f = filter.trim().toLowerCase();
  const byLevel = useMemo(() => ACCESS_LEVELS.map((_, l) => catalog.actions.filter((a) => a.l === l)), [catalog]);
  const selected = new Set(b.actions.map((a) => a.toLowerCase()));
  const isOn = (n: string) => b.all || selected.has(n.toLowerCase());
  const setActions = (names: string[]) => onChange({ ...b, all: false, actions: names });
  const prefix = b.service!;

  return (
    <div>
      <h3 className="font-bold">
        Actions allowed <InfoLink topic="specify-permissions" />
      </h3>
      <p className="text-sm text-[#414d5c]">Specify actions from the service to be allowed.</p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <label className="relative min-w-[220px] max-w-md flex-1">
          <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-black/50" />
          <input className={`${field} pl-8`} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter actions" aria-label="Filter actions" />
        </label>
        <span className="text-sm">
          Manual actions <span className="text-black/40">|</span>{" "}
          <button type="button" className="text-link hover:underline" onClick={() => setShowManual(!showManual)}>
            Add actions
          </button>
        </span>
      </div>
      {showManual && (
        <form
          className="mt-2 flex max-w-xl gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const v = manual.trim().replace(new RegExp(`^${prefix}:`, "i"), "");
            if (!v || !/^[A-Za-z0-9*?]+$/.test(v)) return;
            onChange({ ...b, all: false, manual: [...new Set([...b.manual, v])] });
            setManual("");
          }}
        >
          <span className="self-center font-mono text-sm">{prefix}:</span>
          <input className={field} value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Describe*" aria-label="Action or wildcard" />
          <button className={btn}>Add</button>
        </form>
      )}
      {b.manual.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {b.manual.map((m) => (
            <span key={m} className="inline-flex items-center gap-1 rounded-full border border-[#c6c6cd] px-2 py-0.5 font-mono text-xs">
              {prefix}:{m}
              <button type="button" aria-label={`Remove ${m}`} onClick={() => onChange({ ...b, manual: b.manual.filter((x) => x !== m) })}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-8 gap-y-2 text-sm">
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" checked={b.all} onChange={(e) => onChange({ ...b, all: e.target.checked, actions: [], manual: [] })} />
          All {catalog.name} actions ({prefix}:*)
        </label>
        <fieldset className="inline-flex items-center gap-4">
          <legend className="sr-only">Effect</legend>
          <span className="font-bold">Effect</span>
          {(["Allow", "Deny"] as const).map((e) => (
            <label key={e} className="inline-flex items-center gap-1.5">
              <input type="radio" name={`effect-${b.id}`} checked={b.effect === e} onChange={() => onChange({ ...b, effect: e })} /> {e}
            </label>
          ))}
        </fieldset>
      </div>
      {b.effect === "Deny" && (
        <p className="mt-2 flex items-start gap-2 text-sm text-[#8d6605]">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" /> Deny overrides any Allow for these actions, in this or any other policy.
        </p>
      )}
      <div className="mt-3 flex items-center justify-between border-b border-[#ebebf0] pb-1 text-sm">
        <span className="font-bold">Access level</span>
        <span className="space-x-3">
          <button type="button" className="text-link hover:underline" onClick={() => setExpanded(Object.fromEntries(ACCESS_LEVELS.map((_, i) => [i, true])))}>Expand all</button>
          <button type="button" className="text-link hover:underline" onClick={() => setExpanded({})}>Collapse all</button>
        </span>
      </div>
      <div className="divide-y divide-[#ebebf0]">
        {ACCESS_LEVELS.map((level, l) => {
          const all = byLevel[l];
          if (!all.length) return null;
          const shown = f ? all.filter((a) => a.n.toLowerCase().includes(f)) : all;
          if (f && !shown.length) return null;
          const count = all.filter((a) => isOn(a.n)).length;
          const open = expanded[l] || !!f;
          const allOn = count === all.length;
          return (
            <div key={level} className="py-2">
              <div className="flex items-center gap-2 text-sm">
                <button type="button" aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${level}`} onClick={() => setExpanded({ ...expanded, [l]: !open })}>
                  {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                </button>
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={allOn}
                    ref={(el) => {
                      if (el) el.indeterminate = count > 0 && !allOn;
                    }}
                    onChange={() => {
                      const names = new Set(b.all ? catalog.actions.map((a) => a.n) : b.actions);
                      for (const a of all) if (allOn) names.delete(a.n); else names.add(a.n);
                      setActions([...names]);
                    }}
                  />
                  <span className="font-bold">{level}</span>
                  <span className="text-[#414d5c]">
                    ({count}/{all.length})
                  </span>
                </label>
              </div>
              {open && (
                <div className="mt-2 grid gap-x-6 gap-y-1 pl-7 sm:grid-cols-2 xl:grid-cols-3">
                  <label className="col-span-full inline-flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={allOn} onChange={() => {
                      const names = new Set(b.all ? catalog.actions.map((a) => a.n) : b.actions);
                      for (const a of all) if (allOn) names.delete(a.n); else names.add(a.n);
                      setActions([...names]);
                    }} />
                    All {level.toLowerCase()} actions
                  </label>
                  {shown.map((a) => (
                    <label key={a.n} className="flex min-w-0 items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={isOn(a.n)}
                        onChange={() => {
                          const names = new Set(b.all ? catalog.actions.map((x) => x.n) : b.actions);
                          if (isOn(a.n)) names.delete(a.n);
                          else names.add(a.n);
                          setActions([...names]);
                        }}
                      />
                      <span className="min-w-0 break-all" title={a.n}>{a.n}</span>
                      <InfoLink
                        variant="dotted"
                        className="ml-0 shrink-0"
                        content={{
                          title: `${prefix}:${a.n}`,
                          body: [a.d || "No description.", `Access level: ${ACCESS_LEVELS[a.l]}.`],
                          bullets: [
                            `Resource types: ${a.r.length ? a.r.map((r) => r.replace(/\?$/, "")).join(", ") : "none (requires all resources, \"*\")"}`,
                            `Condition keys: ${a.c.length ? a.c.join(", ") : "none"}`,
                          ],
                          learnMore: [{ label: `${catalog.name} actions, resources and condition keys`, href: `https://docs.aws.amazon.com/service-authorization/latest/reference/reference_policies_actions-resources-contextkeys.html` }],
                        }}
                      />
                    </label>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ResourcesSection({ b, catalog, accountId, onChange }: { b: Block; catalog: CatalogService; accountId: string; onChange: (b: Block) => void }) {
  const types = resourceTypesFor(b, catalog);
  const [adding, setAdding] = useState<string | null>(null);
  const chosen = blockActions(b, catalog);
  const unscoped = chosen.filter((a) => !a.r.some((r) => catalog.resources[r.replace(/[?*]$/, "")]));
  const forcedAll = b.all || b.manual.length > 0;

  return (
    <div>
      <h3 className="font-bold">
        Resources <InfoLink content={{ title: "Resources", body: ["Choose the resources the actions apply to. Specific limits the actions to the resource ARNs you add. All allows the actions on every resource of the service (\"*\")."] }} />
      </h3>
      <p className="text-sm text-[#414d5c]">Specify resource ARNs for these actions.</p>
      <fieldset className="mt-2 flex gap-5 text-sm">
        <legend className="sr-only">Resources</legend>
        {(["specific", "all"] as const).map((m) => (
          <label key={m} className="inline-flex items-center gap-1.5">
            <input type="radio" name={`res-${b.id}`} disabled={forcedAll && m === "specific"} checked={(forcedAll ? "all" : b.resourceMode) === m} onChange={() => onChange({ ...b, resourceMode: m })} />
            {m === "specific" ? "Specific" : "All"}
          </label>
        ))}
      </fieldset>
      {forcedAll && <p className="mt-1 text-xs text-[#414d5c]">All actions and wildcard actions apply to all resources.</p>}
      {(forcedAll || b.resourceMode === "all") && chosen.length > 0 && (
        <p className="mt-2 flex items-start gap-2 rounded-lg border border-[#8d6605] bg-[#fffce9] px-3 py-2 text-sm">
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[#8d6605]" />
          The wildcard (*) in the Resource element might be too broad. Choose Specific to allow access only to the resources you need.
        </p>
      )}
      {!forcedAll && b.resourceMode === "specific" && (
        <div className="mt-3 space-y-3">
          {!chosen.length && <p className="text-sm text-[#414d5c]">Choose actions first; their resource types appear here.</p>}
          {[...types].map(([type, acts]) => {
            const list = b.arns[type] ?? [];
            const any = list.includes(ANY);
            return (
              <div key={type} className="rounded-lg border border-[#ebebf0] p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-bold">{type}</span>
                  <InfoLink variant="dotted" className="ml-0" content={{ title: `${type} resource`, body: [`ARN format: ${catalog.resources[type]}`, `Used by: ${acts.join(", ")}`] }} />
                  <span className="ml-auto flex items-center gap-3">
                    <button type="button" className="text-link hover:underline disabled:text-[#8c8c94]" disabled={any} onClick={() => setAdding(type)}>
                      Add ARNs
                    </button>
                    <label className="inline-flex items-center gap-1.5">
                      <input type="checkbox" checked={any} onChange={(e) => onChange({ ...b, arns: { ...b.arns, [type]: e.target.checked ? [ANY] : [] } })} />
                      Any in this account
                    </label>
                  </span>
                </div>
                {!list.length && (
                  <p className="mt-1 flex items-start gap-1.5 text-sm text-[#8d6605]" title={acts.join(", ")}>
                    <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                    Specify {type} resource ARN for the {acts[0]}
                    {acts.length > 1 ? ` and ${acts.length - 1} more action${acts.length > 2 ? "s" : ""}` : " action"}.
                  </p>
                )}
                {list.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {list.map((a) => (
                      <li key={a} className="flex items-center gap-2 font-mono text-xs">
                        <span className="break-all">{a === ANY ? anyInAccount(catalog.resources[type], accountId) : a}</span>
                        <button type="button" aria-label={`Remove ${a}`} onClick={() => onChange({ ...b, arns: { ...b.arns, [type]: list.filter((x) => x !== a) } })} className="text-black/60 hover:text-black">
                          <X size={13} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
          {Object.keys(catalog.resources)
            .filter((t) => !types.has(t) && (b.arns[t]?.length ?? 0) > 0)
            .map((t) => (
              <p key={t} className="text-sm text-[#414d5c]">You have not specified resource with type {t} for any chosen action; its ARNs are ignored.</p>
            ))}
          {b.otherArns.length > 0 && (
            <div className="text-sm">
              <span className="font-bold">Other ARNs</span>
              <ul className="mt-1 space-y-1">
                {b.otherArns.map((a) => (
                  <li key={a} className="flex items-center gap-2 font-mono text-xs">
                    {a}
                    <button type="button" aria-label={`Remove ${a}`} onClick={() => onChange({ ...b, otherArns: b.otherArns.filter((x) => x !== a) })}>
                      <X size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {unscoped.length > 0 && (
            <p className="flex items-start gap-2 text-sm text-[#414d5c]">
              <Info size={15} className="mt-0.5 shrink-0 text-[#0972d3]" />
              {unscoped.length} action{unscoped.length === 1 ? "" : "s"} ({unscoped.slice(0, 3).map((a) => a.n).join(", ")}
              {unscoped.length > 3 ? ", …" : ""}) don&apos;t support resource-level permissions, so they get a separate statement with Resource &quot;*&quot;.
            </p>
          )}
        </div>
      )}
      {adding && (
        <AddArnDialog
          type={adding}
          template={catalog.resources[adding]}
          accountId={accountId}
          onClose={() => setAdding(null)}
          onAdd={(arn) => onChange({ ...b, arns: { ...b.arns, [adding]: [...new Set([...(b.arns[adding] ?? []), arn])] } })}
        />
      )}
    </div>
  );
}

function AddArnDialog({ type, template, accountId, onAdd, onClose }: { type: string; template: string; accountId: string; onAdd: (arn: string) => void; onClose: () => void }) {
  const vars = templateVars(template).filter((v) => v !== "Partition");
  const [mode, setMode] = useState<"visual" | "text">("visual");
  const [vals, setVals] = useState<Record<string, string>>({ Account: accountId, Region: "ap-southeast-1" });
  const [any, setAny] = useState<Record<string, boolean>>({});
  const built = template.replace(/\$\{([^}]+)\}/g, (all: string, v: string) => (v === "Partition" ? "aws" : any[v] ? "*" : vals[v] || all));
  const [text, setText] = useState("");
  const arn = mode === "visual" ? built : text.trim();
  const valid = templateRe(template).test(arn) && !(mode === "visual" && vars.some((v) => !any[v] && !vals[v]));
  return (
    <Modal
      title={`Specify ARNs for ${type}`}
      wide
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={!valid} onClick={() => {
              onAdd(arn);
              onClose();
            }}>
            Add ARNs
          </button>
        </>
      }
    >
      <div className="mb-3 inline-flex overflow-hidden rounded-lg border border-[#424650] text-sm font-bold">
        {(["visual", "text"] as const).map((m) => (
          <button key={m} type="button" onClick={() => setMode(m)} className={`px-4 py-1 ${mode === m ? "bg-[#0f141a] text-white" : "bg-white"}`}>
            {m === "visual" ? "Resource ARN builder" : "Text"}
          </button>
        ))}
      </div>
      {mode === "visual" ? (
        <div className="space-y-3">
          {vars.map((v) => (
            <div key={v} className="grid items-end gap-2 sm:grid-cols-[1fr_auto]">
              <label className="text-sm">
                <span className="mb-1 block font-bold">{v.replace(/([a-z])([A-Z])/g, "$1 $2")}</span>
                <input className={field} disabled={any[v]} value={any[v] ? "*" : vals[v] ?? ""} onChange={(e) => setVals({ ...vals, [v]: e.target.value })} />
              </label>
              <label className="inline-flex items-center gap-1.5 pb-2 text-sm">
                <input type="checkbox" checked={!!any[v]} onChange={(e) => setAny({ ...any, [v]: e.target.checked })} />
                {v === "Region" ? "Any region" : v === "Account" ? "Any account" : `Any ${v.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()}`}
              </label>
            </div>
          ))}
        </div>
      ) : (
        <label className="block text-sm">
          <span className="mb-1 block font-bold">Resource ARN</span>
          <input className={`${field} font-mono`} value={text} onChange={(e) => setText(e.target.value)} placeholder={template} />
        </label>
      )}
      <div className="mt-4 text-sm">
        <div className="font-bold">Resource ARN</div>
        <code className="mt-1 block break-all rounded bg-[#f3f3f7] px-2 py-1 text-xs">{arn || "-"}</code>
        {mode === "text" && !valid && arn && <p className="mt-1 text-xs text-[#db0000]">The ARN must match {template}</p>}
      </div>
    </Modal>
  );
}

function ConditionsSection({ b, catalog, onChange }: { b: Block; catalog: CatalogService; onChange: (b: Block) => void }) {
  const [adding, setAdding] = useState(false);
  const mfa = b.conditions.find((c) => c.key === "aws:MultiFactorAuthPresent" && c.op === "Bool");
  const ip = b.conditions.find((c) => c.key === "aws:SourceIp" && c.op === "IpAddress");
  const others = b.conditions.filter((c) => c !== mfa && c !== ip);
  const set = (rows: ConditionRow[]) => onChange({ ...b, conditions: rows });

  return (
    <div>
      <h3 className="font-bold">
        Request conditions - <i className="font-normal">optional</i>{" "}
        <InfoLink content={{ title: "Request conditions", body: ["Conditions limit when the statement applies, for example only when the caller signed in with MFA or calls from an allowed IP range. All conditions in a block must be true."] }} />
      </h3>
      <p className="text-sm text-[#414d5c]">Actions on resources are allowed or denied only when these conditions are met.</p>
      <div className="mt-2 space-y-2 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={!!mfa}
            onChange={(e) => set(e.target.checked ? [...b.conditions, { key: "aws:MultiFactorAuthPresent", qualifier: "", op: "Bool", ifExists: false, values: ["true"] }] : b.conditions.filter((c) => c !== mfa))}
          />
          User is MFA Authenticated
          <InfoLink variant="dotted" className="ml-0" content={{ title: "aws:MultiFactorAuthPresent", body: ["True when the request was made with credentials from a session that signed in with MFA."] }} />
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={!!ip}
            onChange={(e) => set(e.target.checked ? [...b.conditions, { key: "aws:SourceIp", qualifier: "", op: "IpAddress", ifExists: false, values: [""] }] : b.conditions.filter((c) => c !== ip))}
          />
          Requested from IP
          <InfoLink variant="dotted" className="ml-0" content={{ title: "aws:SourceIp", body: ["The IP address the request came from. Use CIDR notation, such as 203.0.113.0/24."] }} />
        </label>
        {ip && (
          <label className="block max-w-md pl-6">
            <span className="mb-1 block text-xs text-[#414d5c]">IP ranges (comma separated CIDRs)</span>
            <input
              className={field}
              value={ip.values.join(", ")}
              placeholder="203.0.113.0/24"
              onChange={(e) => set(b.conditions.map((c) => (c === ip ? { ...c, values: e.target.value.split(",").map((s) => s.trim()) } : c)))}
            />
          </label>
        )}
        {others.map((c, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2 rounded-lg border border-[#ebebf0] px-3 py-2 font-mono text-xs">
            <span>{c.qualifier ? `${c.qualifier}:` : ""}{c.op}{c.ifExists ? "IfExists" : ""}</span>
            <span className="font-bold">{c.key}</span>
            <span className="break-all">{c.values.join(", ")}</span>
            <button type="button" className="ml-auto" aria-label={`Remove condition ${c.key}`} onClick={() => set(b.conditions.filter((x) => x !== c))}>
              <X size={13} />
            </button>
          </div>
        ))}
        <button type="button" className={btn} onClick={() => setAdding(true)}>
          Add another condition
        </button>
      </div>
      {adding && <ConditionDialog catalog={catalog} prefix={b.service!} onClose={() => setAdding(false)} onAdd={(c) => set([...b.conditions, c])} />}
    </div>
  );
}

function ConditionDialog({ catalog, prefix, onAdd, onClose }: { catalog: CatalogService; prefix: string; onAdd: (c: ConditionRow) => void; onClose: () => void }) {
  const [globals, setGlobals] = useState<ConditionKeyInfo[]>([]);
  useEffect(() => {
    loadServices().then((s) => setGlobals(s.globalConditions));
  }, []);
  const keys = [...globals, ...catalog.conditions];
  const [key, setKey] = useState("");
  const [tagKey, setTagKey] = useState("");
  const [qualifier, setQualifier] = useState<ConditionRow["qualifier"]>("");
  const info = keys.find((k) => k.k === key);
  const defaultOp = (t?: string) => (t === "Bool" ? "Bool" : t === "Numeric" ? "NumericEquals" : t === "Date" ? "DateEquals" : t === "IPAddress" ? "IpAddress" : t === "ARN" ? "ArnLike" : "StringEquals");
  const [op, setOp] = useState("StringEquals");
  const [ifExists, setIfExists] = useState(false);
  const [value, setValue] = useState("");
  const needsTag = /\$\{TagKey\}|<key>|\$\{[A-Za-z]+\}/.test(key);
  const finalKey = needsTag ? key.replace(/\$\{[^}]+\}|<[^>]+>/, tagKey) : key;
  const ok = key && (!needsTag || tagKey) && (op === "Null" || op === "Bool" || value.trim());
  return (
    <Modal
      title="Add request condition"
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={!ok} onClick={() => {
            onAdd({ key: finalKey, qualifier, op, ifExists, values: op === "Bool" || op === "Null" ? [value || "true"] : value.split(",").map((s) => s.trim()).filter(Boolean) });
            onClose();
          }}>
            Add condition
          </button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <label className="block">
          <span className="mb-1 block font-bold">Condition key</span>
          <select className={field} value={key} onChange={(e) => { setKey(e.target.value); setOp(defaultOp(keys.find((k) => k.k === e.target.value)?.t)); }}>
            <option value="">Choose a condition key</option>
            <optgroup label="Global condition keys">
              {globals.map((k) => <option key={k.k} value={k.k}>{k.k}</option>)}
            </optgroup>
            <optgroup label={`${catalog.name} condition keys`}>
              {catalog.conditions.filter((k) => k.k.startsWith(`${prefix}:`) || !k.k.startsWith("aws:")).map((k) => <option key={k.k} value={k.k}>{k.k}</option>)}
            </optgroup>
          </select>
          {info && <span className="mt-1 block text-xs text-[#414d5c]">{info.d} ({info.t})</span>}
        </label>
        {needsTag && (
          <label className="block">
            <span className="mb-1 block font-bold">Tag key</span>
            <input className={field} value={tagKey} onChange={(e) => setTagKey(e.target.value)} placeholder="team" />
          </label>
        )}
        <label className="block">
          <span className="mb-1 block font-bold">Qualifier</span>
          <select className={field} value={qualifier} onChange={(e) => setQualifier(e.target.value as ConditionRow["qualifier"])}>
            <option value="">Default</option>
            <option value="ForAnyValue">For any value in a request</option>
            <option value="ForAllValues">For all values in request</option>
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block font-bold">Operator</span>
          <select className={field} value={op} onChange={(e) => setOp(e.target.value)}>
            {OPERATORS.map((o) => <option key={o}>{o}</option>)}
          </select>
        </label>
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" checked={ifExists} onChange={(e) => setIfExists(e.target.checked)} /> If exists
        </label>
        <label className="block">
          <span className="mb-1 block font-bold">Value</span>
          {op === "Bool" || op === "Null" ? (
            <select className={field} value={value || "true"} onChange={(e) => setValue(e.target.value)}>
              <option>true</option>
              <option>false</option>
            </select>
          ) : (
            <input className={field} value={value} onChange={(e) => setValue(e.target.value)} placeholder="Comma separated values" />
          )}
        </label>
      </div>
    </Modal>
  );
}
