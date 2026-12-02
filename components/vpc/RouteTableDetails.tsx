"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type MouseEvent, type ReactNode } from "react";
import type { RouteTableView } from "@/lib/network-views";
import { ActionsMenu, SplitList, type Column } from "./SplitList";
import { RoutesTable } from "./SubnetDetails";
import { FilterNote } from "./SubnetList";
import { FilterBar, ManageTagsModal, RelatedTab, SimpleTable, TagsTab } from "./VpcDetails";
import { CopyButton, ErrorAlert, KeyValue, Modal, Panel, StatusText, Tabs, send } from "./ui";
import { btn, btnPrimary, field, fieldError } from "./styles";

const dash = "–";
const TARGET_KIND: Record<RouteTableView["targetOptions"][number]["kind"], string> = {
  igw: "Internet Gateway", nat: "NAT Gateway", endpoint: "Gateway Endpoint", pcx: "Peering Connection",
  tgw: "Transit Gateway", firewall: "Gateway Load Balancer Endpoint (Network Firewall)",
};
const ul = "underline decoration-1 underline-offset-2 hover:text-link";
const stop = (e: MouseEvent) => e.stopPropagation();

type Dialog = "routes" | "associations" | "edge" | "main" | "tags" | "delete" | null;

/* ---------------- List ---------------- */

const COLUMNS: Column<RouteTableView>[] = [
  ["Name", (r) => r.name || dash],
  ["Route table ID", (r) => <Link className={ul} href={`/console/vpc/route-tables/${r.id}`} onClick={stop}>{r.id}</Link>],
  [
    "Explicit subnet associations",
    (r) =>
      r.explicitSubnets.length === 0
        ? dash
        : r.explicitSubnets.length === 1
          ? r.explicitSubnets[0].id
          : <span className="border-b border-dashed border-current">{r.explicitSubnets.length} subnets</span>,
  ],
  ["Edge associations", (r) => r.edgeIgw?.id ?? dash],
  ["Main", (r) => (r.main ? "Yes" : "No")],
  [
    "VPC",
    (r) => (
      <Link className={ul} href={`/console/vpc/vpcs/${r.vpcId}`} onClick={stop}>
        {r.vpcId}
        {r.vpcName && ` | ${r.vpcName}`}
      </Link>
    ),
  ],
  ["Owner ID", (r) => r.ownerId],
];

export function RouteTableList({ tables, initialId, initialTab, vpcFilter }: { tables: RouteTableView[]; initialId?: string; initialTab?: string; vpcFilter?: string }) {
  const items = vpcFilter ? tables.filter((t) => t.vpcId === vpcFilter) : tables;
  return (
    <SplitList
      title="Route tables"
      noun="route table"
      items={items}
      columns={COLUMNS}
      search={(r) => [r.name, r.id, r.vpcId, r.vpcName, ...r.explicitSubnets.map((s) => s.id), ...r.tags.map((t) => `${t.key}:${t.value}`)].join(" ")}
      actions={(sel, clear) => <RouteTableActions selected={sel} onDeleted={clear} />}
      createHref={`/console/vpc/route-tables/create${vpcFilter ? `?vpc=${vpcFilter}` : ""}`}
      createLabel="Create route table"
      initialId={initialId}
      filterNote={vpcFilter ? <FilterNote vpcId={vpcFilter} base="/console/vpc/route-tables" /> : undefined}
      pane={(r) => <RouteTableTabs r={r} initialTab={r.id === initialId ? initialTab : undefined} />}
    />
  );
}

/* ---------------- Details + tabs ---------------- */

