"use client";

import { InfoLink } from "@/components/console/InfoLink";
import { copyText } from "@/lib/clipboard";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { ChevronDown, ExternalLink, Info, Plus, X } from "lucide-react";
import { useDismiss } from "@/components/console/useDismiss";
import {
  NETWORK_SPECS, RULE_PRESETS, RULE_PROTOCOLS, defaultValues,
  type ActionDef, type DnsRule, type FieldDef, type NetworkType, type Option, type Options, type Rule, type Values,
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

export type ExtraTab = { id: string; label: string; badge?: string; content: ReactNode };

export function NetworkResourceList({
  type,
  columns,
  rows,
  options,
  note,
  title,
  mainTabLabel,
  tabs = [],
  cardDescription,
}: {
  type: NetworkType;
  columns: string[];
  rows: NetworkRow[];
  options: Options;
  note?: string;
  /** Card title when it differs from the page label (e.g. "Owned domain lists"). */
  title?: string;
  mainTabLabel?: string;
  tabs?: ExtraTab[];
  /** With tabs, the spec description moves to the page header and this goes on the card. */
  cardDescription?: string;
}) {
  const spec = NETWORK_SPECS[type];
  const [tab, setTab] = useState("main");
  const [bannerOpen, setBannerOpen] = useState(true);
  const [viewing, setViewing] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const tb = { copyArns: true, actions: true, ...spec.toolbar };
  const cardTitle = title ?? spec.label;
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
    copyText(arns);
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

  const tabStrip = tabs.length > 0 && (
    <>
    <h1 className="text-2xl font-bold">{spec.label}</h1>
    {spec.description && <p className="mt-1 text-sm text-[#414d5c]">{spec.description}</p>}
    <div role="tablist" className="mb-4 mt-4 flex flex-wrap border-b border-[#c6c6cd]">
      {[{ id: "main", label: mainTabLabel ?? spec.label, badge: undefined as string | undefined }, ...tabs].map((t, i) => (
        <div key={t.id} className="flex items-center">
          {i > 0 && <span className="h-5 w-px bg-[#c6c6cd]" />}
          <button
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`flex items-center gap-2 whitespace-nowrap border-b-[3px] px-5 pb-2 pt-2.5 text-sm font-bold ${
              tab === t.id ? "border-link text-link" : "border-transparent hover:text-link"
            }`}
          >
            {t.label}
            {t.badge && <span className="rounded-full bg-[#e6f2ff] px-2 py-0.5 text-[11px] font-semibold text-link">{t.badge}</span>}
          </button>
        </div>
      ))}
    </div>
    </>
  );
  const cardText = tabs.length ? cardDescription : spec.description;

  if (tab !== "main") {
    return (
      <>
        {tabStrip}
        {tabs.find((t) => t.id === tab)?.content}
      </>
    );
  }

  return (
    <>
      {tabStrip}
      {spec.banner && bannerOpen && (
        <div role="status" className="mb-4 flex items-start gap-3 rounded-lg border-l-4 border-link bg-[#f0f7ff] px-4 py-3 text-sm">
          <Info size={17} className="mt-0.5 shrink-0 text-link" />
          <p className="flex-1">{spec.banner}</p>
          <button onClick={() => setBannerOpen(false)} aria-label="Dismiss" className="rounded p-0.5 hover:bg-black/5">
            <X size={17} />
          </button>
        </div>
      )}
      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <div>
            <h2 className="text-xl font-bold">
              {cardTitle} <span className="font-normal text-muted">({selected ? `1/${visible.length}` : visible.length})</span>
              <InfoLink title={cardTitle} />
            </h2>
            {cardText && <p className="mt-0.5 text-sm text-[#414d5c]">{cardText}</p>}
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {tb.actions && (
              <span className="text-right text-xs leading-tight text-muted">
                Last updated
                <br />
                {updated.label}
              </span>
            )}
            {!tb.viewDetails && <RefreshButton onRefresh={updated.touch} />}
            {tb.viewDetails && (
              <button className={btn} disabled={!selected} onClick={() => setViewing(true)}>
                View details
              </button>
            )}
            {tb.deleteButton && (
              <button className={btn} disabled={!selected || (deleteAction?.when && !deleteAction.when(selected))} onClick={() => deleteAction && setDialog({ kind: "action", action: deleteAction })}>
                Delete
              </button>
            )}
            {tb.download === "client-vpn" && <ClientDownloads />}
            {tb.download && (
              <button className={btn} disabled={!selected} onClick={() => (tb.download === "client-vpn" ? downloadOvpn(selected!) : setDownloading(true))}>
                {tb.download === "client-vpn" ? "Download client configuration" : "Download configuration"}
              </button>
            )}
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
                  tb.copyArns &&
                  !tb.download && (
                    <button className={btn} onClick={copyArns} disabled={!visible.length}>
                      {copied ? "Copied" : "Copy ARNs"}
                    </button>
                  )
                )}
                {tb.actions && (
                  <ActionsMenu
                    actions={spec.actions}
                    selected={selected}
                    onPick={(action) => setDialog({ kind: "action", action })}
                    extraLink={
                      type === "rds-snapshot"
                        ? {
                            label: "Export to Amazon S3",
                            enabled: !!selected && selected.state === "available",
                            onSelect: () => {
                              if (selected) {
                                router.push(`/console/rds/exports?snapshot=${encodeURIComponent(selected.id)}`);
                              }
                            },
                          }
                        : undefined
                    }
                  />
                )}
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

      <section className="mt-4 rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        {selected ? (
          <>
            <h3 className="text-lg font-bold">
              {selected.id}
              {selected.name && selected.name !== selected.id && <span className="font-normal text-muted"> / {selected.name}</span>}
            </h3>
            <DetailsGrid row={selected} />
          </>
        ) : (
          <h3 className="text-lg font-bold">Select a {spec.noun}</h3>
        )}
      </section>

      {selected && viewing && (
        <Modal title={`${selected.name || selected.id}`} onClose={() => setViewing(false)} wide footer={<button className={btn} onClick={() => setViewing(false)}>Close</button>}>
          <DetailsGrid row={selected} />
        </Modal>
      )}
      {selected && downloading && <VpnConfigDialog row={selected} onClose={() => setDownloading(false)} />}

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

