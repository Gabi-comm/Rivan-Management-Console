"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { ChevronDown, Plus, X } from "lucide-react";
import { useDismiss } from "@/components/console/useDismiss";
import {
  NETWORK_SPECS, RULE_PRESETS, RULE_PROTOCOLS, defaultValues,
  type ActionDef, type FieldDef, type NetworkType, type Option, type Options, type Rule, type Values,
} from "@/lib/network-specs";
import { FilterBar } from "./VpcDetails";
import { RefreshButton, useLastUpdated } from "./VpcList";
import { ErrorAlert, KeyValue, Modal, send } from "./ui";
import { btn, btnPrimary, field, fieldError } from "./styles";

export type NetworkRow = {
  id: string;
  name: string;
  state: string;
  vpcId: string | null;
  arn: string;
  search: string;
  cells: ReactNode[];
  data: Values;
  details: [string, string][];
};

type Dialog = { kind: "create" } | { kind: "action"; action: ActionDef } | null;

export function NetworkResourceList({
  type,
  columns,
  rows,
  options,
  note,
}: {
  type: NetworkType;
  columns: string[];
  rows: NetworkRow[];
  options: Options;
  note?: string;
}) {
  const spec = NETWORK_SPECS[type];
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [copied, setCopied] = useState(false);
  const updated = useLastUpdated();

  const visible = rows.filter((r) => r.search.toLowerCase().includes(query.toLowerCase()));
  const selected = rows.find((r) => r.id === selectedId) ?? null;

  // The sidebar's "+" and the Getting started page link here with ?create=1.
  const createFromUrl = params.get("create") === "1";
  const showCreate = dialog?.kind === "create" || (createFromUrl && dialog === null);
  function clearCreateParam() {
    if (!createFromUrl) return;
    const next = new URLSearchParams(params);
    next.delete("create");
    router.replace(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false });
  }
  const close = () => {
    setDialog(null);
    clearCreateParam();
  };
  const done = (newId?: string, deleted?: boolean) => {
    setDialog(null);
    clearCreateParam();
    if (newId) setSelectedId(newId);
    if (deleted) setSelectedId(null);
    router.refresh();
  };

  function copyArns() {
    const arns = (selected ? [selected] : visible).map((r) => r.arn).join("\n");
    navigator.clipboard?.writeText(arns).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  function exportCsv() {
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const lines = [["Security group ID", "Name", "VPC ID", "Description", "Direction", "Protocol", "Port range", "Source/Destination", "Rule description"].join(",")];
    for (const r of selected ? [selected] : visible) {
      for (const dir of ["inbound", "outbound"] as const) {
        for (const rule of normalizeRules(r.data[dir])) {
          lines.push([r.id, String(r.data.groupName ?? r.name), r.vpcId ?? "", String(r.data.description ?? ""), dir, rule.protocol, rule.port, rule.peer, rule.description ?? ""].map(esc).join(","));
        }
      }
    }
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "security-groups.csv" });
    a.click();
    URL.revokeObjectURL(url);
  }

  const deleteAction = spec.actions.find((a) => a.kind === "delete");
  const isDomain = type === "domain-verification";

  return (
    <>
      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <h2 className="text-xl font-bold">
            {spec.label} <span className="font-normal text-muted">({selected ? 1 : 0}/{visible.length})</span>
            <span className="ml-2 text-xs font-bold text-link">Info</span>
          </h2>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="text-right text-xs leading-tight text-muted">
              Last updated
              <br />
              {updated.label}
            </span>
            <RefreshButton onRefresh={updated.touch} />
            {isDomain ? (
              <>
                <button
                  className={btn}
                  disabled={!selected || selected.state === "verified"}
                  onClick={() => setDialog({ kind: "action", action: spec.actions.find((a) => a.id === "check")! })}
                >
                  Check status
                </button>
                <button className={btn} disabled={!selected} onClick={() => deleteAction && setDialog({ kind: "action", action: deleteAction })}>
                  Delete
                </button>
              </>
            ) : (
              <>
                {type === "sg" ? (
                  <button className={btn} onClick={exportCsv} disabled={!visible.length}>
                    Export security groups to CSV
                  </button>
                ) : (
                  <button className={btn} onClick={copyArns} disabled={!visible.length}>
                    {copied ? "Copied" : "Copy ARNs"}
                  </button>
                )}
                <ActionsMenu actions={spec.actions} selected={selected} onPick={(action) => setDialog({ kind: "action", action })} />
              </>
            )}
            <button className={btnPrimary} onClick={() => setDialog({ kind: "create" })}>
              {spec.createLabel}
            </button>
          </div>
        </div>
        {note && <p className="mt-1 text-sm text-[#414d5c]">{note}</p>}
        <div className="mt-3">
          <FilterBar value={query} onChange={setQuery} placeholder={`Filter ${spec.label.toLowerCase()}`} />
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
                const on = r.id === selectedId;
                return (
                  <tr
                    key={r.id}
                    onClick={() => setSelectedId(on ? null : r.id)}
                    className={`cursor-pointer border-b border-line ${on ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link" : "hover:bg-[#f9f9fa]"}`}
                  >
                    <td className="pl-3">
                      <input
                        type="radio"
                        checked={on}
                        onChange={() => setSelectedId(r.id)}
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
            <div className="py-8 text-center text-sm">
              <p className="font-bold">No {spec.label.toLowerCase()} found in this Region</p>
              {!query && (
                <button className={`${btn} mt-3`} onClick={() => setDialog({ kind: "create" })}>
                  {spec.createLabel}
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      {selected && (
        <section className="mt-4 rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
          <h3 className="text-lg font-bold">
            {selected.id}
            {selected.name && selected.name !== selected.id && <span className="font-normal text-muted"> / {selected.name}</span>}
          </h3>
          <div className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
            {selected.details.map(([k, v]) => (
              <KeyValue key={k} label={k}>
                <span className="whitespace-pre-wrap">{v}</span>
              </KeyValue>
            ))}
          </div>
        </section>
      )}

      {showCreate && <CreateDialog type={type} options={options} onClose={close} onDone={(id) => done(id)} />}
      {selected && dialog?.kind === "action" && (
        <ActionDialog
          type={type}
          row={selected}
          action={dialog.action}
          options={options}
          onClose={close}
          onDone={() => done(undefined, dialog.action.kind === "delete")}
        />
      )}
    </>
  );
}

/* ---------------- Actions menu ---------------- */

function ActionsMenu({ actions, selected, onPick }: { actions: ActionDef[]; selected: NetworkRow | null; onPick: (a: ActionDef) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false));
  return (
    <div ref={ref} className="relative">
      <button className={btn} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        Actions <ChevronDown size={15} />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-72 rounded-lg border border-line bg-white py-1 shadow-lg">
          {actions.map((a) => {
            const enabled = !!selected && (!a.when || a.when(selected));
            return (
              <div key={a.id}>
                {a.dividerBefore && <div className="my-1 border-t border-line" />}
                <button
                  disabled={!enabled}
                  onClick={() => {
                    setOpen(false);
                    onPick(a);
                  }}
                  className="block w-full px-3 py-1.5 text-left text-sm hover:bg-[#f3f3f7] disabled:text-[#8c8c94] disabled:hover:bg-white"
                >
                  {a.label}
                </button>
              </div>
            );
          })}
          {!selected && <p className="border-t border-line px-3 pt-1.5 text-xs text-muted">Select a row first.</p>}
        </div>
      )}
    </div>
  );
}

