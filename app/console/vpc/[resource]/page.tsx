import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { ResourceTable, type TableRow } from "@/components/vpc/ResourceTable";
import { Breadcrumbs, StatusText } from "@/components/vpc/ui";
import { requireAccount } from "@/lib/session";
import { findNavItem } from "@/lib/vpc-catalog";
import { parentRegion } from "@/lib/vpc-plan";
import { listResources, namesById, type VpcResource } from "@/lib/vpc-store";

export async function generateMetadata({ params }: PageProps<"/console/vpc/[resource]">) {
  const { resource } = await params;
  return { title: findNavItem(resource)?.label ?? "VPC" };
}

const dash = "–";
const vpcLink = (id: string | null, names: Map<string, string>) =>
  id ? (
    <Link href={`/console/vpc/vpcs/${id}`} className="underline decoration-1 underline-offset-2 hover:text-link">
      {id}
      {names.get(id) ? ` | ${names.get(id)}` : ""}
    </Link>
  ) : (
    dash
  );

type Spec = { columns: string[]; row: (r: VpcResource, names: Map<string, string>, owner: string) => ReactNode[] };

const SPECS: Record<string, Spec> = {
  subnet: {
    columns: ["Name", "Subnet ID", "State", "VPC", "IPv4 CIDR", "Available IPv4 addresses", "Availability Zone", "Availability Zone ID", "Route table", "Network ACL", "Default subnet", "Auto-assign public IPv4 address"],
    row: (r, n) => [r.name || dash, r.id, <StatusText key="s" state={r.state} />, vpcLink(r.vpcId, n), d(r, "cidr"), d(r, "availableIps"), d(r, "az"), d(r, "azId"), d(r, "routeTableId"), d(r, "networkAclId"), "No", r.data.mapPublicIp ? "Yes" : "No"],
  },
  "route-table": {
    columns: ["Name", "Route table ID", "Explicit subnet associations", "Main", "VPC", "Routes"],
    row: (r, n) => [
      r.name || dash,
      r.id,
      ((r.data.subnetIds as string[]) ?? []).join(", ") || dash,
      r.data.main ? "Yes" : "No",
      vpcLink(r.vpcId, n),
      ((r.data.routes as { destination: string; target: string }[]) ?? []).map((x) => `${x.destination} → ${x.target}`).join(", "),
    ],
  },
  igw: {
    columns: ["Name", "Internet gateway ID", "State", "VPC ID", "Owner"],
    row: (r, n, owner) => [r.name || dash, r.id, <StatusText key="s" state={r.state} />, vpcLink(r.vpcId, n), owner],
  },
  nat: {
    columns: ["Name", "NAT gateway ID", "Availability mode", "Connectivity type", "State", "Primary public IPv4 address", "Subnet", "VPC"],
    row: (r, n) => [r.name || dash, r.id, cap(d(r, "availabilityMode")), cap(d(r, "connectivity")), <StatusText key="s" state={r.state} />, d(r, "publicIp"), d(r, "subnetId"), vpcLink(r.vpcId, n)],
  },
  eip: {
    columns: ["Name", "Allocated IPv4 address", "Type", "Allocation ID", "Associated resource", "Network border group"],
    row: (r) => [r.name || dash, d(r, "publicIp"), "Public IP", r.id, d(r, "associatedWith"), r.region],
  },
  endpoint: {
    columns: ["Name", "VPC endpoint ID", "VPC ID", "Service name", "Endpoint type", "Status", "Route tables"],
    row: (r, n) => [r.name || dash, r.id, vpcLink(r.vpcId, n), d(r, "serviceName"), d(r, "endpointType"), <StatusText key="s" state={r.state} />, ((r.data.routeTableIds as string[]) ?? []).join(", ") || dash],
  },
  nacl: {
    columns: ["Name", "Network ACL ID", "Default", "VPC ID", "Inbound rules count", "Outbound rules count"],
    row: (r, n) => [r.name || dash, r.id, r.data.default ? "Yes" : "No", vpcLink(r.vpcId, n), `${(r.data.inbound as unknown[])?.length ?? 0} Inbound rules`, `${(r.data.outbound as unknown[])?.length ?? 0} Outbound rules`],
  },
  sg: {
    columns: ["Name", "Security group ID", "Security group name", "VPC ID", "Description", "Owner", "Inbound rules count", "Outbound rules count"],
    row: (r, n, owner) => [r.name || dash, r.id, d(r, "groupName"), vpcLink(r.vpcId, n), d(r, "description"), owner, `${(r.data.inbound as unknown[])?.length ?? 0} Permission entry`, `${(r.data.outbound as unknown[])?.length ?? 0} Permission entry`],
  },
  "dhcp-options": {
    columns: ["Name", "DHCP option set ID", "Domain name", "Domain name servers", "Owner"],
    row: (r, _n, owner) => [r.name || dash, r.id, d(r, "domainName"), d(r, "domainNameServers"), owner],
  },
};

function d(r: VpcResource, key: string): string {
  const v = r.data[key];
  return v === undefined || v === null || v === "" ? dash : String(v);
}
const cap = (s: string) => (s === dash ? s : s.charAt(0).toUpperCase() + s.slice(1));

export default async function ResourceListPage({ params, searchParams }: PageProps<"/console/vpc/[resource]">) {
  const { resource } = await params;
  const { vpc: vpcFilter } = await searchParams;
  const item = findNavItem(resource);
  if (!item) notFound();

  const account = await requireAccount();
  const region = parentRegion(account.region);
  const spec = item.type ? SPECS[item.type] : undefined;

  let rows: TableRow[] = [];
  if (item.type && spec) {
    const names = namesById(account.id);
    rows = listResources(account.id, region, item.type)
      .filter((r) => typeof vpcFilter !== "string" || r.vpcId === vpcFilter || r.type === "dhcp-options")
      .map((r) => ({
        id: r.id,
        search: [r.id, r.name, r.vpcId ?? "", JSON.stringify(r.data)].join(" "),
        cells: spec.row(r, names, account.accountId),
      }));
  }

  return (
    <div>
      <Breadcrumbs items={[{ label: "VPC", href: "/console/vpc" }, { label: item.label }]} />
      <div className="px-4 pb-10 pt-4 sm:px-6">
        <ResourceTable
          title={item.label}
          noun={item.label.toLowerCase()}
          columns={spec?.columns ?? ["Name", "ID", "State"]}
          rows={rows}
          note={
            spec
              ? typeof vpcFilter === "string"
                ? `Showing resources in ${vpcFilter}.`
                : undefined
              : `${item.label} will be available in a later Rivan Console release.`
          }
        />
      </div>
    </div>
  );
}