export function RouteTableDetailsGrid({ r }: { r: RouteTableView }) {
  const cols: [string, ReactNode][][] = [
    [
      ["Route table ID", <span key="a" className="inline-flex gap-1.5"><CopyButton value={r.id} label="" />{r.id}</span>],
      ["VPC", <Link key="b" className={ul} href={`/console/vpc/vpcs/${r.vpcId}`}>{r.vpcId}{r.vpcName && ` | ${r.vpcName}`}</Link>],
    ],
    [
      ["Main", <span key="a" className="inline-flex gap-1.5"><CopyButton value={r.main ? "Yes" : "No"} label="" />{r.main ? "Yes" : "No"}</span>],
      ["Owner ID", <span key="b" className="inline-flex gap-1.5"><CopyButton value={r.ownerId} label="" />{r.ownerId}</span>],
    ],
    [
      [
        "Explicit subnet associations",
        r.explicitSubnets.length ? (
          <span key="a" className="space-y-1">
            {r.explicitSubnets.map((s) => (
              <Link key={s.id} className={`block ${ul}`} href={`/console/vpc/subnets?id=${s.id}`}>
                {s.id}{s.name && ` / ${s.name}`}
              </Link>
            ))}
          </span>
        ) : dash,
      ],
    ],
    [["Edge associations", r.edgeIgw ? r.edgeIgw.id : dash]],
  ];
  return (
    <div className="grid gap-y-4 sm:grid-cols-2 xl:grid-cols-4">
      {cols.map((col, i) => (
        <div key={i} className={`space-y-4 xl:px-5 ${i > 0 ? "xl:border-l xl:border-line" : "xl:pl-0"}`}>
          {col.map(([label, value]) => (
            <KeyValue key={label} label={label}>{value}</KeyValue>
          ))}
        </div>
      ))}
    </div>
  );
}

const TABS = [
  { id: "details", label: "Details" },
  { id: "routes", label: "Routes" },
  { id: "associations", label: "Subnet associations" },
  { id: "edge", label: "Edge associations" },
  { id: "propagation", label: "Route propagation" },
  { id: "tags", label: "Tags" },
  { id: "related", label: "Related resources" },
];

export function RouteTableTabs({ r, withDetails = true, initialTab }: { r: RouteTableView; withDetails?: boolean; initialTab?: string }) {
  const tabs = withDetails ? TABS : TABS.slice(1);
  const [tab, setTab] = useState(initialTab && tabs.some((t) => t.id === initialTab) ? initialTab : tabs[0].id);
  const [dialog, setDialog] = useState<Dialog>(null);
  return (
    <div>
      <Tabs tabs={tabs} active={tab} onChange={setTab} />
      <div className="mt-4">
        {tab === "details" && <Panel title="Details"><RouteTableDetailsGrid r={r} /></Panel>}
        {tab === "routes" && (
          <Panel
            title="Routes"
            count={`(${r.routes.length})`}
            actions={<button className={btn} onClick={() => setDialog("routes")}>Edit routes</button>}
          >
            <RoutesTable routes={r.routes} />
          </Panel>
        )}
        {tab === "associations" && <AssociationsTab r={r} onEdit={() => setDialog("associations")} />}
        {tab === "edge" && <EdgeTab r={r} onEdit={() => setDialog("edge")} />}
        {tab === "propagation" && (
          <Panel title="Route Propagation" count="(0)" actions={<button className={btn} disabled>Edit route propagation</button>}>
            <SimpleTable head={["Virtual Private Gateway", "Propagation"]} rows={[]} empty="No virtual private gateways. No virtual private gateways are allowed to update this route table." />
          </Panel>
        )}
        {tab === "tags" && <TagsTab vpc={r} />}
        {tab === "related" && <RelatedTab vpc={r} />}
      </div>
      <RouteTableDialogs r={r} dialog={dialog} onClose={() => setDialog(null)} />
    </div>
  );
}