function DetailsGrid({ row }: { row: NetworkRow }) {
  return (
    <div className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
      {row.details.map(([k, v]) => (
        <KeyValue key={k} label={k}>
          <span className="whitespace-pre-wrap break-words">{v}</span>
        </KeyValue>
      ))}
    </div>
  );
}

/* ---------------- Downloads ---------------- */

function saveFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

type Tunnel = { outsideIp: string; insideCidr: string; rivanInsideIp: string; customerInsideIp: string; psk: string };

function vpnConfig(row: NetworkRow, vendor: "generic" | "strongswan") {
  const d = row.data;
  const tunnels = (d.tunnels as Tunnel[]) ?? [];
  const dynamic = d.routing === "dynamic";
  const head = [
    `# Rivan Site-to-Site VPN configuration`,
    `# VPN connection: ${row.id}${row.name ? ` (${row.name})` : ""}`,
    `# Customer gateway: ${String(d.cgwId)} at ${String(d.customerIp)}`,
    `# Routing: ${dynamic ? `dynamic BGP (your ASN ${String(d.customerAsn)}, Rivan ASN ${String(d.rivanAsn)})` : `static (${((d.staticRoutes as string[]) ?? []).join(", ") || "no prefixes yet"})`}`,
    `# Keep this file private: it contains the pre-shared keys.`,
    "",
  ];
  if (vendor === "strongswan") {
    const conf = tunnels.map((t, i) => [
      `conn ${row.id}-tunnel${i + 1}`,
      `  auto=start`, `  type=tunnel`, `  keyexchange=ikev2`, `  authby=psk`,
      `  left=%defaultroute`, `  leftid=${String(d.customerIp)}`, `  right=${t.outsideIp}`,
      `  leftsubnet=${dynamic ? `${t.customerInsideIp}/30` : ((d.staticRoutes as string[]) ?? ["0.0.0.0/0"]).join(",") || "0.0.0.0/0"}`,
      `  rightsubnet=0.0.0.0/0`,
      `  ike=aes256-sha256-modp2048!`, `  esp=aes256-sha256-modp2048!`,
      `  ikelifetime=8h`, `  lifetime=1h`, `  dpddelay=10s`, `  dpdtimeout=30s`, `  dpdaction=restart`,
      `  mark=${100 + i}`, "",
    ].join("\n"));
    const secrets = tunnels.map((t) => `${String(d.customerIp)} ${t.outsideIp} : PSK "${t.psk}"`);
    return [...head, "# /etc/ipsec.conf", ...conf, "# /etc/ipsec.secrets", ...secrets, ""].join("\n");
  }
  const body = tunnels.map((t, i) => [
    `## Tunnel ${i + 1}`,
    `Rivan outside IP:        ${t.outsideIp}`,
    `Your outside IP:         ${String(d.customerIp)}`,
    `Pre-shared key:          ${t.psk}`,
    `Inside CIDR:             ${t.insideCidr}`,
    `Rivan inside IP:         ${t.rivanInsideIp}`,
    `Your inside IP:          ${t.customerInsideIp}`,
    `IKE:                     IKEv2, AES-256, SHA-256, DH group 14, lifetime 28800 s`,
    `IPsec (ESP):             AES-256, SHA-256, PFS group 14, lifetime 3600 s`,
    `Dead peer detection:     every 10 s, restart after 30 s`,
    dynamic ? `BGP:                     neighbor ${t.rivanInsideIp} remote-as ${String(d.rivanAsn)}, local-as ${String(d.customerAsn)}` : `Routes:                  send ${((d.staticRoutes as string[]) ?? []).join(", ") || "your on-premises prefixes"} over this tunnel`,
    "",
  ].join("\n"));
  return [...head, ...body].join("\n");
}