/* ---------------- Dialogs ---------------- */

function CreateDialog({ type, options, onClose, onDone }: { type: NetworkType; options: Options; onClose: () => void; onDone: (id: string) => void }) {
  const spec = NETWORK_SPECS[type];
  const [values, setValues] = useState<Values>(() => defaultValues(spec));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = await send("/api/vpc-network", "POST", { type, values });
    setBusy(false);
    if (!res.ok) {
      setErrors(res.errors ?? {});
      setError(res.error ?? "Couldn't create the resource.");
      return;
    }
    onDone(String((res as Record<string, unknown>).id ?? ""));
  }

  return (
    <Modal
      title={spec.createLabel}
      onClose={onClose}
      wide={spec.fields.some((f) => f.kind === "rules")}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>Cancel</button>
          <button type="submit" form="network-form" className={btnPrimary} disabled={busy}>{spec.createLabel}</button>
        </>
      }
    >
      <form id="network-form" onSubmit={submit} className="space-y-4">
        <ErrorAlert message={error} />
        {spec.intro && <p className="text-sm text-[#414d5c]">{spec.intro}</p>}
        <FormFields fields={spec.fields} values={values} setValues={setValues} errors={errors} options={options} />
      </form>
    </Modal>
  );
}

function ActionDialog({
  type,
  row,
  action,
  options,
  onClose,
  onDone,
}: {
  type: NetworkType;
  row: NetworkRow;
  action: ActionDef;
  options: Options;
  onClose: () => void;
  onDone: () => void;
}) {
  const spec = NETWORK_SPECS[type];
  const base: Values = { vpcId: row.vpcId };
  const [values, setValues] = useState<Values>(() => {
    if (action.kind === "rename") return { name: row.name };
    const v: Values = {};
    for (const f of action.fields ?? []) {
      const cur = row.data[f.key];
      if (f.kind === "rules") v[f.key] = normalizeRules(cur).filter((r) => r.rule !== "*");
      else if (f.kind === "textarea" && f.key === "entries") {
        v[f.key] = ((cur as { cidr: string; description?: string }[]) ?? []).map((e) => (e.description ? `${e.cidr}, ${e.description}` : e.cidr)).join("\n");
      } else if (f.kind === "textarea" && f.key === "targets") {
        v[f.key] = ((cur as { id: string; port?: number | null }[]) ?? []).map((t) => (t.port ? `${t.id}:${t.port}` : t.id)).join("\n");
      } else v[f.key] = cur ?? (f.kind === "multiselect" ? [] : "");
    }
    return v;
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const word = action.kind === "delete" ? spec.deleteWord ?? "delete" : action.confirmWord;

  async function go() {
    setBusy(true);
    const res =
      action.kind === "delete"
        ? await send(`/api/vpc-network/${row.id}`, "DELETE")
        : await send(`/api/vpc-network/${row.id}`, "PATCH", { action: action.id, values });
    setBusy(false);
    if (!res.ok) {
      setErrors(res.errors ?? {});
      setError(res.error ?? "That didn't work. Try again.");
      return;
    }
    onDone();
  }

  const wide = action.fields?.some((f) => f.kind === "rules");
  return (
    <Modal
      title={action.label}
      onClose={onClose}
      wide={wide}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={busy || (!!word && confirm !== word)} onClick={go}>
            {word ? word.charAt(0).toUpperCase() + word.slice(1) : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <KeyValue label="ID">
        {row.id}
        {row.name && row.name !== row.id && ` (${row.name})`}
      </KeyValue>
      {action.description && <p className="mt-3 text-sm text-[#414d5c]">{action.description}</p>}
      {action.kind === "rename" && (
        <label className="mt-4 block text-sm">
          <span className="font-bold">Name</span>
          <input className={`${field} mt-1`} value={String(values.name ?? "")} onChange={(e) => setValues({ name: e.target.value })} />
        </label>
      )}
      {action.fields && (
        <div className="mt-4 space-y-4">
          <FormFields fields={action.fields} values={values} setValues={setValues} errors={errors} options={options} base={base} selfId={row.id} />
        </div>
      )}
      {word && (
        <>
          {action.kind === "delete" && (
            <p className="mt-3 text-sm">
              {word.charAt(0).toUpperCase() + word.slice(1)} this {spec.noun}? This can&apos;t be undone.
            </p>
          )}
          <label className="mt-4 block text-sm">
            To confirm, type <b>{word}</b>
            <input className={`${field} mt-1`} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder={word} />
          </label>
        </>
      )}
    </Modal>
  );
}

/* ---------------- Form fields ---------------- */

function FormFields({
  fields,
  values,
  setValues,
  errors,
  options,
  base = {},
  selfId,
}: {
  fields: FieldDef[];
  values: Values;
  setValues: (fn: (v: Values) => Values) => void;
  errors: Record<string, string>;
  options: Options;
  base?: Values;
  selfId?: string;
}) {
  const merged = { ...base, ...values };
  const set = (k: string, v: unknown) => setValues((s) => ({ ...s, [k]: v }));

  return (
    <>
      {fields.map((f) => {
        if (f.showIf && !f.showIf(merged)) return null;
        const err = errors[f.key];
        const vpc = f.vpcField ? merged[f.vpcField] : undefined;
        const opts: Option[] = [...(f.extraOptions ?? []), ...(f.source ? options[f.source] : [])].filter(
          (o) => !f.vpcField || !vpc || o.vpcId === vpc,
        );
        const head = (
          <>
            <span className="font-bold">
              {f.label}
              {!f.required && f.kind !== "checkbox" && f.kind !== "radio" && f.kind !== "rules" && (
                <span className="font-normal italic text-muted"> - optional</span>
              )}
            </span>
            {f.hint && <span className="block text-xs text-muted">{f.hint}</span>}
          </>
        );
        const errLine = err && <span className="mt-1 block text-xs text-[#db0000]">{err}</span>;

        switch (f.kind) {
          case "text":
          case "number":
            return (
              <label key={f.key} className="block text-sm">
                {head}
                <input
                  type={f.kind === "number" ? "number" : "text"}
                  className={`${field} mt-1 ${err ? fieldError : ""}`}
                  value={String(values[f.key] ?? "")}
                  placeholder={f.placeholder}
                  onChange={(e) => set(f.key, e.target.value)}
                />
                {errLine}
              </label>
            );
          case "textarea":
            return (
              <label key={f.key} className="block text-sm">
                {head}
                <textarea
                  rows={5}
                  className={`${field} mt-1 font-mono ${err ? fieldError : ""}`}
                  value={String(values[f.key] ?? "")}
                  placeholder={f.placeholder}
                  onChange={(e) => set(f.key, e.target.value)}
                />
                {errLine}
              </label>
            );
          case "select":
            return (
              <label key={f.key} className="block text-sm">
                {head}
                <select className={`${field} mt-1 ${err ? fieldError : ""}`} value={String(values[f.key] ?? "")} onChange={(e) => set(f.key, e.target.value)}>
                  {f.options ? (
                    f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)
                  ) : (
                    <>
                      <option value="">{opts.length ? `Choose ${f.label.toLowerCase()}` : `No ${f.label.toLowerCase()} available`}</option>
                      {opts.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.label}
                          {o.hint ? ` (${o.hint})` : ""}
                        </option>
                      ))}
                    </>
                  )}
                </select>
                {errLine}
              </label>
            );
          case "multiselect": {
            const chosen = (values[f.key] as string[]) ?? [];
            return (
              <fieldset key={f.key} className="text-sm">
                <legend>{head}</legend>
                <div className={`mt-1 max-h-44 overflow-y-auto rounded-lg border px-3 py-2 ${err ? "border-[#db0000]" : "border-[#8c8c94]"}`}>
                  {opts.length === 0 && <p className="text-muted">{f.vpcField && !vpc ? "Choose a VPC first." : "Nothing to choose yet."}</p>}
                  {opts.map((o) => (
                    <label key={o.id} className="flex items-center gap-2 py-0.5">
                      <input
                        type="checkbox"
                        checked={chosen.includes(o.id)}
                        onChange={(e) => set(f.key, e.target.checked ? [...chosen, o.id] : chosen.filter((x) => x !== o.id))}
                      />
                      <span className="break-all">{o.label}</span>
                    </label>
                  ))}
                </div>
                {errLine}
              </fieldset>
            );
          }
          case "checkbox":
            return (
              <label key={f.key} className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={values[f.key] === true} onChange={(e) => set(f.key, e.target.checked)} />
                <span>{head}</span>
              </label>
            );
          case "radio":
            return (
              <fieldset key={f.key} className="text-sm">
                <legend className="font-bold">{f.label}</legend>
                {f.hint && <span className="block text-xs text-muted">{f.hint}</span>}
                <div className="mt-1 space-y-1">
                  {f.options!.map((o) => (
                    <label key={o.value} className="flex items-start gap-2">
                      <input type="radio" className="mt-1" name={f.key} checked={values[f.key] === o.value} onChange={() => set(f.key, o.value)} />
                      <span>
                        {o.label}
                        {o.hint && <span className="block text-xs text-muted">{o.hint}</span>}
                      </span>
                    </label>
                  ))}
                </div>
                {errLine}
              </fieldset>
            );
          case "rules":
            return (
              <RulesEditor
                key={f.key}
                field={f}
                rules={(values[f.key] as Rule[]) ?? []}
                onChange={(r) => set(f.key, r)}
                error={err}
                peers={[
                  ...options.securityGroups.filter((g) => g.vpcId === merged.vpcId || g.id === selfId),
                  ...options.prefixLists,
                ]}
              />
            );
        }
      })}
    </>
  );
}