function SubnetTable({ title, note, rows, empty, onEdit }: { title: string; note?: string; rows: { id: string; name: string; cidr: string }[]; empty: string; onEdit: () => void }) {
  const [q, setQ] = useState("");
  const shown = rows.filter((s) => `${s.id} ${s.name} ${s.cidr}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <Panel title={title} count={`(${rows.length})`} actions={<button className={btn} onClick={onEdit}>Edit subnet associations</button>}>
      {note && <p className="mb-2 text-sm text-[#414d5c]">{note}</p>}
      <FilterBar value={q} onChange={setQ} placeholder="Find subnet association" />
      <div className="mt-2">
        <SimpleTable
          head={["Name", "Subnet ID", "IPv4 CIDR", "IPv6 CIDR"]}
          rows={shown.map((s) => [s.name || dash, <Link key="l" className={ul} href={`/console/vpc/subnets?id=${s.id}`}>{s.id}</Link>, s.cidr, dash])}
          empty={empty}
        />
      </div>
    </Panel>
  );
}

function AssociationsTab({ r, onEdit }: { r: RouteTableView; onEdit: () => void }) {
  return (
    <div className="space-y-3">
      <SubnetTable title="Explicit subnet associations" rows={r.explicitSubnets} empty="No explicit subnet associations" onEdit={onEdit} />
      <SubnetTable
        title="Subnets without explicit associations"
        note="The following subnets have not been explicitly associated with any route tables and are therefore associated with the main route table:"
        rows={r.implicitSubnets}
        empty="No subnets without explicit associations. All your subnets are associated with a route table."
        onEdit={onEdit}
      />
    </div>
  );
}

function EdgeTab({ r, onEdit }: { r: RouteTableView; onEdit: () => void }) {
  return (
    <div className="space-y-3">
      <Panel title="Internet gateway association" count={`(${r.edgeIgw ? 1 : 0})`} actions={<button className={btn} onClick={onEdit}>Edit edge associations</button>}>
        <p className="mb-2 text-sm text-[#414d5c]">
          Route traffic that arrives through the internet gateway to an appliance before it reaches its destination in your VPC. Requires an internet gateway attached to this route table&apos;s VPC.
        </p>
        <SimpleTable
          head={["ID", "State", "VPC", "Owner"]}
          rows={r.edgeIgw ? [[r.edgeIgw.id, <StatusText key="s" state="attached" />, r.vpcId, r.ownerId]] : []}
          empty="No internet gateways. This route table isn't associated with an internet gateway."
        />
      </Panel>
      <Panel title="Virtual private gateway association" count="(0)" actions={<button className={btn} disabled>Edit edge associations</button>}>
        <p className="mb-2 text-sm text-[#414d5c]">
          Route traffic that arrives through the virtual private gateway to an appliance before it reaches its destination in your VPC.
        </p>
        <SimpleTable head={["ID", "State", "VPC", "ASN (Rivan side)"]} rows={[]} empty="No virtual private gateways. This route table isn't associated with a virtual private gateway." />
      </Panel>
    </div>
  );
}

/* ---------------- Actions + dialogs ---------------- */

export function RouteTableActions({ selected, onDeleted }: { selected: RouteTableView[]; onDeleted?: () => void }) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const one = selected.length === 1 ? selected[0] : null;
  const single = (label: string, d: Dialog, extraDisabled = false) => ({ label, disabled: !one || extraDisabled, onClick: () => setDialog(d) });
  return (
    <>
      <ActionsMenu
        items={[
          { label: "View details", disabled: !one, href: one ? `/console/vpc/route-tables/${one.id}` : undefined },
          single("Set main route table", "main", !!one?.main),
          single("Edit subnet associations", "associations"),
          single("Edit edge associations", "edge"),
          { label: "Edit route propagation", disabled: true },
          single("Edit routes", "routes"),
          single("Manage tags", "tags"),
          { label: `Delete route table${selected.length > 1 ? "s" : ""}`, disabled: !selected.length, onClick: () => setDialog("delete") },
        ]}
      />
      {dialog === "delete" && <DeleteModal tables={selected} onClose={() => setDialog(null)} onDeleted={onDeleted} />}
      {one && dialog !== "delete" && <RouteTableDialogs r={one} dialog={dialog} onClose={() => setDialog(null)} />}
    </>
  );
}

function RouteTableDialogs({ r, dialog, onClose }: { r: RouteTableView; dialog: Dialog; onClose: () => void }) {
  switch (dialog) {
    case "routes":
      return <EditRoutesModal r={r} onClose={onClose} />;
    case "associations":
      return <AssociationsModal r={r} onClose={onClose} />;
    case "edge":
      return <EdgeModal r={r} onClose={onClose} />;
    case "main":
      return <SetMainModal r={r} onClose={onClose} />;
    case "tags":
      return <ManageTagsModal vpc={r} onClose={onClose} />;
    case "delete":
      return <DeleteModal tables={[r]} onClose={onClose} />;
    default:
      return null;
  }
}

function usePatch(url: string, onDone: () => void) {
  const router = useRouter();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  async function patch(body: object) {
    setBusy(true);
    const res = await send(url, "PATCH", body);
    setBusy(false);
    if (!res.ok) return setErrors(res.errors ?? { form: res.error ?? "Something went wrong." });
    router.refresh();
    onDone();
  }
  return { patch, errors, busy };
}

function EditRoutesModal({ r, onClose }: { r: RouteTableView; onClose: () => void }) {
  const [routes, setRoutes] = useState(r.routes.map((x) => ({ destination: x.destination, target: x.target })));
  const { patch, errors, busy } = usePatch(r.apiUrl, onClose);
  const set = (i: number, k: "destination" | "target", v: string) => setRoutes((rs) => rs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const firstError = Object.values(errors)[0];
  return (
    <Modal
      title="Edit routes"
      wide
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={busy} onClick={() => patch({ op: "routes", routes })}>Save changes</button>
        </>
      }
    >
      <ErrorAlert message={firstError} />
      <div className="grid grid-cols-[1fr_1fr_auto] gap-2 text-sm font-bold">
        <span>Destination</span>
        <span>Target</span>
        <span />
      </div>
      {routes.map((x, i) => {
        const local = x.target === "local";
        const isPl = x.destination.startsWith("pl-");
        return (
          <div key={i} className="mt-2">
            <div className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
              <input
                className={`${field} ${errors[`route${i}`] ? fieldError : ""}`}
                value={x.destination}
                disabled={local || isPl}
                placeholder="0.0.0.0/0"
                onChange={(e) => set(i, "destination", e.target.value)}
                aria-label="Destination"
              />
              <select className={field} value={x.target} disabled={local} onChange={(e) => set(i, "target", e.target.value)} aria-label="Target">
                {local && <option value="local">local</option>}
                {!local && <option value="">Choose a target</option>}
                {!local &&
                  r.targetOptions
                    .filter((o) => (isPl ? o.kind === "endpoint" : o.kind !== "endpoint"))
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {TARGET_KIND[o.kind]}: {o.label}
                      </option>
                    ))}
              </select>
              <button className={btn} disabled={local} onClick={() => setRoutes((rs) => rs.filter((_, j) => j !== i))}>
                Remove
              </button>
            </div>
            {errors[`route${i}`] && <p className="mt-1 text-sm text-[#db0000]">{errors[`route${i}`]}</p>}
          </div>
        );
      })}
      <button className={`${btn} mt-3`} onClick={() => setRoutes((rs) => [...rs, { destination: "", target: "" }])}>
        Add route
      </button>
      {r.targetOptions.length === 0 && (
        <p className="mt-2 text-xs text-muted">This VPC has no gateways yet. Create one to route traffic outside the VPC.</p>
      )}
    </Modal>
  );
}

function AssociationsModal({ r, onClose }: { r: RouteTableView; onClose: () => void }) {
  const [ids, setIds] = useState(r.explicitSubnets.map((s) => s.id));
  const { patch, errors, busy } = usePatch(r.apiUrl, onClose);
  return (
    <Modal
      title="Edit subnet associations"
      wide
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={busy} onClick={() => patch({ op: "associations", subnetIds: ids })}>Save associations</button>
        </>
      }
    >
      <ErrorAlert message={Object.values(errors)[0]} />
      <p className="text-sm text-muted">Change which subnets are associated with {r.name || r.id}. A subnet can only have one explicit route table.</p>
      <table className="mt-3 w-full text-sm">
        <thead>
          <tr className="border-b border-line text-left">
            <th className="w-8" aria-label="Select" />
            {["Name", "Subnet ID", "IPv4 CIDR", "Route table ID"].map((h) => <th key={h} className="py-2 pr-3 font-bold">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {r.vpcSubnets.map((s) => (
            <tr key={s.id} className="border-b border-line">
              <td>
                <input type="checkbox" aria-label={`Associate ${s.id}`} checked={ids.includes(s.id)} onChange={() => setIds((x) => (x.includes(s.id) ? x.filter((i) => i !== s.id) : [...x, s.id]))} />
              </td>
              <td className="py-2 pr-3">{s.name || dash}</td>
              <td className="pr-3">{s.id}</td>
              <td className="pr-3">{s.cidr}</td>
              <td className="pr-3">{s.explicitTable ?? `Main (${s.routeTableId ?? dash})`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {r.vpcSubnets.length === 0 && <p className="py-3 text-sm text-muted">This VPC has no subnets.</p>}
    </Modal>
  );
}

function EdgeModal({ r, onClose }: { r: RouteTableView; onClose: () => void }) {
  const [igw, setIgw] = useState(r.edgeIgw?.id ?? "");
  const { patch, errors, busy } = usePatch(r.apiUrl, onClose);
  return (
    <Modal
      title="Edit edge associations"
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={busy} onClick={() => patch({ op: "edge", igwId: igw || null })}>Save changes</button>
        </>
      }
    >
      <ErrorAlert message={Object.values(errors)[0]} />
      <p className="text-sm text-muted">Associate an internet gateway so inbound traffic follows this route table (for example, to a firewall appliance).</p>
      <label className="mt-4 block text-sm font-bold">
        Internet gateway
        <select className={`${field} mt-1 font-normal`} value={igw} onChange={(e) => setIgw(e.target.value)}>
          <option value="">None</option>
          {r.vpcIgws.map((g) => <option key={g.id} value={g.id}>{g.name ? `${g.id} | ${g.name}` : g.id}</option>)}
        </select>
      </label>
    </Modal>
  );
}

function SetMainModal({ r, onClose }: { r: RouteTableView; onClose: () => void }) {
  const { patch, errors, busy } = usePatch(r.apiUrl, onClose);
  return (
    <Modal
      title="Set main route table"
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={busy} onClick={() => patch({ op: "set-main" })}>OK</button>
        </>
      }
    >
      <ErrorAlert message={Object.values(errors)[0]} />
      <p className="text-sm">
        Make <b>{r.name || r.id}</b> the main route table for {r.vpcId}? Subnets without an explicit association ({r.implicitSubnets.length}) will start using its routes.
      </p>
    </Modal>
  );
}

function DeleteModal({ tables, onClose, onDeleted }: { tables: RouteTableView[]; onClose: () => void; onDeleted?: () => void }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    const res = await send("/api/vpc/route-tables", "DELETE", { ids: tables.map((t) => t.id) });
    if (!res.ok) return setError(res.error ?? "Couldn't delete.");
    onClose();
    onDeleted?.();
    if (!onDeleted) router.push("/console/vpc/route-tables");
    router.refresh();
  }
  return (
    <Modal
      title={`Delete route table${tables.length > 1 ? "s" : ""}`}
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={confirm !== "delete"} onClick={remove}>Delete</button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm">Delete these route tables? This can&apos;t be undone.</p>
      <ul className="mt-2 list-disc pl-5 text-sm text-[#414d5c]">
        {tables.map((t) => <li key={t.id}>{t.id}{t.name && ` / ${t.name}`}{t.main && " (main)"}</li>)}
      </ul>
      <label className="mt-4 block text-sm">
        To confirm, type <b>delete</b>
        <input className={`${field} mt-1`} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="delete" />
      </label>
    </Modal>
  );
}

/* ---------------- Create ---------------- */

export function CreateRouteTableForm({ vpcs, initialVpc }: { vpcs: { id: string; name: string }[]; initialVpc?: string }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [vpcId, setVpcId] = useState(initialVpc && vpcs.some((v) => v.id === initialVpc) ? initialVpc : vpcs[0]?.id ?? "");
  const [tags, setTags] = useState<{ key: string; value: string }[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    const all = [...(name.trim() ? [{ key: "Name", value: name }] : []), ...tags];
    const res = await send("/api/vpc/route-tables", "POST", { vpcId, tags: all });
    setBusy(false);
    if (!res.ok) return setErrors(res.errors ?? { form: res.error ?? "Couldn't create the route table." });
    router.push(`/console/vpc/route-tables?id=${(res as { id?: string }).id}`);
    router.refresh();
  }
  return (
    <div className="mx-auto max-w-[1620px] px-4 pb-10 sm:px-6 xl:px-24">
      <h1 className="pt-3 text-2xl font-bold">Create route table <InfoLink topic="create-route-table" /></h1>
      <p className="mt-1 text-sm text-[#414d5c]">A route table specifies how packets are forwarded between the subnets within your VPC, the internet, and your VPN connection.</p>
      <div className="mt-3"><ErrorAlert message={errors.form ?? Object.values(errors)[0]} /></div>
      <section className="mt-2 space-y-4 rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <h2 className="text-lg font-bold">Route table settings</h2>
        <label className="block text-sm font-bold">
          Name - <span className="font-normal italic">optional</span>
          <span className="block text-xs font-normal text-[#414d5c]">Create a tag with a key of Name and a value that you specify.</span>
          <input className={`${field} mt-1 max-w-3xl font-normal`} value={name} placeholder="my-route-table-01" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="block text-sm font-bold">
          VPC
          <span className="block text-xs font-normal text-[#414d5c]">The VPC to use for this route table.</span>
          <select className={`${field} mt-1 max-w-3xl font-normal ${errors.vpcId ? fieldError : ""}`} value={vpcId} onChange={(e) => setVpcId(e.target.value)}>
            {vpcs.length === 0 && <option value="">No VPCs in this Region</option>}
            {vpcs.map((v) => <option key={v.id} value={v.id}>{v.name ? `${v.id} (${v.name})` : v.id}</option>)}
          </select>
        </label>
      </section>
      <section className="mt-4 rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <h2 className="text-lg font-bold">Tags</h2>
        <p className="text-sm text-[#414d5c]">A tag is a label that you assign to a Rivan resource. Each tag consists of a key and an optional value.</p>
        {tags.map((t, i) => (
          <div key={i} className="mt-2 flex flex-wrap gap-2">
            <input aria-label="Tag key" className={`${field} min-w-0 flex-1 ${errors[`tag${i + (name.trim() ? 1 : 0)}`] ? fieldError : ""}`} placeholder="Key" value={t.key} onChange={(e) => setTags((ts) => ts.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} />
            <input aria-label="Tag value" className={`${field} min-w-0 flex-1`} placeholder="Value - optional" value={t.value} onChange={(e) => setTags((ts) => ts.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
            <button className={btn} onClick={() => setTags((ts) => ts.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
        <button className={`${btn} mt-3`} disabled={tags.length >= 49} onClick={() => setTags((ts) => [...ts, { key: "", value: "" }])}>Add new tag</button>
        <p className="mt-1 text-xs text-muted">You can add {49 - tags.length} more tags.</p>
      </section>
      <div className="mt-4 flex justify-end gap-2">
        <Link href="/console/vpc/route-tables" className={`${btn} border-transparent`}>Cancel</Link>
        <button className={btnPrimary} disabled={busy || !vpcId} onClick={create}>{busy ? "Creating…" : "Create route table"}</button>
      </div>
    </div>
  );
}
