import Link from "next/link";
import type { ReactNode } from "react";
import { NETWORK_SPECS, type NetworkType, type Rule } from "@/lib/network-specs";
import { requireAccount } from "@/lib/session";
import { buildOptions } from "@/lib/vpc-network";
import { parentRegion } from "@/lib/vpc-plan";
import { listResources, namesById, type VpcResource } from "@/lib/vpc-store";
import { arnFor } from "@/lib/vpc-views";
import type { VpcType } from "@/lib/vpc-catalog";
import { NetworkResourceList, type NetworkRow } from "./NetworkResourceList";
import { Breadcrumbs, StatusText } from "./ui";

const dash = "–";
const str = (v: unknown) => (v === undefined || v === null || v === "" ? dash : Array.isArray(v) ? (v.length ? v.join(", ") : dash) : String(v));
const d = (r: VpcResource, key: string) => str(r.data[key]);
const count = (v: unknown, noun: string) => {
  const n = Array.isArray(v) ? v.length : 0;
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
};
const when = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
const cap = (s: string) => (s === dash ? s : s.charAt(0).toUpperCase() + s.slice(1));

type Ctx = { names: Map<string, string>; owner: string; all: (t: string) => VpcResource[] };

const vpcLink = (id: unknown, ctx: Ctx): ReactNode =>
  typeof id === "string" && id ? (
    <Link key={id} href={`/console/vpc/vpcs/${id}`} className="underline decoration-1 underline-offset-2 hover:text-link">
      {id}
      {ctx.names.get(id) ? ` | ${ctx.names.get(id)}` : ""}
    </Link>
  ) : (
    dash
  );
const status = (r: VpcResource) => <StatusText key="state" state={r.state} />;
const rulesText = (v: unknown) =>
  ((v as (Rule & { source?: string; destination?: string })[]) ?? [])
    .map((x) => `${x.rule !== undefined ? `${x.rule}: ` : ""}${x.protocol} ${x.port} ${x.peer ?? x.source ?? x.destination}${x.action ? ` ${x.action}` : ""}`)
    .join("\n") || dash;

type View = { columns: string[]; cells: (r: VpcResource, c: Ctx) => ReactNode[]; details?: (r: VpcResource, c: Ctx) => [string, string][] };

