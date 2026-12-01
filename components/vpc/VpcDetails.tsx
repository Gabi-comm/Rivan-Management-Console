"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ExternalLink, Info, RotateCw, Search, Settings, X } from "lucide-react";
import type { RelatedResource, VpcView } from "@/lib/vpc-views";
import type { FlowLog } from "@/lib/vpc-store";
import type { Tag } from "@/lib/vpc-plan";
import { ResourceMap } from "./ResourceMap";
import {
  CopyButton,
  ErrorAlert,
  KeyValue,
  Modal,
  OffText,
  Panel,
  StatusText,
  Tabs,
  Toggle,
  btn,
  btnPrimary,
  field,
  fieldError,
  send,
} from "./ui";
import { useDismiss } from "@/components/console/useDismiss";

const dash = "–";

/** Anything with an edit API, tags, flow logs and related resources (VPC, subnet…). */
export type Target = {
  id: string;
  name: string;
  apiUrl: string;
  flowLogs: FlowLog[];
  tags: Tag[];
  related: RelatedResource[];
};

/* ---------------- Details grid ---------------- */

export function VpcDetailsGrid({ vpc }: { vpc: VpcView }) {
  const link = (href: string, text: string) => (
    <Link href={href} className="text-[#0f141a] underline decoration-1 underline-offset-2 hover:text-link">
      {text}
    </Link>
  );
  const cols = [
    [
      ["VPC ID", <span key="id" className="inline-flex items-center gap-1.5"><CopyButton value={vpc.id} label="" />{vpc.id}</span>],
      ["DNS hostnames", vpc.dnsHostnames ? "Enabled" : "Disabled"],
      ["Main route table", vpc.mainRouteTableId ? link(`/console/vpc/route-tables?vpc=${vpc.id}`, vpc.mainRouteTableId) : dash],
      ["IPv6 pool", vpc.ipv6Cidr ? "Rivan" : dash],
      ["Owner ID", <span key="o" className="inline-flex items-center gap-1.5"><CopyButton value={vpc.ownerId} label="" />{vpc.ownerId}</span>],
    ],
    [
      ["State", <StatusText key="s" state={vpc.state} />],
      ["DNS resolution", vpc.dnsResolution ? "Enabled" : "Disabled"],
      ["Main network ACL", vpc.mainNetworkAclId ? link(`/console/vpc/network-acls?vpc=${vpc.id}`, vpc.mainNetworkAclId) : dash],
      ["IPv6 CIDR (Network border group)", vpc.ipv6Cidr ? `${vpc.ipv6Cidr} (${vpc.region})` : dash],
      ["Encryption control ID", vpc.encryptionControlId ?? dash],
    ],
    [
      ["Block Public Access", <OffText key="b" />],
      ["Tenancy", vpc.tenancy],
      ["Default VPC", vpc.isDefault ? "Yes" : "No"],
      ["Network Address Usage metrics", "Disabled"],
      ["Encryption control mode", vpc.encryptionMode ? cap(vpc.encryptionMode) : dash],
    ],
    [
      ["Automated internet firewall coverage", <OffText key="f">No coverage</OffText>],
      ["DHCP option set", vpc.dhcpOptionsId ? link("/console/vpc/dhcp-option-sets", vpc.dhcpOptionsId) : dash],
      ["IPv4 CIDR", [vpc.cidr, ...vpc.secondaryCidrs].join(", ")],
      ["Rivan DNS Firewall rule groups", dash],
      ["ARN", <span key="a" className="inline-flex items-start gap-1.5 break-all"><CopyButton value={vpc.arn} label="" />{vpc.arn}</span>],
    ],
  ] as const;
  return (
    <div className="grid gap-y-4 sm:grid-cols-2 xl:grid-cols-4">
      {cols.map((col, i) => (
        <div key={i} className={`space-y-4 px-0 xl:px-5 ${i > 0 ? "xl:border-l xl:border-line" : "xl:pl-0"}`}>
          {col.map(([label, value]) => (
            <KeyValue key={label} label={label}>
              {value}
            </KeyValue>
          ))}
        </div>
      ))}
    </div>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/* ---------------- Tabs ---------------- */

const TAB_LIST = [
  { id: "details", label: "Details" },
  { id: "map", label: "Resource map" },
  { id: "cidrs", label: "CIDRs" },
  { id: "flow-logs", label: "Flow logs" },
  { id: "tags", label: "Tags" },
  { id: "related", label: "Related resources" },
  { id: "integrations", label: "Integrations" },
];

export function VpcTabs({
  vpc,
  withDetails,
  initialTab,
  s3Buckets = [],
}: {
  vpc: VpcView;
  withDetails?: boolean;
  initialTab?: string;
  s3Buckets?: { name: string; region: string }[];
}) {
  const tabs = withDetails ? TAB_LIST : TAB_LIST.slice(1);
  const [tab, setTab] = useState(initialTab && tabs.some((t) => t.id === initialTab) ? initialTab : tabs[0].id);
  return (
    <div>
      <Tabs tabs={tabs} active={tab} onChange={setTab} />
      <div className="mt-4">
        {tab === "details" && (
          <Panel title="Details">
            <VpcDetailsGrid vpc={vpc} />
          </Panel>
        )}
        {tab === "map" && <ResourceMapTab vpc={vpc} />}
        {tab === "cidrs" && <CidrsTab vpc={vpc} />}
        {tab === "flow-logs" && <FlowLogsTab vpc={vpc} s3Buckets={s3Buckets} />}
        {tab === "tags" && <TagsTab vpc={vpc} />}
        {tab === "related" && <RelatedTab vpc={vpc} />}
        {tab === "integrations" && <IntegrationsTab vpc={vpc} />}
      </div>
    </div>
  );
}

function ResourceMapTab({ vpc }: { vpc: VpcView }) {
  const [details, setDetails] = useState(false);
  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-white shadow-sm">
      <div className="flex flex-wrap items-center gap-3 px-5 py-4">
        <h2 className="text-lg font-bold">
          Resource map <InfoLink topic="resource-map" />
        </h2>
        <div className="ml-auto">
          <Toggle checked={details} onChange={setDetails} label="Show all details" />
        </div>
      </div>
      <div className="bg-[#eeedea] p-5 sm:p-8">
        <ResourceMap graph={vpc.graph} showDetails={details} />
      </div>
    </section>
  );
}

/* ---------------- CIDRs ---------------- */

function CidrsTab({ vpc }: { vpc: VpcView }) {
  const [open, setOpen] = useState(false);
  const rows = [
    { family: "IPv4", cidr: vpc.cidr, primary: true },
    ...vpc.secondaryCidrs.map((c) => ({ family: "IPv4", cidr: c, primary: false })),
    ...(vpc.ipv6Cidr ? [{ family: "IPv6", cidr: vpc.ipv6Cidr, primary: true }] : []),
  ];
  return (
    <>
      <Panel title="IPv4 CIDRs" actions={<button className={btn} onClick={() => setOpen(true)}>Edit CIDRs</button>}>
        <SimpleTable
          head={["Address family", "CIDR", "Status"]}
          rows={rows.map((r) => [r.family, r.cidr + (r.primary ? "" : " (secondary)"), <StatusText key="s" state="associated" />])}
          empty="No CIDRs"
        />
      </Panel>
      {open && <EditCidrsModal vpc={vpc} onClose={() => setOpen(false)} />}
    </>
  );
}

function EditCidrsModal({ vpc, onClose }: { vpc: VpcView; onClose: () => void }) {
  const router = useRouter();
  const [cidr, setCidr] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(body: object) {
    setBusy(true);
    setError(null);
    const res = await send(`/api/vpc/${vpc.id}`, "PATCH", body);
    setBusy(false);
    if (!res.ok) return setError(res.error ?? "Couldn't update CIDRs.");
    setCidr("");
    router.refresh();
  }

  return (
    <Modal title="Edit CIDRs" onClose={onClose} wide footer={<button className={btnPrimary} onClick={onClose}>Close</button>}>
      <ErrorAlert message={error} />
      <p className="text-sm text-muted">Add up to 4 secondary IPv4 blocks. Blocks can&apos;t overlap, and a block with subnets in it can&apos;t be removed.</p>
      <table className="mt-3 w-full text-sm">
        <thead>
          <tr className="border-b border-line text-left">
            <th className="py-2 font-bold">IPv4 CIDR</th>
            <th className="py-2 font-bold">Status</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr className="border-b border-line">
            <td className="py-2">{vpc.cidr} <span className="text-muted">(primary)</span></td>
            <td><StatusText state="associated" /></td>
            <td />
          </tr>
          {vpc.secondaryCidrs.map((c) => (
            <tr key={c} className="border-b border-line">
              <td className="py-2">{c}</td>
              <td><StatusText state="associated" /></td>
              <td className="text-right">
                <button className={btn} disabled={busy} onClick={() => run({ op: "remove-cidr", cidr: c })}>Remove</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form
        className="mt-4 flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run({ op: "add-cidr", cidr });
        }}
      >
        <label className="min-w-[220px] flex-1 text-sm font-bold">
          Add new IPv4 CIDR
          <input className={`${field} mt-1 font-normal`} placeholder="10.1.0.0/16" value={cidr} onChange={(e) => setCidr(e.target.value)} />
        </label>
        <button className={btn} disabled={busy || !cidr.trim() || vpc.secondaryCidrs.length >= 4}>Add new IPv4 CIDR</button>
      </form>
    </Modal>
  );
}

/* ---------------- Flow logs ---------------- */

export function FlowLogsTab({ vpc, s3Buckets = [] }: { vpc: Target; s3Buckets?: { name: string; region: string }[] }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [menu, setMenu] = useState(false);
  const menuRef = useDismiss<HTMLDivElement>(menu, () => setMenu(false));
  const [error, setError] = useState<string | null>(null);

  const rows = vpc.flowLogs.filter((f) =>
    [f.name, f.id, f.trafficType, f.destinationType, f.destinationName].join(" ").toLowerCase().includes(query.toLowerCase()),
  );
  const allChecked = rows.length > 0 && rows.every((r) => selected.includes(r.id));

  async function remove() {
    setMenu(false);
    const res = await send(vpc.apiUrl, "PATCH", { op: "delete-flow-logs", ids: selected });
    if (!res.ok) return setError(res.error ?? "Couldn't delete flow logs.");
    setSelected([]);
    router.refresh();
  }

  return (
    <>
      <Panel
        title="Flow logs"
        actions={
          <>
            <button className={`${btn} px-2`} aria-label="Refresh flow logs" onClick={() => router.refresh()}>
              <RotateCw size={16} />
            </button>
            <div ref={menuRef} className="relative">
              <button className={btn} onClick={() => setMenu((m) => !m)} aria-expanded={menu}>
                Actions <ChevronDown size={15} />
              </button>
              {menu && (
                <div className="absolute right-0 z-20 mt-1 w-48 rounded-lg border border-line bg-white py-1 shadow-lg">
                  <button
                    disabled={!selected.length}
                    onClick={remove}
                    className="block w-full px-3 py-1.5 text-left text-sm hover:bg-[#f3f3f7] disabled:text-[#8c8c94]"
                  >
                    Delete flow logs{selected.length ? ` (${selected.length})` : ""}
                  </button>
                </div>
              )}
            </div>
            <button className={btn} onClick={() => setCreating(true)}>Create flow log</button>
          </>
        }
      >
        <ErrorAlert message={error} />
        <FilterBar value={query} onChange={setQuery} placeholder="Filter resources" />
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[900px] text-sm">
            <thead>
              <tr className="border-b border-line text-left">
                <th className="w-10 py-2">
                  <input
                    type="checkbox"
                    aria-label="Select all flow logs"
                    checked={allChecked}
                    onChange={() => setSelected(allChecked ? [] : rows.map((r) => r.id))}
                  />
                </th>
                {["Name", "Flow log ID", "Traffic type", "Destination type", "Destination name", "Max aggregation interval", "Creation time"].map((h) => (
                  <th key={h} className="py-2 pr-4 font-bold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((f) => (
                <tr key={f.id} className={`border-b border-line ${selected.includes(f.id) ? "bg-[#f0f7ff]" : ""}`}>
                  <td className="py-2">
                    <input
                      type="checkbox"
                      aria-label={`Select ${f.id}`}
                      checked={selected.includes(f.id)}
                      onChange={() => setSelected((s) => (s.includes(f.id) ? s.filter((x) => x !== f.id) : [...s, f.id]))}
                    />
                  </td>
                  <td className="py-2 pr-4">{f.name || dash}</td>
                  <td className="pr-4">{f.id}</td>
                  <td className="pr-4">{f.trafficType}</td>
                  <td className="pr-4">{f.destinationType === "s3" ? "s3" : "rivan-logs"}</td>
                  <td className="pr-4">{f.destinationName}</td>
                  <td className="pr-4">{f.interval === 60 ? "1 minute" : "10 minutes"}</td>
                  <td className="pr-4">{new Date(f.createdAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length === 0 && <p className="py-4 text-center text-sm text-muted">No flow logs found</p>}
        </div>
      </Panel>
      {creating && <CreateFlowLogModal vpc={vpc} s3Buckets={s3Buckets} onClose={() => setCreating(false)} />}
    </>
  );
}

export function CreateFlowLogModal({
  vpc,
  s3Buckets = [],
  onClose,
}: {
  vpc: Target;
  s3Buckets?: { name: string; region: string }[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [form, setForm] = useState({
    name: "",
    trafficType: "ALL",
    destinationType: "rivan-logs",
    destinationName: "",
    interval: 600,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form, v: string | number) => setForm((f) => ({ ...f, [k]: v }));

  async function submit() {
    setBusy(true);
    const res = await send(vpc.apiUrl, "PATCH", { op: "create-flow-log", flowLog: form });
    setBusy(false);
    if (!res.ok) return setErrors(res.errors ?? { form: res.error ?? "Couldn't create the flow log." });
    router.refresh();
    onClose();
  }

  const radio = (k: "trafficType" | "destinationType" | "interval", value: string | number, label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <input type="radio" checked={form[k] === value} onChange={() => set(k, value)} /> {label}
    </label>
  );

  return (
    <Modal
      title="Create flow log"
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={busy} onClick={submit}>Create flow log</button>
        </>
      }
    >
      <ErrorAlert message={errors.form} />
      <p className="text-sm text-muted">Capture IP traffic for {vpc.name || vpc.id}.</p>
      <div className="mt-4 space-y-4">
        <label className="block text-sm font-bold">
          Name <span className="font-normal italic text-muted">- optional</span>
          <input className={`${field} mt-1 font-normal`} value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="my-flow-log" />
        </label>
        <fieldset>
          <legend className="text-sm font-bold">Filter</legend>
          <div className="mt-1 flex flex-wrap gap-4">
            {radio("trafficType", "ACCEPT", "Accept")}
            {radio("trafficType", "REJECT", "Reject")}
            {radio("trafficType", "ALL", "All")}
          </div>
        </fieldset>
        <fieldset>
          <legend className="text-sm font-bold">Maximum aggregation interval</legend>
          <div className="mt-1 flex flex-wrap gap-4">
            {radio("interval", 600, "10 minutes")}
            {radio("interval", 60, "1 minute")}
          </div>
        </fieldset>
        <fieldset>
          <legend className="text-sm font-bold">Destination</legend>
          <div className="mt-1 flex flex-wrap gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                checked={form.destinationType === "rivan-logs"}
                onChange={() => {
                  setForm((f) => ({ ...f, destinationType: "rivan-logs", destinationName: "" }));
                  setErrors({});
                }}
              />{" "}
              Send to Rivan Logs
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                checked={form.destinationType === "s3"}
                onChange={() => {
                  setForm((f) => ({
                    ...f,
                    destinationType: "s3",
                    destinationName: s3Buckets[0]?.name ?? "",
                  }));
                  setErrors({});
                }}
              />{" "}
              Send to an S3 bucket
            </label>
          </div>
        </fieldset>
        {form.destinationType === "s3" ? (
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="flow-log-s3-bucket" className="text-sm font-bold">
                S3 bucket
              </label>
              <Link href="/console/s3/buckets/create" className="text-xs font-bold text-link hover:underline">
                Create bucket
              </Link>
            </div>
            <select
              id="flow-log-s3-bucket"
              className={`${field} mt-1 ${errors.destinationName ? fieldError : ""}`}
              value={form.destinationName}
              onChange={(e) => set("destinationName", e.target.value)}
            >
              {s3Buckets.length === 0 ? (
                <option value="">No S3 buckets available</option>
              ) : (
                <>
                  <option value="">Select an S3 bucket</option>
                  {s3Buckets.map((b) => (
                    <option key={b.name} value={b.name}>
                      {b.name} ({b.region})
                    </option>
                  ))}
                </>
              )}
            </select>
            {errors.destinationName && (
              <span className="mt-1 block text-xs text-[#db0000]">{errors.destinationName}</span>
            )}
            {s3Buckets.length === 0 && (
              <p className="mt-1 text-xs text-muted">
                No buckets found.{" "}
                <Link href="/console/s3/buckets/create" className="text-link underline">
                  Create a bucket
                </Link>{" "}
                to send flow logs to Amazon S3.
              </p>
            )}
          </div>
        ) : (
          <label className="block text-sm font-bold">
            Destination log group
            <input
              className={`${field} mt-1 font-normal ${errors.destinationName ? fieldError : ""}`}
              value={form.destinationName}
              onChange={(e) => set("destinationName", e.target.value)}
              placeholder="/rivan/vpc/flow-logs"
            />
            {errors.destinationName && (
              <span className="mt-1 block font-normal text-[#db0000]">{errors.destinationName}</span>
            )}
          </label>
        )}
      </div>
    </Modal>
  );
}

/* ---------------- Tags ---------------- */

export function TagsTab({ vpc }: { vpc: Target }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const rows = vpc.tags.filter((t) => `${t.key} ${t.value}`.toLowerCase().includes(query.toLowerCase()));
  return (
    <>
      <Panel title="Tags" count={`(${vpc.tags.length})`} actions={<button className={btn} onClick={() => setOpen(true)}>Manage tags</button>}>
        <FilterBar value={query} onChange={setQuery} placeholder="Filter tags" />
        <div className="mt-2">
          <SimpleTable head={["Key", "Value"]} rows={rows.map((t) => [t.key, t.value || dash])} empty="No tags" />
        </div>
      </Panel>
      {open && <ManageTagsModal vpc={vpc} onClose={() => setOpen(false)} />}
    </>
  );
}

export function ManageTagsModal({ vpc, onClose }: { vpc: Target; onClose: () => void }) {
  const router = useRouter();
  const [tags, setTags] = useState(vpc.tags.map((t) => ({ ...t })));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    const res = await send(vpc.apiUrl, "PATCH", { op: "tags", tags });
    setBusy(false);
    if (!res.ok) return setErrors(res.errors ?? { form: res.error ?? "Couldn't save tags." });
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Manage tags"
      onClose={onClose}
      wide
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={busy} onClick={save}>Save</button>
        </>
      }
    >
      <ErrorAlert message={errors.form ?? errors.tags} />
      <p className="text-sm text-muted">A tag is a label of a key and an optional value. The Name tag sets the resource name.</p>
      <div className="mt-3 space-y-2">
        {tags.map((t, i) => (
          <div key={i}>
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label="Tag key"
                className={`${field} min-w-0 flex-1 ${errors[`tag${i}`] ? fieldError : ""}`}
                value={t.key}
                placeholder="Key"
                onChange={(e) => setTags((ts) => ts.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))}
              />
              <input
                aria-label="Tag value"
                className={`${field} min-w-0 flex-1`}
                value={t.value}
                placeholder="Value - optional"
                onChange={(e) => setTags((ts) => ts.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
              />
              <button className={btn} onClick={() => setTags((ts) => ts.filter((_, j) => j !== i))}>Remove</button>
            </div>
            {errors[`tag${i}`] && <p className="mt-1 text-sm text-[#db0000]">{errors[`tag${i}`]}</p>}
          </div>
        ))}
      </div>
      <button className={`${btn} mt-3`} disabled={tags.length >= 50} onClick={() => setTags((ts) => [...ts, { key: "", value: "" }])}>
        Add new tag
      </button>
      <p className="mt-1 text-xs text-muted">You can add {50 - tags.length} more tags.</p>
    </Modal>
  );
}

/* ---------------- Related resources ---------------- */

export function RelatedTab({ vpc }: { vpc: Pick<Target, "related"> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 rounded-lg border-l-4 border-link bg-[#f0f7ff] px-4 py-3 text-sm">
        <Info size={16} className="text-link" />
        <span>Related resources have moved into the sidebar</span>
        <button className={`${btn} ml-auto`} onClick={() => setOpen(true)}>Open up related resources</button>
      </div>
      {open && (
        <div className="fixed inset-0 z-50">
          <div className="absolute inset-0 bg-[#0f141a]/30" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 right-0 flex w-[420px] max-w-[92vw] flex-col bg-white shadow-2xl" aria-label="Related resources">
            <div className="flex items-center justify-between border-b border-line px-5 py-4">
              <h2 className="text-lg font-bold">Related resources ({vpc.related.length})</h2>
              <button onClick={() => setOpen(false)} aria-label="Close" className="rounded p-1 hover:bg-black/5"><X size={20} /></button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-3">
              {groupBy(vpc.related, (r) => r.type).map(([type, items]) => (
                <div key={type} className="mb-4">
                  <h3 className="text-sm font-bold">{type}s ({items.length})</h3>
                  <ul className="mt-1 divide-y divide-line">
                    {items.map((r) => (
                      <li key={r.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                        <Link href={r.href} className="min-w-0 truncate text-link hover:underline">
                          {r.name || r.id}
                          {r.name && <span className="block text-xs text-muted">{r.id}</span>}
                        </Link>
                        <StatusText state={r.state} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {vpc.related.length === 0 && <p className="text-sm text-muted">No related resources.</p>}
            </div>
          </aside>
        </div>
      )}
    </>
  );
}

export function groupBy<T>(items: T[], key: (t: T) => string): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const i of items) map.set(key(i), [...(map.get(key(i)) ?? []), i]);
  return [...map.entries()];
}

/* ---------------- Integrations ---------------- */

function IntegrationsTab({ vpc }: { vpc: VpcView }) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(true);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState(`${vpc.name || "vpc"}-monitor`);
  const [error, setError] = useState<string | null>(null);

  async function setMonitor(monitor: string | null) {
    const res = await send(`/api/vpc/${vpc.id}`, "PATCH", { op: "monitor", monitor });
    if (!res.ok) return setError(res.error ?? "Couldn't update the monitor.");
    setError(null);
    setAdding(false);
    router.refresh();
  }

  return (
    <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
      <div className="flex flex-wrap items-start gap-3">
        <button onClick={() => setExpanded((e) => !e)} className="flex items-center gap-1.5 text-lg font-bold" aria-expanded={expanded}>
          {expanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
          Rivan Internet Monitor <span className="font-normal text-muted">({vpc.internetMonitor ? 1 : 0})</span>
        </button>
        <div className="ml-auto flex gap-2">
          <button className={`${btn} px-2`} aria-label="Refresh" onClick={() => router.refresh()}><RotateCw size={16} /></button>
          <span className={`${btn} cursor-default`}>Learn more <ExternalLink size={14} /></span>
        </div>
      </div>
      {expanded && (
        <div className="mt-1 text-sm">
          <p className="text-[#414d5c]">
            Add this resource to a new (or existing) monitor to quickly see internet performance and availability issues,
            and pinpoint affected locations and providers.
          </p>
          <ErrorAlert message={error} />
          {vpc.internetMonitor ? (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <span>Monitored by <b>{vpc.internetMonitor}</b></span>
              <StatusText state="active" />
              <button className={btn} onClick={() => setMonitor(null)}>Remove from monitor</button>
            </div>
          ) : adding ? (
            <form
              className="mt-3 flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setMonitor(name);
              }}
            >
              <label className="text-sm font-bold">
                Monitor name
                <input className={`${field} mt-1 w-72 font-normal`} value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <button type="button" className={btn} onClick={() => setAdding(false)}>Cancel</button>
              <button className={btnPrimary}>Add</button>
            </form>
          ) : (
            <>
              <p className="mt-3">This resource is not associated with a monitor in Rivan Internet Monitor.</p>
              <button className={`${btn} mt-2`} onClick={() => setAdding(true)}>Add resource to monitor</button>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/* ---------------- Actions menu ---------------- */

export function VpcActionsMenu({ vpc, onDeleted }: { vpc: VpcView | null; onDeleted?: () => void }) {
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<"settings" | "tags" | "delete" | null>(null);
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false));
  const item = (label: string, d: typeof dialog) => (
    <button
      disabled={!vpc}
      onClick={() => {
        setOpen(false);
        setDialog(d);
      }}
      className="block w-full px-3 py-1.5 text-left text-sm hover:bg-[#f3f3f7] disabled:text-[#8c8c94] disabled:hover:bg-white"
    >
      {label}
    </button>
  );
  return (
    <div ref={ref} className="relative">
      <button className={btn} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        Actions <ChevronDown size={15} />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-52 rounded-lg border border-line bg-white py-1 shadow-lg">
          {item("Edit VPC settings", "settings")}
          {item("Manage tags", "tags")}
          <div className="my-1 border-t border-line" />
          {item("Delete VPC", "delete")}
        </div>
      )}
      {vpc && dialog === "tags" && <ManageTagsModal vpc={vpc} onClose={() => setDialog(null)} />}
      {vpc && dialog === "settings" && <EditSettingsModal vpc={vpc} onClose={() => setDialog(null)} />}
      {vpc && dialog === "delete" && <DeleteVpcModal vpc={vpc} onClose={() => setDialog(null)} onDeleted={onDeleted} />}
    </div>
  );
}

function EditSettingsModal({ vpc, onClose }: { vpc: VpcView; onClose: () => void }) {
  const router = useRouter();
  const [dnsResolution, setRes] = useState(vpc.dnsResolution);
  const [dnsHostnames, setHost] = useState(vpc.dnsHostnames);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    const res = await send(`/api/vpc/${vpc.id}`, "PATCH", { op: "settings", dnsHostnames, dnsResolution });
    if (!res.ok) return setError(res.error ?? "Couldn't save settings.");
    router.refresh();
    onClose();
  }
  return (
    <Modal
      title="Edit VPC settings"
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} onClick={save}>Save</button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <KeyValue label="VPC ID">{vpc.id}</KeyValue>
      <h3 className="mt-4 text-sm font-bold">DNS settings</h3>
      <label className="mt-2 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={dnsResolution} onChange={(e) => { setRes(e.target.checked); if (!e.target.checked) setHost(false); }} />
        Enable DNS resolution
      </label>
      <label className="mt-2 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={dnsHostnames} disabled={!dnsResolution} onChange={(e) => setHost(e.target.checked)} />
        Enable DNS hostnames
      </label>
    </Modal>
  );
}

function DeleteVpcModal({ vpc, onClose, onDeleted }: { vpc: VpcView; onClose: () => void; onDeleted?: () => void }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    setBusy(true);
    const res = await send(`/api/vpc/${vpc.id}`, "DELETE");
    setBusy(false);
    if (!res.ok) return setError(res.error ?? "Couldn't delete the VPC.");
    onClose();
    if (onDeleted) onDeleted();
    else router.push("/console/vpc/vpcs");
    router.refresh();
  }
  return (
    <Modal
      title="Delete VPC"
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={busy || confirm !== "delete"} onClick={remove}>Delete</button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm">
        Delete <b>{vpc.id}</b>{vpc.name && <> / {vpc.name}</>}? This also deletes these resources and can&apos;t be undone:
      </p>
      <ul className="mt-2 max-h-48 list-disc overflow-y-auto pl-5 text-sm text-[#414d5c]">
        {vpc.related.map((r) => (
          <li key={r.id}>{r.type}: {r.name ? `${r.name} (${r.id})` : r.id}</li>
        ))}
      </ul>
      <label className="mt-4 block text-sm">
        To confirm, type <b>delete</b>
        <input className={`${field} mt-1`} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="delete" />
      </label>
    </Modal>
  );
}

/* ---------------- Small shared pieces ---------------- */

export function FilterBar({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="relative block w-full max-w-xl">
        <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
        <input
          className={`${field} pl-8 italic placeholder:text-[#656871]`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
        />
      </label>
      <div className="ml-auto flex items-center gap-3 text-muted">
        <ChevronLeft size={16} />
        <span className="text-sm font-bold text-[#0f141a]">1</span>
        <ChevronRight size={16} />
        <Settings size={16} className="text-[#0f141a]" />
      </div>
    </div>
  );
}

export function SimpleTable({ head, rows, empty }: { head: string[]; rows: ReactNode[][]; empty: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-line text-left">
            {head.map((h) => (
              <th key={h} className="py-2 pr-4 font-bold">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-line last:border-0">
              {r.map((c, j) => (
                <td key={j} className="py-2 pr-4">{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <p className="py-4 text-center text-sm text-muted">{empty}</p>}
    </div>
  );
}
