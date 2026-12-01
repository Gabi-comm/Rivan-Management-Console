"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { ChevronDown, ChevronUp, RotateCw, Settings } from "lucide-react";
import type { VpcView } from "@/lib/vpc-views";
import { FilterBar, VpcActionsMenu, VpcTabs } from "./VpcDetails";
import { CopyButton, OffText, StatusText } from "./ui";
import { btn, btnPrimary } from "./styles";
import { copyText } from "@/lib/clipboard";

const dash = "–";

export function useLastUpdated() {
  const [at, setAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const mins = Math.floor((now - at) / 60_000);
  const label = mins < 1 ? "less than a minute ago" : mins === 1 ? "1 minute ago" : `${mins} minutes ago`;
  return {
    label,
    touch: () => {
      setAt(Date.now());
      setNow(Date.now());
    },
  };
}

export function RefreshButton({ onRefresh }: { onRefresh?: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      className={`${btn} px-2 py-1.5`}
      aria-label="Refresh"
      disabled={pending}
      onClick={() =>
        start(() => {
          router.refresh();
          onRefresh?.();
        })
      }
    >
      <RotateCw size={16} className={pending ? "animate-spin" : ""} />
    </button>
  );
}

export function VpcList({
  vpcs,
  filterVpc,
  s3Buckets = [],
}: {
  vpcs: VpcView[];
  filterVpc?: string;
  s3Buckets?: { name: string; region: string }[];
}) {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(filterVpc ?? (vpcs.length === 1 ? vpcs[0].id : null));
  const [paneOpen, setPaneOpen] = useState(true);
  const [copied, setCopied] = useState(false);
  const updated = useLastUpdated();

  const scoped = filterVpc ? vpcs.filter((v) => v.id === filterVpc) : vpcs;
  const rows = scoped.filter((v) =>
    [v.name, v.id, v.cidr, v.state, v.tenancy, ...v.tags.map((t) => `${t.key}:${t.value}`)]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const selected = vpcs.find((v) => v.id === selectedId) ?? null;

  function copyArns() {
    const arns = (selected ? [selected] : rows).map((v) => v.arn).join("\n");
    copyText(arns);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const columns: [string, (v: VpcView) => ReactNode][] = [
    ["Name", (v) => v.name || dash],
    [
      "VPC ID",
      (v) => (
        <Link href={`/console/vpc/vpcs/${v.id}`} className="underline decoration-1 underline-offset-2 hover:text-link" onClick={(e) => e.stopPropagation()}>
          {v.id}
        </Link>
      ),
    ],
    ["ARN", (v) => <CopyButton value={v.arn} label="ARN" />],
    ["State", (v) => <StatusText state={v.state} />],
    ["Encryption control", (v) => v.encryptionControlId ?? dash],
    ["Encryption control mode", (v) => (v.encryptionMode ? v.encryptionMode[0].toUpperCase() + v.encryptionMode.slice(1) : dash)],
    ["Block Public Access", () => <OffText />],
    ["Automated internet firewall coverage", () => <OffText>No coverage</OffText>],
    ["IPv4 CIDR", (v) => v.cidr],
    ["IPv6 CIDR", (v) => v.ipv6Cidr ?? dash],
    ["DHCP option set", (v) => v.dhcpOptionsId],
    ["Main route table", (v) => v.mainRouteTableId],
    ["Main network ACL", (v) => v.mainNetworkAclId],
    ["Tenancy", (v) => v.tenancy],
    ["Default VPC", (v) => (v.isDefault ? "Yes" : "No")],
    ["Owner ID", (v) => v.ownerId],
  ];

  return (
    <div>
      <div className="px-4 sm:px-6">
        <div className="flex flex-wrap items-start gap-3 pt-2">
          <h2 className="text-xl font-bold">
            Your VPCs <span className="font-normal text-muted">({selected ? 1 : 0}/{rows.length})</span>
            <InfoLink topic="your-vpcs" />
          </h2>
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
            <VpcActionsMenu vpc={selected} onDeleted={() => setSelectedId(null)} />
            <Link href="/console/vpc/vpcs/create" className={btnPrimary}>
              Create VPC
            </Link>
          </div>
        </div>
        <div className="mt-3">
          <FilterBar value={query} onChange={setQuery} placeholder="Filter VPCs by attribute or tag" />
        </div>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[2100px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="w-10 py-2 pl-3" aria-label="Select" />
                {columns.map(([h]) => (
                  <th key={h} className="whitespace-nowrap border-l border-line px-3 py-2 font-bold first:border-0">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((v) => {
                const on = v.id === selectedId;
                return (
                  <tr
                    key={v.id}
                    onClick={() => {
                      setSelectedId(on ? null : v.id);
                      setPaneOpen(true);
                    }}
                    className={`cursor-pointer border-b border-line ${on ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link" : "hover:bg-[#f9f9fa]"}`}
                  >
                    <td className="py-2 pl-3">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => setSelectedId(on ? null : v.id)}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`Select ${v.id}`}
                      />
                    </td>
                    {columns.map(([h, cell]) => (
                      <td key={h} className="whitespace-nowrap px-3 py-2">
                        {cell(v)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length === 0 && (
            <div className="py-8 text-center text-sm">
              <p className="font-bold">No VPCs found in this Region</p>
              {!query && (
                <Link href="/console/vpc/vpcs/create" className={`${btn} mt-3`}>
                  Create VPC
                </Link>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Split-pane details */}
      <div className="mt-6 border-t border-[#c6c6cd] bg-console px-4 pb-6 pt-4 sm:px-6">
        {selected ? (
          <>
            <div className="flex items-center gap-3">
              <h2 className="min-w-0 truncate text-lg font-bold">
                {selected.id}
                {selected.name && ` / ${selected.name}`}
              </h2>
              <Settings size={17} className="ml-auto shrink-0" aria-hidden />
              <button onClick={() => setPaneOpen((o) => !o)} aria-label={paneOpen ? "Collapse details" : "Expand details"} aria-expanded={paneOpen}>
                {paneOpen ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
              </button>
            </div>
            {paneOpen && (
              <div className="mt-3">
                <VpcTabs key={selected.id} vpc={selected} withDetails s3Buckets={s3Buckets} />
              </div>
            )}
          </>
        ) : (
          <p className="py-6 text-center text-lg font-bold text-[#414d5c]">Select a VPC above</p>
        )}
      </div>
    </div>
  );
}