const VIEWS: Record<NetworkType, View> = {
  igw: {
    columns: ["Name", "Internet gateway ID", "State", "VPC ID", "Owner"],
    cells: (r, c) => [r.name || dash, r.id, status(r), vpcLink(r.vpcId, c), c.owner],
  },
  eigw: {
    columns: ["Name", "Egress-only internet gateway ID", "State", "VPC ID", "Owner"],
    cells: (r, c) => [r.name || dash, r.id, status(r), vpcLink(r.vpcId, c), c.owner],
  },
  "dhcp-options": {
    columns: ["Name", "DHCP option set ID", "Domain name", "Domain name servers", "NTP servers", "NetBIOS node type", "Used by VPCs", "Owner"],
    cells: (r, c) => [
      r.name || (r.data.default ? "Default" : dash), r.id, d(r, "domainName"), d(r, "domainNameServers"), d(r, "ntpServers"),
      d(r, "netbiosNodeType"), str(c.all("vpc").filter((v) => v.data.dhcpOptionsId === r.id).map((v) => v.id)), c.owner,
    ],
  },
  eip: {
    columns: ["Name", "Allocated IPv4 address", "Type", "Allocation ID", "Associated resource", "State", "Network border group"],
    cells: (r) => [r.name || dash, d(r, "publicIp"), "Public IP", r.id, d(r, "associatedWith"), status(r), r.region],
  },
  nat: {
    columns: ["Name", "NAT gateway ID", "Connectivity type", "State", "Primary public IPv4 address", "Elastic IP", "Subnet", "VPC", "Created"],
    cells: (r, c) => [r.name || dash, r.id, cap(d(r, "connectivity")), status(r), d(r, "publicIp"), d(r, "eipId"), d(r, "subnetId"), vpcLink(r.vpcId, c), when(r.createdAt)],
  },
  "prefix-list": {
    columns: ["Prefix list ID", "Prefix list name", "State", "Max entries", "Entries", "Address family", "Version", "Owner"],
    cells: (r, c) => [r.id, r.name, status(r), d(r, "maxEntries"), count(r.data.entries, "entry").replace("entrys", "entries"), d(r, "addressFamily"), d(r, "version"), c.owner],
    details: (r) => [["Entries", ((r.data.entries as { cidr: string; description: string }[]) ?? []).map((e) => `${e.cidr}${e.description ? `  ${e.description}` : ""}`).join("\n") || dash]],
  },
  pcx: {
    columns: ["Name", "Peering connection ID", "Status", "Requester VPC", "Accepter VPC", "Requester CIDRs", "Accepter CIDRs", "Accepter owner ID", "Accepter Region"],
    cells: (r, c) => [r.name || dash, r.id, status(r), vpcLink(r.vpcId, c), vpcLink(r.data.peerVpcId, c), d(r, "requesterCidr"), d(r, "accepterCidr"), d(r, "accepterOwnerId"), d(r, "accepterRegion")],
    details: (r) => [["Next step", r.state === "pending-acceptance" ? "Accept the request from the Actions menu." : r.state === "active" ? `Add a route to ${String(r.data.accepterCidr)} via ${r.id} in the requester's route tables, and to ${String(r.data.requesterCidr)} in the accepter's.` : "This connection can't carry traffic."]],
  },
  "route-server": {
    columns: ["Name", "Route server ID", "State", "Rivan-side ASN", "Persist routes", "Associated VPC"],
    cells: (r, c) => [r.name || dash, r.id, status(r), d(r, "asn"), cap(d(r, "persistRoutes")), vpcLink(r.vpcId, c)],
  },
  nacl: {
    columns: ["Name", "Network ACL ID", "Associated with", "Default", "VPC ID", "Inbound rules count", "Outbound rules count", "Owner"],
    cells: (r, c) => [
      r.name || dash, r.id, str(subnetsUsing(r, c)), r.data.default ? "Yes" : "No", vpcLink(r.vpcId, c),
      `${(r.data.inbound as unknown[])?.length ?? 0} Inbound rules`, `${(r.data.outbound as unknown[])?.length ?? 0} Outbound rules`, c.owner,
    ],
    details: (r) => [["Inbound rules", rulesText(r.data.inbound)], ["Outbound rules", rulesText(r.data.outbound)]],
  },
  sg: {
    columns: ["Name", "Security group ID", "Security group name", "VPC ID", "Description", "Owner", "Inbound rules count", "Outbound rules count"],
    cells: (r, c) => [
      r.name && r.name !== r.data.groupName ? r.name : dash, r.id, d(r, "groupName"), vpcLink(r.vpcId, c), d(r, "description"), c.owner,
      `${(r.data.inbound as unknown[])?.length ?? 0} Permission entries`, `${(r.data.outbound as unknown[])?.length ?? 0} Permission entries`,
    ],
    details: (r) => [["Inbound rules", rulesText(r.data.inbound)], ["Outbound rules", rulesText(r.data.outbound)]],
  },
  endpoint: {
    columns: ["Name", "VPC endpoint ID", "Endpoint type", "Status", "Service name", "VPC ID", "Subnets / route tables", "Created"],
    cells: (r, c) => [
      r.name || dash, r.id, d(r, "endpointType"), status(r), d(r, "serviceName"), vpcLink(r.vpcId, c),
      r.data.endpointType === "Gateway" ? str(r.data.routeTableIds) : str(r.data.subnetIds), when(r.createdAt),
    ],
    details: (r) => [
      ["DNS name", d(r, "dnsName")], ["Security groups", d(r, "securityGroupIds")], ["Private DNS", r.data.privateDns ? "Enabled" : "Disabled"],
      ["Route tables", d(r, "routeTableIds")],
    ],
  },
  "endpoint-service": {
    columns: ["Name", "Service ID", "Service name", "Service type", "State", "Load balancer", "Acceptance required", "Endpoint connections"],
    cells: (r) => [
      r.name || dash, r.id, d(r, "serviceName"), "Interface", status(r), `${d(r, "loadBalancer")} (${d(r, "loadBalancerType")})`,
      r.data.acceptanceRequired ? "Yes" : "No", `${Number(r.data.connections ?? 0)} accepted, ${Number(r.data.pendingConnections ?? 0)} pending`,
    ],
    details: (r) => [["Private DNS name", d(r, "privateDnsName")], ["How to connect", `Create an endpoint with type "Endpoint services" and choose ${String(r.data.serviceName)}.`]],
  },
  "service-network": {
    columns: ["Name", "ID", "Auth type", "Associated VPCs", "Associated services", "Associated resource configurations", "Created"],
    cells: (r, c) => [
      r.name, r.id, d(r, "authType"), count(r.data.vpcIds, "VPC"),
      String(c.all("lattice-service").filter((s) => ((s.data.serviceNetworkIds as string[]) ?? []).includes(r.id)).length),
      String(c.all("resource-config").filter((s) => ((s.data.serviceNetworkIds as string[]) ?? []).includes(r.id)).length),
      when(r.createdAt),
    ],
    details: (r) => [["VPCs", d(r, "vpcIds")]],
  },
  "lattice-service": {
    columns: ["Name", "ID", "Status", "Auth type", "Domain name", "Listener", "Target group", "Service networks"],
    cells: (r) => [r.name, r.id, status(r), d(r, "authType"), d(r, "dnsName"), `${d(r, "protocol")}:${d(r, "port")}`, d(r, "targetGroupId"), count(r.data.serviceNetworkIds, "network")],
    details: (r) => [["Custom domain", d(r, "customDomain")], ["Service networks", d(r, "serviceNetworkIds")]],
  },
  "resource-config": {
    columns: ["Name", "ID", "Status", "Type", "Resource gateway", "Resource definition", "Port ranges", "Service networks"],
    cells: (r) => [r.name, r.id, status(r), r.data.configType === "GROUP" ? "Group" : "Single", d(r, "resourceGatewayId"), d(r, "identifier"), d(r, "portRanges"), count(r.data.serviceNetworkIds, "network")],
  },
  "resource-gateway": {
    columns: ["Name", "ID", "Status", "VPC", "IP address type", "Subnets", "Security groups"],
    cells: (r, c) => [r.name, r.id, status(r), vpcLink(r.vpcId, c), d(r, "ipAddressType"), count(r.data.subnetIds, "subnet"), count(r.data.securityGroupIds, "group")],
  },
  "target-group": {
    columns: ["Name", "ID", "Target type", "Protocol", "Port", "VPC", "Registered targets", "Created"],
    cells: (r, c) => [r.name, r.id, cap(d(r, "targetType").toLowerCase()), d(r, "protocol"), d(r, "port"), vpcLink(r.vpcId, c), String(((r.data.targets as unknown[]) ?? []).length), when(r.createdAt)],
    details: (r) => [
      ["Targets", ((r.data.targets as { id: string; port: number | null; health: string }[]) ?? []).map((t) => `${t.id}${t.port ? `:${t.port}` : ""} (${t.health})`).join("\n") || dash],
      ["Health check path", d(r, "healthCheckPath")],
    ],
  },
  "domain-verification": {
    columns: ["Domain name", "ID", "Status", "Last checked", "Created"],
    cells: (r) => [d(r, "domainName"), r.id, status(r), r.data.lastChecked ? when(Number(r.data.lastChecked)) : dash, when(r.createdAt)],
    details: (r) => [
      ["Step 1: add this TXT record at your DNS provider", `Name: ${String(r.data.txtName)}\nValue: ${String(r.data.txtValue)}`],
      ["Step 2", r.state === "verified" ? "Verified. You can use this domain as a custom domain." : "Choose Check status once the record is live."],
    ],
  },
};