function VpnConfigDialog({ row, onClose }: { row: NetworkRow; onClose: () => void }) {
  const [vendor, setVendor] = useState<"generic" | "strongswan">("generic");
  return (
    <Modal
      title="Download configuration"
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} onClick={() => { saveFile(`${row.id}-${vendor}.txt`, vpnConfig(row, vendor)); onClose(); }}>Download</button>
        </>
      }
    >
      <p className="text-sm text-[#414d5c]">Settings for your device on the other end of {row.id}. The file includes the tunnels&apos; pre-shared keys.</p>
      <label className="mt-4 block text-sm">
        <span className="font-bold">Vendor</span>
        <select className={`${field} mt-1`} value={vendor} onChange={(e) => setVendor(e.target.value as "generic" | "strongswan")}>
          <option value="generic">Generic (any IKEv2 device)</option>
          <option value="strongswan">strongSwan (ipsec.conf)</option>
        </select>
      </label>
    </Modal>
  );
}

function downloadOvpn(row: NetworkRow) {
  const d = row.data;
  const host = String(d.dnsName ?? "").replace(/^\*\./, "");
  saveFile(
    `${row.id}.ovpn`,
    [
      `# Rivan Client VPN configuration for ${row.id}${row.name ? ` (${row.name})` : ""}`,
      "client", "dev tun", `proto ${String(d.transport ?? "udp")}`, `remote ${host} ${String(d.vpnPort ?? 443)}`,
      "remote-random-hostname", "resolv-retry infinite", "nobind", "remote-cert-tls server", "cipher AES-256-GCM", "verb 3",
      d.splitTunnel ? "# Split tunnel is on: only routes pushed by the endpoint use the VPN." : "# Split tunnel is off: all traffic uses the VPN.",
      "<ca>", `# Paste the CA certificate that signed ${String(d.serverCertificateArn)} here.`, "</ca>",
      d.authType === "mutual" ? "# Mutual authentication: add this client's <cert> and <key> blocks below." : "auth-user-pass",
      "reneg-sec 0", "",
    ].join("\n"),
  );
}