/* ---------------- Rules editor ---------------- */

export function normalizeRules(raw: unknown): Rule[] {
  return ((raw as Record<string, unknown>[]) ?? []).map((r) => ({
    rule: r.rule as Rule["rule"],
    protocol: String(r.protocol ?? "All"),
    port: String(r.port ?? "All"),
    peer: String(r.peer ?? r.source ?? r.destination ?? ""),
    action: r.action as Rule["action"],
    description: r.description ? String(r.description) : undefined,
  }));
}

function RulesEditor({
  field: f,
  rules,
  onChange,
  error,
  peers,
}: {
  field: FieldDef;
  rules: Rule[];
  onChange: (r: Rule[]) => void;
  error?: string;
  peers: Option[];
}) {
  const nacl = f.ruleKind === "nacl";
  const peerLabel = f.direction === "inbound" ? "Source" : "Destination";
  const listId = `peers-${f.key}`;
  const update = (i: number, patch: Partial<Rule>) => onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const nextNumber = () => (Math.max(0, ...rules.map((r) => Number(r.rule) || 0)) + 100) - ((Math.max(0, ...rules.map((r) => Number(r.rule) || 0)) + 100) % 100);

  return (
    <fieldset className="text-sm">
      <legend className="font-bold">{f.label}</legend>
      <datalist id={listId}>
        <option value="0.0.0.0/0" />
        <option value="::/0" />
        {!nacl && peers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
      </datalist>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="text-left text-xs text-muted">
              {nacl && <th className="pb-1 pr-2 font-semibold">Rule #</th>}
              <th className="pb-1 pr-2 font-semibold">Type</th>
              <th className="pb-1 pr-2 font-semibold">Protocol</th>
              <th className="pb-1 pr-2 font-semibold">Port range</th>
              <th className="pb-1 pr-2 font-semibold">{peerLabel}</th>
              <th className="pb-1 pr-2 font-semibold">{nacl ? "Allow/Deny" : "Description"}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rules.map((r, i) => {
              const preset = RULE_PRESETS.find((p) => p.protocol === r.protocol && p.port === r.port)?.label ?? `Custom ${r.protocol}`;
              const fixedPort = r.protocol === "All" || r.protocol === "ICMP";
              return (
                <tr key={i} className="align-top">
                  {nacl && (
                    <td className="py-1 pr-2">
                      <input className={`${field} w-20`} type="number" value={String(r.rule ?? "")} onChange={(e) => update(i, { rule: Number(e.target.value) })} aria-label="Rule number" />
                    </td>
                  )}
                  <td className="py-1 pr-2">
                    <select
                      className={field}
                      value={RULE_PRESETS.some((p) => p.label === preset) ? preset : ""}
                      onChange={(e) => {
                        const p = RULE_PRESETS.find((x) => x.label === e.target.value);
                        if (p) update(i, { protocol: p.protocol, port: p.port });
                      }}
                      aria-label="Rule type"
                    >
                      {!RULE_PRESETS.some((p) => p.label === preset) && <option value="">{preset}</option>}
                      {RULE_PRESETS.map((p) => <option key={p.label}>{p.label}</option>)}
                    </select>
                  </td>
                  <td className="py-1 pr-2">
                    <select className={field} value={r.protocol} onChange={(e) => update(i, { protocol: e.target.value, port: ["All", "ICMP"].includes(e.target.value) ? "All" : r.port === "All" ? "" : r.port })} aria-label="Protocol">
                      {RULE_PROTOCOLS.map((p) => <option key={p}>{p}</option>)}
                    </select>
                  </td>
                  <td className="py-1 pr-2">
                    <input className={field} value={fixedPort ? "All" : r.port} disabled={fixedPort} placeholder="443 or 8000-8100" onChange={(e) => update(i, { port: e.target.value })} aria-label="Port range" />
                  </td>
                  <td className="py-1 pr-2">
                    <input className={field} list={listId} value={r.peer} placeholder={nacl ? "0.0.0.0/0" : "CIDR, sg- or pl- ID"} onChange={(e) => update(i, { peer: e.target.value })} aria-label={peerLabel} />
                  </td>
                  <td className="py-1 pr-2">
                    {nacl ? (
                      <select className={field} value={r.action ?? "Allow"} onChange={(e) => update(i, { action: e.target.value as Rule["action"] })} aria-label="Allow or deny">
                        <option>Allow</option>
                        <option>Deny</option>
                      </select>
                    ) : (
                      <input className={field} value={r.description ?? ""} onChange={(e) => update(i, { description: e.target.value })} aria-label="Description" />
                    )}
                  </td>
                  <td className="py-1">
                    <button type="button" className="rounded p-1.5 text-black/60 hover:bg-black/5" onClick={() => onChange(rules.filter((_, j) => j !== i))} aria-label={`Delete rule ${i + 1}`}>
                      <X size={16} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rules.length === 0 && <p className="py-2 text-muted">{nacl ? "No rules. All traffic is denied." : "No rules. No traffic is allowed in this direction."}</p>}
      {nacl && <p className="text-xs text-muted">A final rule * denies anything no other rule matches.</p>}
      {error && <p className="mt-1 text-xs text-[#db0000]">{error}</p>}
      <button
        type="button"
        className={`${btn} mt-2`}
        onClick={() => onChange([...rules, { ...(nacl ? { rule: nextNumber(), action: "Allow" as const } : {}), protocol: "TCP", port: "", peer: "" }])}
      >
        <Plus size={15} /> Add rule
      </button>
    </fieldset>
  );
}