function subnetsUsing(r: VpcResource, c: Ctx) {
  return c.all("subnet").filter((s) => s.data.networkAclId === r.id).map((s) => s.id);
}

/** Shared server body for every networking list page (see lib/network-specs.ts). */
export async function NetworkResourcePage({ type, vpcFilter }: { type: NetworkType; vpcFilter?: string }) {
  const spec = NETWORK_SPECS[type];
  const view = VIEWS[type];
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const cache = new Map<string, VpcResource[]>();
  const all = (t: string) => {
    if (!cache.has(t)) cache.set(t, listResources(account.id, region, t as VpcType));
    return cache.get(t)!;
  };
  const ctx: Ctx = { names: namesById(account.id), owner: account.accountId, all };

  const rows: NetworkRow[] = all(type)
    .filter((r) => {
      if (!vpcFilter || !spec.vpcScoped) return true;
      return r.vpcId === vpcFilter || r.data.peerVpcId === vpcFilter;
    })
    .map((r) => {
      // Extra facts the action forms prefill from.
      const data = { ...r.data };
      if (type === "nacl") data.subnetIds = subnetsUsing(r, ctx);
      if (type === "sg" && data.groupName === "default") data.default = true;
      return {
        id: r.id,
        name: r.name,
        state: r.state,
        vpcId: r.vpcId,
        arn: arnFor(region, account.accountId, spec.arnType, r.id),
        search: [r.id, r.name, r.vpcId ?? "", r.state, JSON.stringify(r.data)].join(" "),
        cells: view.cells(r, ctx),
        data,
        details: [
          ["ARN", arnFor(region, account.accountId, spec.arnType, r.id)],
          ["State", r.state],
          ...(view.details?.(r, ctx) ?? []),
          ["Created", when(r.createdAt)],
        ],
      };
    });

  return (
    <div>
      <Breadcrumbs items={[{ label: "VPC", href: "/console/vpc" }, { label: spec.label }]} />
      <div className="px-4 pb-10 pt-4 sm:px-6">
        <NetworkResourceList
          type={type}
          columns={view.columns}
          rows={rows}
          options={buildOptions(account, region)}
          note={vpcFilter && spec.vpcScoped ? `Showing resources in ${vpcFilter}.` : undefined}
        />
      </div>
    </div>
  );
}