function ClientDownloads() {
  const [open, setOpen] = useState(false);
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false));
  const links: [string, string][] = [
    ["OpenVPN Connect (Windows, macOS, Linux)", "https://openvpn.net/client/"],
    ["Tunnelblick (macOS)", "https://tunnelblick.net/"],
    ["OpenVPN Community (all platforms)", "https://openvpn.net/community-downloads/"],
  ];
  return (
    <div ref={ref} className="relative">
      <button className={btn} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        Client downloads <ChevronDown size={15} />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-72 rounded-lg border border-line bg-white py-1 shadow-lg">
          {links.map(([label, href]) => (
            <a key={href} href={href} target="_blank" rel="noreferrer" className="flex items-center justify-between px-3 py-1.5 text-sm hover:bg-[#f3f3f7]">
              {label} <ExternalLink size={13} />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- Actions menu ---------------- */

function ActionsMenu({
  actions,
  selected,
  onPick,
  extraLink,
}: {
  actions: ActionDef[];
  selected: NetworkRow | null;
  onPick: (a: ActionDef) => void;
  extraLink?: { label: string; enabled: boolean; onSelect: () => void };
}) {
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
          {extraLink && (
            <div>
              <div className="my-1 border-t border-line" />
              <button
                disabled={!extraLink.enabled}
                onClick={() => {
                  setOpen(false);
                  extraLink.onSelect();
                }}
                className="block w-full px-3 py-1.5 text-left text-sm hover:bg-[#f3f3f7] disabled:text-[#8c8c94] disabled:hover:bg-white"
              >
                {extraLink.label}
              </button>
            </div>
          )}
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
      wide={spec.fields.some((f) => f.kind === "rules" || f.kind === "dns-rules")}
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
  // Field visibility can depend on the resource's existing settings (e.g. a rule group's format).
  const base: Values = { ...row.data, vpcId: row.vpcId };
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
      } else if (f.kind === "textarea" && Array.isArray(cur)) {
        v[f.key] = cur.join("\n");
      } else if (f.kind === "text" && Array.isArray(cur)) {
        v[f.key] = cur.join(", ");
      } else v[f.key] = cur ?? f.default ?? (f.kind === "multiselect" || f.kind === "dns-rules" ? [] : f.kind === "checkbox" ? false : "");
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
      setResult(null);
      return;
    }
    if (action.keepOpen) {
      setErrors({});
      setError(null);
      setResult(String((res as Record<string, unknown>).message ?? "Done."));
      return;
    }
    onDone();
  }
  const [result, setResult] = useState<string | null>(null);

  const wide = action.fields?.some((f) => f.kind === "rules" || f.kind === "dns-rules");
  return (
    <Modal
      title={action.label}
      onClose={onClose}
      wide={wide}
      footer={
        <>
          <button className={btn} onClick={onClose}>{action.keepOpen ? "Close" : "Cancel"}</button>
          <button className={btnPrimary} disabled={busy || (!!word && confirm !== word)} onClick={go}>
            {word ? word.charAt(0).toUpperCase() + word.slice(1) : action.keepOpen ? "Run test" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      {result && (
        <div role="status" className="mb-3 rounded-lg border-2 border-[#00802f] bg-[#f2fcf3] px-3 py-2 text-sm text-[#00592b]">
          {result}
        </div>
      )}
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
                      <option value="">{opts.length ? `Choose ${lowerFirst(f.label)}` : `No ${lowerFirst(f.label)} available`}</option>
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
          case "dns-rules":
            return (
              <DnsRulesEditor
                key={f.key}
                field={f}
                rules={(values[f.key] as DnsRule[]) ?? []}
                onChange={(r) => set(f.key, r)}
                error={err}
                lists={options.domainLists}
              />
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

/* ---------------- DNS Firewall rules editor ---------------- */

function DnsRulesEditor({
  field: f,
  rules,
  onChange,
  error,
  lists,
}: {
  field: FieldDef;
  rules: DnsRule[];
  onChange: (r: DnsRule[]) => void;
  error?: string;
  lists: Option[];
}) {
  const update = (i: number, patch: Partial<DnsRule>) => onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const next = Math.floor(Math.max(0, ...rules.map((r) => Number(r.priority) || 0)) / 100) * 100 + 100;
  return (
    <fieldset className="text-sm">
      <legend className="font-bold">{f.label}</legend>
      {f.hint && <span className="block text-xs text-muted">{f.hint}</span>}
      <div className="mt-2 space-y-3">
        {rules.map((r, i) => (
          <div key={i} className="rounded-lg border border-line p-3">
            <div className="grid gap-2 sm:grid-cols-[90px_1fr_1fr_auto]">
              <label className="text-xs">
                Priority
                <input className={`${field} mt-0.5`} type="number" value={String(r.priority ?? "")} onChange={(e) => update(i, { priority: Number(e.target.value) })} />
              </label>
              <label className="text-xs">
                Rule name
                <input className={`${field} mt-0.5`} value={r.name ?? ""} onChange={(e) => update(i, { name: e.target.value })} placeholder="block-malware" />
              </label>
              <label className="text-xs">
                Action
                <select className={`${field} mt-0.5`} value={r.action} onChange={(e) => update(i, { action: e.target.value as DnsRule["action"] })}>
                  <option value="ALLOW">Allow</option>
                  <option value="ALERT">Alert</option>
                  <option value="BLOCK">Block</option>
                  <option value="AUTO_ALLOWLIST">Automated Allowlist (learn allowed domains)</option>
                </select>
              </label>
              <button type="button" className="self-end rounded p-1.5 text-black/60 hover:bg-black/5" onClick={() => onChange(rules.filter((_, j) => j !== i))} aria-label={`Delete rule ${i + 1}`}>
                <X size={16} />
              </button>
            </div>
            {r.action !== "AUTO_ALLOWLIST" && (
              <label className="mt-2 block text-xs">
                Domain list
                <select className={`${field} mt-0.5`} value={r.domainListId ?? ""} onChange={(e) => update(i, { domainListId: e.target.value })}>
                  <option value="">Choose a domain list</option>
                  {lists.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                </select>
              </label>
            )}
            {r.action === "BLOCK" && (
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <label className="text-xs">
                  Response
                  <select className={`${field} mt-0.5`} value={r.blockResponse ?? "NODATA"} onChange={(e) => update(i, { blockResponse: e.target.value as DnsRule["blockResponse"] })}>
                    <option value="NODATA">NODATA (empty answer)</option>
                    <option value="NXDOMAIN">NXDOMAIN (domain doesn&apos;t exist)</option>
                    <option value="OVERRIDE">OVERRIDE (answer with another domain)</option>
                  </select>
                </label>
                {r.blockResponse === "OVERRIDE" && (
                  <label className="text-xs">
                    Override domain
                    <input className={`${field} mt-0.5`} value={r.overrideDomain ?? ""} onChange={(e) => update(i, { overrideDomain: e.target.value })} placeholder="blocked.example.com" />
                  </label>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
      {rules.length === 0 && <p className="py-2 text-muted">No rules yet. Queries pass through unfiltered.</p>}
      {error && <p className="mt-1 text-xs text-[#db0000]">{error}</p>}
      <button
        type="button"
        className={`${btn} mt-2`}
        onClick={() => onChange([...rules, { priority: next, name: "", domainListId: "", action: "BLOCK", blockResponse: "NODATA" }])}
      >
        <Plus size={15} /> Add rule
      </button>
    </fieldset>
  );
}

/** "Subnet" → "subnet", but keep acronyms like "VPC" as they are. */
const lowerFirst = (s: string) => (/^[A-Z]{2}/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));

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
