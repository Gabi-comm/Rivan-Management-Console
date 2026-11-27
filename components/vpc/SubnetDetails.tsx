"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Info, RotateCw, XCircle } from "lucide-react";
import type { AclRule, RouteRow, SubnetView } from "@/lib/network-views";
import { ActionsMenu } from "./SplitList";
import { CreateFlowLogModal, FilterBar, FlowLogsTab, ManageTagsModal, RelatedTab, SimpleTable, TagsTab } from "./VpcDetails";
import { CopyButton, ErrorAlert, KeyValue, Modal, OffText, Panel, StatusText, Tabs, send } from "./ui";
import { btn, btnPrimary, field, fieldError } from "./styles";

const dash = "–";
const ul = "underline decoration-1 underline-offset-2 hover:text-link";

function Copyable({ value }: { value: string }) {
  return (
    <span className="inline-flex items-start gap-1.5 break-all">
      <CopyButton value={value} label="" />
      {value}
    </span>
  );
}

/* ---------------- Details ---------------- */

export function SubnetDetailsGrid({ s }: { s: SubnetView }) {
  const cols: [string, ReactNode][][] = [
    [
      ["Subnet ID", <Copyable key="a" value={s.id} />],
      ["IPv4 CIDR", <Copyable key="b" value={s.cidr} />],
      ["Availability Zone", <Copyable key="c" value={`${s.azId} (${s.az})`} />],
      ["Network ACL", s.nacl ? <Link key="d" className={ul} href={`/console/vpc/network-acls?vpc=${s.vpcId}`}>{s.nacl.id}</Link> : dash],
      ["Auto-assign IPv6 address", "No"],
      ["IPv4 CIDR reservations", s.reservations.length ? s.reservations.map((r) => r.cidr).join(", ") : dash],
      ["Resource name DNS A record", s.dnsA ? "Enabled" : "Disabled"],
    ],
    [
      ["Subnet ARN", <Copyable key="a" value={s.arn} />],
      ["Available IPv4 addresses", <Copyable key="b" value={String(s.availableIps)} />],
      ["Network border group", <Copyable key="c" value={s.region} />],
      ["Automated internet firewall connectivity type", dash],
      ["Auto-assign customer-owned IPv4 address", "No"],
      ["IPv6 CIDR reservations", dash],
      ["Resource name DNS AAAA record", "Disabled"],
    ],
    [
      ["State", <StatusText key="a" state={s.state} />],
      ["IPv6 CIDR", dash],
      ["VPC", <Link key="c" className={ul} href={`/console/vpc/vpcs/${s.vpcId}`}>{s.vpcId}{s.vpcName && ` | ${s.vpcName}`}</Link>],
      ["Default subnet", "No"],
      ["Customer-owned IPv4 pool", dash],
      ["IPv6-only", "No"],
      ["DNS64", "Disabled"],
    ],
    [
      ["Block Public Access", <OffText key="a" />],
      ["IPv6 CIDR association ID", dash],
      [
        "Route table",
        s.routeTable ? (
          <Link key="c" className={ul} href={`/console/vpc/route-tables?id=${s.routeTable.id}`}>
            {s.routeTable.id}
            {s.routeTable.name && ` | ${s.routeTable.name}`}
          </Link>
        ) : dash,
      ],
      ["Auto-assign public IPv4 address", s.mapPublicIp ? "Yes" : "No"],
      ["Outpost ID", dash],
      ["Hostname type", s.hostnameType === "ip-name" ? "IP name" : "Resource name"],
      ["Owner", <Copyable key="g" value={s.ownerId} />],
    ],
  ];
  return (
    <div className="grid gap-y-4 sm:grid-cols-2 xl:grid-cols-4">
      {cols.map((col, i) => (
        <div key={i} className={`space-y-4 xl:px-5 ${i > 0 ? "xl:border-l xl:border-line" : "xl:pl-0"}`}>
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

/* ---------------- Tabs ---------------- */

type Dialog =
  | "flow-log"
  | "settings"
  | "route-table"
  | "nacl"
  | "reservations"
  | "share"
  | "tags"
  | "delete"
  | null;

const TABS = [
  { id: "details", label: "Details" },
  { id: "flow-logs", label: "Flow logs" },
  { id: "route-table", label: "Route table" },
  { id: "nacl", label: "Network ACL" },
  { id: "reservations", label: "CIDR reservations" },
  { id: "sharing", label: "Sharing" },
  { id: "tags", label: "Tags" },
  { id: "related", label: "Related resources" },
];

export function SubnetTabs({ s, withDetails = true, initialTab }: { s: SubnetView; withDetails?: boolean; initialTab?: string }) {
  const tabs = withDetails ? TABS : TABS.slice(1);
  const [tab, setTab] = useState(initialTab && tabs.some((t) => t.id === initialTab) ? initialTab : tabs[0].id);
  const [dialog, setDialog] = useState<Dialog>(null);
  return (
    <div>
      <Tabs tabs={tabs} active={tab} onChange={setTab} />
      <div className="mt-4">
        {tab === "details" && (
          <Panel title="Details">
            <SubnetDetailsGrid s={s} />
          </Panel>
        )}
        {tab === "flow-logs" && <FlowLogsTab vpc={s} />}
        {tab === "route-table" && <RouteTableTab s={s} onReplace={() => setDialog("route-table")} />}
        {tab === "nacl" && <NaclTab s={s} onReplace={() => setDialog("nacl")} />}
        {tab === "reservations" && <ReservationsTab s={s} onEdit={() => setDialog("reservations")} />}
        {tab === "sharing" && <SharingTab s={s} onShare={() => setDialog("share")} />}
        {tab === "tags" && <TagsTab vpc={s} />}
        {tab === "related" && <RelatedTab vpc={s} />}
      </div>
      <SubnetDialogs s={s} dialog={dialog} onClose={() => setDialog(null)} />
    </div>
  );
}

export function RoutesTable({ routes }: { routes: RouteRow[] }) {
  const [q, setQ] = useState("");
  const rows = routes.filter((r) => `${r.destination} ${r.target}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <FilterBar value={q} onChange={setQ} placeholder="Filter routes" />
      <div className="mt-2">
        <SimpleTable
          head={["Destination", "Target", "Status", "Propagated", "Route Origin"]}
          rows={rows.map((r) => [
            r.destination,
            r.targetHref ? <Link key="t" className={ul} href={r.targetHref}>{r.target}</Link> : r.target,
            <StatusText key="s" state={r.state} />,
            "No",
            r.origin,
          ])}
          empty="No routes"
        />
      </div>
    </>
  );
}

function RouteTableTab({ s, onReplace }: { s: SubnetView; onReplace: () => void }) {
  const rt = s.routeTable;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-bold">
          Route table:{" "}
          {rt ? (
            <Link className={`text-sm font-bold ${ul}`} href={`/console/vpc/route-tables?id=${rt.id}`}>
              {rt.id}
              {rt.name && ` / ${rt.name}`}
            </Link>
          ) : (
            dash
          )}
        </h2>
        <div className="ml-auto flex gap-2">
          {rt && (
            <Link href={`/console/vpc/route-tables?id=${rt.id}&tab=routes`} className={btn}>
              Edit routes
            </Link>
          )}
          <button className={btn} onClick={onReplace}>Replace route table</button>
        </div>
      </div>
      {rt && !rt.explicit && (
        <Banner>This subnet has no explicit association, so it uses the VPC&apos;s main route table.</Banner>
      )}
      <Panel title="Routes" count={`(${rt?.routes.length ?? 0})`}>
        <RoutesTable routes={rt?.routes ?? []} />
      </Panel>
    </div>
  );
}

function Banner({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border-l-4 border-link bg-[#f0f7ff] px-4 py-3 text-sm">
      <Info size={16} className="shrink-0 text-link" />
      {children}
    </div>
  );
}

function AclTable({ title, rules, dir, vpcId }: { title: string; rules: AclRule[]; dir: "Source" | "Destination"; vpcId: string }) {
  const [q, setQ] = useState("");
  const rows = rules.filter((r) => JSON.stringify(r).toLowerCase().includes(q.toLowerCase()));
  return (
    <Panel
      title={title}
      count={`(${rules.length})`}
      actions={
        <Link href={`/console/vpc/network-acls?vpc=${vpcId}`} className={btn}>
          Edit {title.toLowerCase()}
        </Link>
      }
    >
      <FilterBar value={q} onChange={setQ} placeholder={`Filter ${title.toLowerCase()}`} />
      <div className="mt-2">
        <SimpleTable
          head={["Rule number", "Type", "Protocol", "Port range", dir, "Allow/Deny"]}
          rows={rows.map((r) => [
            String(r.rule),
            r.protocol === "All" ? "All traffic" : r.protocol,
            r.protocol,
            r.port,
            r.source ?? dash,
            r.action === "Allow" ? (
              <StatusText key="a" state="Allow" ok />
            ) : (
              <span key="d" className="inline-flex items-center gap-1 text-[#db0000]">
                <XCircle size={14} /> Deny
              </span>
            ),
          ])}
          empty="No rules"
        />
      </div>
    </Panel>
  );
}

function NaclTab({ s, onReplace }: { s: SubnetView; onReplace: () => void }) {
  const acl = s.nacl;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-bold">
          Network ACL:{" "}
          {acl ? (
            <Link className={`text-sm font-bold ${ul}`} href={`/console/vpc/network-acls?vpc=${s.vpcId}`}>
              {acl.id}
            </Link>
          ) : (
            dash
          )}
        </h2>
        <button className={`${btn} ml-auto`} onClick={onReplace}>Replace network ACL</button>
      </div>
      {acl?.isDefault && <Banner>This subnet uses the VPC&apos;s default network ACL.</Banner>}
      <AclTable title="Inbound rules" rules={acl?.inbound ?? []} dir="Source" vpcId={s.vpcId} />
      <AclTable title="Outbound rules" rules={acl?.outbound ?? []} dir="Destination" vpcId={s.vpcId} />
    </div>
  );
}

function ReservationsTab({ s, onEdit }: { s: SubnetView; onEdit: () => void }) {
  const [q, setQ] = useState("");
  const rows = s.reservations.filter((r) => `${r.id} ${r.cidr} ${r.type}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-3">
      <Panel title="IPv4 CIDR reservations" count={`(${s.reservations.length})`} actions={<button className={btn} onClick={onEdit}>Edit CIDR reservations</button>}>
        <FilterBar value={q} onChange={setQ} placeholder="Filter reservations" />
        <div className="mt-2">
          <SimpleTable
            head={["CIDR reservation ID", "CIDR", "Reservation type", "Description"]}
            rows={rows.map((r) => [r.id, r.cidr, r.type === "prefix" ? "Prefix" : "Explicit", r.description || dash])}
            empty="You have no IPv4 CIDR reservations"
          />
        </div>
      </Panel>
      <Panel title="IPv6 CIDR reservations" count="(0)" actions={<button className={btn} disabled>Edit CIDR reservations</button>}>
        <SimpleTable head={["CIDR reservation ID", "CIDR", "Reservation type"]} rows={[]} empty="You have no IPv6 CIDR reservations" />
      </Panel>
    </div>
  );
}

function SharingTab({ s, onShare }: { s: SubnetView; onShare: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const rows = s.shares.filter((r) => `${r.name} ${r.principal}`.toLowerCase().includes(q.toLowerCase()));
  async function unshare() {
    const res = await send(s.apiUrl, "PATCH", { op: "unshare", ids: sel });
    if (!res.ok) return setError(res.error ?? "Couldn't stop sharing.");
    setSel([]);
    router.refresh();
  }
  return (
    <Panel
      title="Resource sharing"
      actions={
        <>
          <button className={`${btn} px-2`} aria-label="Refresh" onClick={() => router.refresh()}><RotateCw size={16} /></button>
          <ActionsMenu items={[{ label: `Stop sharing${sel.length ? ` (${sel.length})` : ""}`, disabled: !sel.length, onClick: unshare }]} />
          <button className={btnPrimary} onClick={onShare}>Share subnet</button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <FilterBar value={q} onChange={setQ} placeholder="Filter resource share" />
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[800px] text-sm">
          <thead>
            <tr className="border-b border-line text-left">
              <th className="w-10" aria-label="Select" />
              {["Name", "Resource share ARN", "Shared with", "Status", "Created at", "Last update"].map((h) => (
                <th key={h} className="py-2 pr-4 font-bold">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-line">
                <td className="py-2">
                  <input type="checkbox" aria-label={`Select ${r.name}`} checked={sel.includes(r.id)} onChange={() => setSel((x) => (x.includes(r.id) ? x.filter((i) => i !== r.id) : [...x, r.id]))} />
                </td>
                <td className="py-2 pr-4">{r.name}</td>
                <td className="pr-4">arn:rivan:ram:{s.region}:{s.ownerId}:resource-share/{r.id}</td>
                <td className="pr-4">{r.principal}</td>
                <td className="pr-4"><StatusText state="associated" /></td>
                <td className="pr-4">{new Date(r.createdAt).toLocaleString()}</td>
                <td className="pr-4">{new Date(r.updatedAt).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <div className="py-6 text-center text-sm">
            <p className="font-bold">This resource is not part of any resource share.</p>
            <button className={`${btn} mt-2`} onClick={onShare}>Share subnet</button>
          </div>
        )}
      </div>
    </Panel>
  );
}

/* ---------------- Actions + dialogs ---------------- */

export function SubnetActions({ selected, onDeleted }: { selected: SubnetView[]; onDeleted?: () => void }) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const one = selected.length === 1 ? selected[0] : null;
  const single = (label: string, d: Dialog) => ({ label, disabled: !one, onClick: () => setDialog(d) });
  return (
    <>
      <ActionsMenu
        items={[
          { label: "View details", disabled: !one, href: one ? `/console/vpc/subnets/${one.id}` : undefined },
          single("Create flow log", "flow-log"),
          single("Edit subnet settings", "settings"),
          { label: "Edit IPv6 CIDRs", disabled: true },
          single("Replace network ACL", "nacl"),
          single("Replace route table", "route-table"),
          single("Edit CIDR reservations", "reservations"),
          single("Share subnet", "share"),
          single("Manage tags", "tags"),
          { label: `Delete subnet${selected.length > 1 ? "s" : ""}`, disabled: !selected.length, onClick: () => setDialog("delete") },
          "divider",
          { heading: "Security" },
          { label: "Create automated internet firewall", disabled: true },
          { label: "View automated internet firewall deployments", disabled: true },
        ]}
      />
      {dialog === "delete" && <DeleteSubnetsModal subnets={selected} onClose={() => setDialog(null)} onDeleted={onDeleted} />}
      {one && dialog !== "delete" && <SubnetDialogs s={one} dialog={dialog} onClose={() => setDialog(null)} />}
    </>
  );
}

function SubnetDialogs({ s, dialog, onClose }: { s: SubnetView; dialog: Dialog; onClose: () => void }) {
  switch (dialog) {
    case "flow-log":
      return <CreateFlowLogModal vpc={s} onClose={onClose} />;
    case "tags":
      return <ManageTagsModal vpc={s} onClose={onClose} />;
    case "settings":
      return <SettingsModal s={s} onClose={onClose} />;
    case "route-table":
      return <ReplaceModal s={s} kind="route-table" onClose={onClose} />;
    case "nacl":
      return <ReplaceModal s={s} kind="nacl" onClose={onClose} />;
    case "reservations":
      return <ReservationsModal s={s} onClose={onClose} />;
    case "share":
      return <ShareModal s={s} onClose={onClose} />;
    case "delete":
      return <DeleteSubnetsModal subnets={[s]} onClose={onClose} />;
    default:
      return null;
  }
}

function useSubmit(url: string, onDone: () => void) {
  const router = useRouter();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  async function submit(body: object, method = "PATCH") {
    setBusy(true);
    const res = await send(url, method, body);
    setBusy(false);
    if (!res.ok) {
      setErrors(res.errors ?? { form: res.error ?? "Something went wrong." });
      return false;
    }
    setErrors({});
    router.refresh();
    onDone();
    return true;
  }
  return { submit, errors, busy, setErrors };
}

function SettingsModal({ s, onClose }: { s: SubnetView; onClose: () => void }) {
  const [mapPublicIp, setMap] = useState(s.mapPublicIp);
  const [hostnameType, setHost] = useState(s.hostnameType);
  const [dnsA, setDnsA] = useState(s.dnsA);
  const { submit, errors, busy } = useSubmit(s.apiUrl, onClose);
  return (
    <Modal
      title="Edit subnet settings"
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={busy} onClick={() => submit({ op: "settings", mapPublicIp, hostnameType, dnsA, dnsAAAA: false })}>Save</button>
        </>
      }
    >
      <ErrorAlert message={errors.form ?? errors.hostnameType} />
      <KeyValue label="Subnet ID">{s.id}</KeyValue>
      <h3 className="mt-4 text-sm font-bold">Auto-assign IP settings</h3>
      <label className="mt-2 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={mapPublicIp} onChange={(e) => setMap(e.target.checked)} />
        Enable auto-assign public IPv4 address
      </label>
      <label className="mt-1 flex items-center gap-2 text-sm text-[#8c8c94]">
        <input type="checkbox" disabled /> Enable auto-assign IPv6 address (this subnet has no IPv6 CIDR)
      </label>
      <h3 className="mt-4 text-sm font-bold">Resource-based name (RBN) settings</h3>
      <p className="text-xs text-muted">Hostname type for EC2 instances launched in this subnet.</p>
      {(["ip-name", "resource-name"] as const).map((h) => (
        <label key={h} className="mt-1 flex items-center gap-2 text-sm">
          <input type="radio" checked={hostnameType === h} onChange={() => setHost(h)} />
          {h === "ip-name" ? "IP name" : "Resource name"}
        </label>
      ))}
      <label className="mt-2 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={dnsA} onChange={(e) => setDnsA(e.target.checked)} />
        Enable DNS hostname IPv4 (A record) requests
      </label>
    </Modal>
  );
}

function ReplaceModal({ s, kind, onClose }: { s: SubnetView; kind: "route-table" | "nacl"; onClose: () => void }) {
  const isRt = kind === "route-table";
  const options = isRt ? s.routeTableOptions : s.naclOptions;
  const current = isRt ? s.routeTable?.id : s.nacl?.id;
  const [value, setValue] = useState(current ?? options[0]?.id ?? "");
  const { submit, errors, busy } = useSubmit(s.apiUrl, onClose);
  return (
    <Modal
      title={isRt ? "Edit route table association" : "Edit network ACL association"}
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button
            className={btnPrimary}
            disabled={busy || !value}
            onClick={() => submit(isRt ? { op: "replace-route-table", routeTableId: value } : { op: "replace-nacl", networkAclId: value })}
          >
            Save
          </button>
        </>
      }
    >
      <ErrorAlert message={errors.form ?? errors.routeTableId ?? errors.networkAclId ?? errors.subnet} />
      <KeyValue label="Subnet ID">{s.id}</KeyValue>
      <label className="mt-4 block text-sm font-bold">
        {isRt ? "Route table ID" : "Network ACL ID"}
        <select className={`${field} mt-1 font-normal`} value={value} onChange={(e) => setValue(e.target.value)}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </select>
      </label>
      {isRt && (
        <p className="mt-2 text-xs text-muted">
          Picking a table creates an explicit association. Traffic follows that table&apos;s routes right away.
        </p>
      )}
    </Modal>
  );
}

function ReservationsModal({ s, onClose }: { s: SubnetView; onClose: () => void }) {
  const [cidr, setCidr] = useState("");
  const [type, setType] = useState<"prefix" | "explicit">("prefix");
  const [description, setDescription] = useState("");
  const { submit, errors, busy } = useSubmit(s.apiUrl, () => {
    setCidr("");
    setDescription("");
  });
  return (
    <Modal title="Edit CIDR reservations" wide onClose={onClose} footer={<button className={btnPrimary} onClick={onClose}>Close</button>}>
      <ErrorAlert message={errors.form ?? errors.type} />
      <p className="text-sm text-muted">
        Reserve a block of this subnet ({s.cidr}). <b>Prefix</b> reservations hold addresses for prefix delegation; <b>explicit</b> ones are assigned only by you.
      </p>
      <table className="mt-3 w-full text-sm">
        <thead>
          <tr className="border-b border-line text-left">
            {["CIDR", "Type", "Description", ""].map((h) => <th key={h} className="py-2 font-bold">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {s.reservations.map((r) => (
            <tr key={r.id} className="border-b border-line">
              <td className="py-2">{r.cidr}</td>
              <td>{r.type === "prefix" ? "Prefix" : "Explicit"}</td>
              <td>{r.description || dash}</td>
              <td className="text-right">
                <button className={btn} disabled={busy} onClick={() => submit({ op: "remove-reservation", id: r.id })}>Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {s.reservations.length === 0 && <p className="py-3 text-sm text-muted">No reservations yet.</p>}
      <form
        className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto_1fr_auto] sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          submit({ op: "add-reservation", cidr, type, description });
        }}
      >
        <label className="text-sm font-bold">
          IPv4 CIDR
          <input className={`${field} mt-1 font-normal ${errors.cidr ? fieldError : ""}`} value={cidr} onChange={(e) => setCidr(e.target.value)} placeholder={s.cidr.replace(/\/\d+$/, "/28")} />
        </label>
        <label className="text-sm font-bold">
          Type
          <select className={`${field} mt-1 font-normal`} value={type} onChange={(e) => setType(e.target.value as "prefix" | "explicit")}>
            <option value="prefix">Prefix</option>
            <option value="explicit">Explicit</option>
          </select>
        </label>
        <label className="text-sm font-bold">
          Description <span className="font-normal italic text-muted">- optional</span>
          <input className={`${field} mt-1 font-normal`} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <button className={btn} disabled={busy || !cidr.trim()}>Add reservation</button>
      </form>
      {errors.cidr && <p className="mt-1 text-sm text-[#db0000]">{errors.cidr}</p>}
    </Modal>
  );
}

function ShareModal({ s, onClose }: { s: SubnetView; onClose: () => void }) {
  const [name, setName] = useState(`${s.name || s.id}-share`);
  const [principal, setPrincipal] = useState("");
  const { submit, errors, busy } = useSubmit(s.apiUrl, onClose);
  return (
    <Modal
      title="Share subnet"
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={busy} onClick={() => submit({ op: "share", name, principal })}>Share subnet</button>
        </>
      }
    >
      <ErrorAlert message={errors.form} />
      <p className="text-sm text-muted">Let another Rivan account launch resources into {s.name || s.id}.</p>
      <label className="mt-4 block text-sm font-bold">
        Resource share name
        <input className={`${field} mt-1 font-normal ${errors.name ? fieldError : ""}`} value={name} onChange={(e) => setName(e.target.value)} />
        {errors.name && <span className="mt-1 block font-normal text-[#db0000]">{errors.name}</span>}
      </label>
      <label className="mt-4 block text-sm font-bold">
        Rivan account ID to share with
        <input className={`${field} mt-1 font-normal ${errors.principal ? fieldError : ""}`} value={principal} onChange={(e) => setPrincipal(e.target.value)} placeholder="123456789012" inputMode="numeric" />
        {errors.principal && <span className="mt-1 block font-normal text-[#db0000]">{errors.principal}</span>}
      </label>
    </Modal>
  );
}

function DeleteSubnetsModal({ subnets, onClose, onDeleted }: { subnets: SubnetView[]; onClose: () => void; onDeleted?: () => void }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function remove() {
    setBusy(true);
    const res = await send("/api/vpc/subnets", "DELETE", { ids: subnets.map((s) => s.id) });
    setBusy(false);
    if (!res.ok) return setError(res.error ?? "Couldn't delete.");
    onClose();
    onDeleted?.();
    if (!onDeleted) router.push("/console/vpc/subnets");
    router.refresh();
  }
  return (
    <Modal
      title={`Delete subnet${subnets.length > 1 ? "s" : ""}`}
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={busy || confirm !== "delete"} onClick={remove}>Delete</button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm">Delete these subnets? This can&apos;t be undone.</p>
      <ul className="mt-2 list-disc pl-5 text-sm text-[#414d5c]">
        {subnets.map((s) => (
          <li key={s.id}>{s.id}{s.name && ` / ${s.name}`} ({s.cidr})</li>
        ))}
      </ul>
      <label className="mt-4 block text-sm">
        To confirm, type <b>delete</b>
        <input className={`${field} mt-1`} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="delete" />
      </label>
    </Modal>
  );
}
