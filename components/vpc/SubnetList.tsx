"use client";

import Link from "next/link";
import type { MouseEvent } from "react";
import type { SubnetView } from "@/lib/network-views";
import { SplitList, type Column } from "./SplitList";
import { SubnetActions, SubnetTabs } from "./SubnetDetails";
import { CopyButton, OffText, StatusText } from "./ui";

const dash = "–";
const ul = "underline decoration-1 underline-offset-2 hover:text-link";
const stop = (e: MouseEvent) => e.stopPropagation();

const COLUMNS: Column<SubnetView>[] = [
  ["Name", (s) => s.name || dash],
  ["Subnet ID", (s) => <Link className={ul} href={`/console/vpc/subnets/${s.id}`} onClick={stop}>{s.id}</Link>],
  ["ARN", (s) => <CopyButton value={s.arn} label="ARN" />],
  ["State", (s) => <StatusText state={s.state} />],
  [
    "VPC",
    (s) => (
      <Link className={ul} href={`/console/vpc/vpcs/${s.vpcId}`} onClick={stop}>
        {s.vpcId}
        {s.vpcName && ` | ${s.vpcName}`}
      </Link>
    ),
  ],
  ["Block Public Access", () => <OffText />],
  ["Automated internet firewall coverage", () => dash],
  ["IPv4 CIDR", (s) => s.cidr],
  ["IPv6 CIDR", () => dash],
  ["Available IPv4 addresses", (s) => s.availableIps],
  ["Availability Zone", (s) => s.az],
  ["Availability Zone ID", (s) => s.azId],
  ["Route table", (s) => (s.routeTable ? `${s.routeTable.id}${s.routeTable.name ? ` | ${s.routeTable.name}` : ""}` : dash)],
  ["Network ACL", (s) => s.nacl?.id ?? dash],
  ["Default subnet", () => "No"],
  ["Auto-assign public IPv4 address", (s) => (s.mapPublicIp ? "Yes" : "No")],
  ["Owner ID", (s) => s.ownerId],
];

export function SubnetList({ subnets, initialId, vpcFilter }: { subnets: SubnetView[]; initialId?: string; vpcFilter?: string }) {
  const items = vpcFilter ? subnets.filter((s) => s.vpcId === vpcFilter) : subnets;
  return (
    <SplitList
      title="Subnets"
      noun="subnet"
      items={items}
      columns={COLUMNS}
      search={(s) => [s.name, s.id, s.cidr, s.vpcId, s.vpcName, s.az, s.azId, ...s.tags.map((t) => `${t.key}:${t.value}`)].join(" ")}
      actions={(sel, clear) => <SubnetActions selected={sel} onDeleted={clear} />}
      createHref={`/console/vpc/subnets/create${vpcFilter ? `?vpc=${vpcFilter}` : ""}`}
      createLabel="Create subnet"
      initialId={initialId}
      filterNote={vpcFilter ? <FilterNote vpcId={vpcFilter} base="/console/vpc/subnets" /> : undefined}
      pane={(s) => <SubnetTabs s={s} />}
    />
  );
}

export function FilterNote({ vpcId, base }: { vpcId: string; base: string }) {
  return (
    <p className="mt-1 text-sm text-[#414d5c]">
      Showing resources in {vpcId}.{" "}
      <Link href={base} className="font-bold text-link hover:underline">
        Clear filter
      </Link>
    </p>
  );
}
