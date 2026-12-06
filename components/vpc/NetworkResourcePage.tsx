import Link from "next/link";
import type { ReactNode } from "react";
import { MANAGED_DOMAIN_LISTS, NETWORK_SPECS, managedListId, type DnsRule, type NetworkType, type Rule } from "@/lib/network-specs";
import { RDS_FAMILIES, RDS_PARAMETERS, engineOfFamily } from "@/lib/rds-catalog";
import { listExportTasks } from "@/lib/rds-exports";
import { DnsFirewallLanding } from "./DnsFirewallLanding";
import { StaticTable, type StaticRow } from "./StaticTable";
import { requireAccount } from "@/lib/session";
import { instancesBySecurityGroup } from "@/lib/ec2-store";
import { buildOptions, resourceGroupMembers } from "@/lib/vpc-network";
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

type Ctx = {
  names: Map<string, string>;
  owner: string;
  all: (t: string) => VpcResource[];
  listNames: Map<string, string>;
  members: (group: VpcResource) => VpcResource[];
  /** "ec2": the page is shown inside the EC2 console, so links must not jump to the VPC console. */
  frame?: "ec2";
};

const vpcLink = (id: unknown, ctx: Ctx): ReactNode =>
  typeof id === "string" && id ? (
    ctx.frame === "ec2" ? (
      // Inside EC2 the VPC ID is plain text: a click selects the row instead of leaving EC2.
      <span key={id}>
        {id}
        {ctx.names.get(id) ? ` | ${ctx.names.get(id)}` : ""}
      </span>
    ) : (
      <Link key={id} href={`/console/vpc/vpcs/${id}`} className="underline decoration-1 underline-offset-2 hover:text-link">
        {id}
        {ctx.names.get(id) ? ` | ${ctx.names.get(id)}` : ""}
      </Link>
    )
  ) : (
    dash
  );
const status = (r: VpcResource) => <StatusText key="state" state={r.state} />;
const rulesText = (v: unknown) =>
  ((v as (Rule & { source?: string; destination?: string })[]) ?? [])
    .map((x) => `${x.rule !== undefined ? `${x.rule}: ` : ""}${x.protocol} ${x.port} ${x.peer ?? x.source ?? x.destination}${x.action ? ` ${x.action}` : ""}`)
    .join("\n") || dash;

type View = { columns: string[]; cells: (r: VpcResource, c: Ctx) => ReactNode[]; details?: (r: VpcResource, c: Ctx) => [string, string][] };

const VIEWS: Record<string, View> = {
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
      count(r.data.inbound, "Permission entry").replace("entrys", "entries"), count(r.data.outbound, "Permission entry").replace("entrys", "entries"),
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

const dnsRulesText = (v: unknown, lists: Map<string, string>) =>
  ((v as DnsRule[]) ?? [])
    .map((x) => `${x.priority}  ${x.name}: ${x.action === "AUTO_ALLOWLIST" ? "Automated Allowlist" : `${x.action} ${lists.get(x.domainListId) ?? x.domainListId}`}${x.action === "BLOCK" ? ` (${x.blockResponse ?? "NODATA"}${x.overrideDomain ? ` → ${x.overrideDomain}` : ""})` : ""}`)
    .join("\n") || "No rules";

const MORE_VIEWS: Record<string, View> = {
  "dns-rule-group": {
    columns: ["Name", "ID", "Rules", "Associated VPCs", "Status", "Owner", "Created"],
    cells: (r, c) => [r.name, r.id, String(((r.data.rules as unknown[]) ?? []).length), count(r.data.vpcIds, "VPC"), status(r), c.owner, when(r.createdAt)],
    details: (r, c) => [["Description", d(r, "description")], ["Rules", dnsRulesText(r.data.rules, c.listNames)], ["Associated VPCs", d(r, "vpcIds")]],
  },
  "dns-domain-list": {
    columns: ["Name", "ID", "Domains"],
    cells: (r) => [r.name, r.id, String(((r.data.domains as unknown[]) ?? []).length)],
    details: (r) => [["Domains", ((r.data.domains as string[]) ?? []).join("\n") || dash]],
  },
  firewall: {
    columns: ["Name", "Status", "Configuration sync state", "VPC", "Firewall policy", "Endpoints", "Delete protection"],
    cells: (r, c) => [r.name, status(r), d(r, "syncState"), vpcLink(r.vpcId, c), d(r, "policyId"), String(((r.data.endpoints as unknown[]) ?? []).length), r.data.deleteProtection ? "On" : "Off"],
    details: (r, c) => [
      ["Description", d(r, "description")],
      [
        "Endpoint associations (other VPCs)",
        c.all("vpc-endpoint-association").filter((a) => a.data.firewallId === r.id).map((a) => `${String(a.vpcId)}, ${String(a.data.az)}: ${String(a.data.endpointId)}`).join("\n") || "None",
      ],
      ["Firewall endpoints", ((r.data.endpoints as { az: string; subnetId: string; endpointId: string }[]) ?? []).map((e) => `${e.az}: ${e.endpointId} in ${e.subnetId}`).join("\n") || dash],
      ["Next step", "Point your route tables at the firewall endpoints so traffic passes through the firewall."],
    ],
  },
  "firewall-policy": {
    columns: ["Name", "Policy version", "Policy mode", "Firewall default action", "Managed by"],
    cells: (r) => [
      r.name, d(r, "version"), "Classic",
      `Stateless: ${cap(d(r, "statelessDefault"))}${r.data.ruleOrder === "strict" ? `, stateful: ${d(r, "statefulDefault")}` : ""}`, "Self",
    ],
    details: (r) => [
      ["Description", d(r, "description")],
      ["Rule order", r.data.ruleOrder === "strict" ? "Strict order" : "Action order"],
      ["Stateless rule groups", d(r, "statelessRuleGroupIds")],
      ["Stateful rule groups", d(r, "statefulRuleGroupIds")],
      ["TLS inspection", d(r, "tlsInspectionId")],
    ],
  },
  "nfw-rule-group": {
    columns: ["Name", "Type", "Format", "Capacity", "Rules", "Used by policies", "Created"],
    cells: (r, c) => [
      r.name, r.data.ruleGroupType === "STATELESS" ? "Stateless" : "Stateful",
      r.data.ruleGroupType === "STATELESS" ? dash : r.data.format === "domain-list" ? `Domain list (${r.data.domainAction === "ALLOWLIST" ? "allow" : "deny"})` : r.data.format === "suricata" ? "Suricata" : "Standard",
      d(r, "capacity"),
      String(Array.isArray(r.data.parsed) ? r.data.parsed.length : Array.isArray(r.data.domains) ? r.data.domains.length : Number(r.data.ruleCount ?? 0)),
      String(c.all("firewall-policy").filter((p) => JSON.stringify(p.data).includes(`"${r.id}"`)).length),
      when(r.createdAt),
    ],
    details: (r) => [
      ["Description", d(r, "description")],
      ["Rules", String(r.data.statelessRules ?? r.data.standardRules ?? r.data.suricataRules ?? ((r.data.domains as string[]) ?? []).join("\n")) || "No rules"],
      ...(r.data.format === "domain-list"
        ? ([["Inspects", [r.data.inspectHttp && "HTTP host header", r.data.inspectTls && "TLS SNI"].filter(Boolean).join(", ") || dash]] as [string, string][])
        : []),
    ],
  },
  "va-instance": {
    columns: ["Name", "Verified Access instance ID", "Description", "Trust providers", "FIPS", "Created"],
    cells: (r) => [r.name || dash, r.id, d(r, "description"), count(r.data.trustProviderIds, "provider"), r.data.fips ? "Enabled" : "Disabled", when(r.createdAt)],
    details: (r) => [["Trust providers", d(r, "trustProviderIds")]],
  },
  "va-trust-provider": {
    columns: ["Name", "Trust provider ID", "Type", "Provider", "Policy reference name", "Created"],
    cells: (r) => [
      r.name || dash, r.id, cap(d(r, "providerType")),
      r.data.providerType === "user" ? d(r, "userProvider") : d(r, "deviceProvider"), d(r, "policyReference"), when(r.createdAt),
    ],
    details: (r) => [["Issuer", d(r, "issuer")], ["Client ID", d(r, "clientId")]],
  },
  "va-group": {
    columns: ["Name", "Verified Access group ID", "Verified Access instance", "Endpoints", "Policy", "Created"],
    cells: (r, c) => [
      r.name || dash, r.id, d(r, "instanceId"), String(c.all("va-endpoint").filter((e) => e.data.groupId === r.id).length),
      r.data.policy ? "Set" : "None (deny all)", when(r.createdAt),
    ],
    details: (r) => [["Access policy", d(r, "policy")]],
  },
  "va-endpoint": {
    columns: ["Name", "Verified Access endpoint ID", "Status", "Application domain", "Endpoint type", "Verified Access group", "VPC"],
    cells: (r, c) => [r.name || dash, r.id, status(r), d(r, "applicationDomain"), d(r, "endpointType"), d(r, "groupId"), vpcLink(r.vpcId, c)],
    details: (r) => [
      ["Endpoint domain", d(r, "endpointDomain")],
      ["Next step", `Point a CNAME for ${String(r.data.applicationDomain)} at the endpoint domain.`],
      ["Listener", `${String(r.data.protocol).toUpperCase()} ${String(r.data.port)}`],
    ],
  },
  tgw: {
    columns: ["Name", "Transit gateway ID", "Owner ID", "State", "Rivan ASN", "Attachments", "Multicast"],
    cells: (r, c) => [
      r.name || dash, r.id, c.owner, status(r), d(r, "asn"),
      String(c.all("tgw-attachment").filter((a) => a.data.tgwId === r.id).length), r.data.multicast ? "Enabled" : "Disabled",
    ],
    details: (r) => [
      ["Description", d(r, "description")],
      ["Default route table", d(r, "defaultRouteTableId")],
      ["Options", [r.data.dnsSupport && "DNS support", r.data.vpnEcmp && "VPN ECMP", r.data.defaultAssociation && "default association", r.data.defaultPropagation && "default propagation"].filter(Boolean).join(", ") || dash],
    ],
  },
  "tgw-attachment": {
    columns: ["Name", "Transit gateway attachment ID", "Transit gateway ID", "Resource type", "Resource ID", "State"],
    cells: (r) => [
      r.name || dash, r.id, d(r, "tgwId"), cap(d(r, "attachmentType")),
      r.data.attachmentType === "vpc" ? String(r.vpcId) : r.data.attachmentType === "vpn" ? d(r, "cgwId") : d(r, "peerTgwId"),
      status(r),
    ],
    details: (r) => [["Subnets", d(r, "subnetIds")], ["VPC CIDR", d(r, "cidr")]],
  },
  "tgw-policy-table": {
    columns: ["Name", "Policy table ID", "Transit gateway ID", "State", "Created"],
    cells: (r) => [r.name || dash, r.id, d(r, "tgwId"), status(r), when(r.createdAt)],
  },
  "tgw-route-table": {
    columns: ["Name", "Route table ID", "Transit gateway ID", "Default association", "Associations", "Routes", "State"],
    cells: (r) => [
      r.name || dash, r.id, d(r, "tgwId"), r.data.default ? "Yes" : "No", count(r.data.attachmentIds, "attachment"),
      String(((r.data.routes as unknown[]) ?? []).length + ((r.data.propagated as unknown[]) ?? []).length), status(r),
    ],
    details: (r) => [
      ["Routes", [
        ...((r.data.routes as { destination: string; attachmentId: string | null; blackhole: boolean }[]) ?? []).map((x) => `${x.destination} → ${x.blackhole ? "blackhole" : x.attachmentId} (static)`),
        ...((r.data.propagated as { destination: string; attachmentId: string }[]) ?? []).map((x) => `${x.destination} → ${x.attachmentId} (propagated)`),
      ].join("\n") || "No routes"],
      ["Associations", d(r, "attachmentIds")],
    ],
  },
  "tgw-multicast": {
    columns: ["Name", "Multicast domain ID", "Transit gateway ID", "IGMPv2", "Static sources", "Group addresses"],
    cells: (r) => [r.name || dash, r.id, d(r, "tgwId"), r.data.igmpv2 ? "Enabled" : "Disabled", r.data.staticSources ? "Enabled" : "Disabled", d(r, "groupAddresses")],
  },
  "tgw-metering": {
    columns: ["Name", "Metering policy ID", "Transit gateway ID", "Charged to", "Created"],
    cells: (r) => [
      r.name || dash, r.id, d(r, "tgwId"),
      r.data.payer === "source" ? "Source attachment owner" : r.data.payer === "destination" ? "Destination attachment owner" : "Transit gateway owner",
      when(r.createdAt),
    ],
  },
  "mirror-filter": {
    columns: ["Name", "Filter ID", "Description", "Inbound rules", "Outbound rules", "Network services"],
    cells: (r) => [
      r.name || dash, r.id, d(r, "description"), String(((r.data.inboundRules as unknown[]) ?? []).length),
      String(((r.data.outboundRules as unknown[]) ?? []).length), r.data.mirrorDns ? "Rivan DNS" : dash,
    ],
    details: (r) => [["Inbound rules", mirrorText(r.data.inboundRules)], ["Outbound rules", mirrorText(r.data.outboundRules)]],
  },
  "mirror-target": {
    columns: ["Name", "Target ID", "Type", "Destination", "Description"],
    cells: (r) => [r.name || dash, r.id, d(r, "targetType"), r.data.targetType === "nlb" ? d(r, "loadBalancer") : d(r, "target"), d(r, "description")],
  },
  "mirror-session": {
    columns: ["Name", "Session ID", "Source", "Target", "Filter", "Session number", "VNI", "Packet length"],
    cells: (r) => [r.name || dash, r.id, d(r, "source"), d(r, "targetId"), d(r, "filterId"), d(r, "sessionNumber"), d(r, "vni"), r.data.packetLength ? String(r.data.packetLength) : "Whole packet"],
  },
  "nfw-resource-group": {
    columns: ["Name", "Members", "Tag filters", "Resource types", "Created"],
    cells: (r, c) => [
      r.name,
      String(c.members(r).length),
      ((r.data.tagFilters as { key: string; value: string }[]) ?? []).map((t) => `${t.key}=${t.value}`).join(", ") || dash,
      kindsText(r),
      when(r.createdAt),
    ],
    details: (r, c) => [
      ["Description", d(r, "description")],
      ["Members", c.members(r).map((m) => `${m.id}${m.name ? ` (${m.name})` : ""}`).join("\n") || "No resources match yet. Resources join as soon as they carry every tag."],
      ["Resource types", kindsText(r)],
    ],
  },
  "vpc-endpoint-association": {
    columns: ["Endpoint association ID", "Firewall", "VPC", "Subnet", "Availability Zone", "Firewall endpoint ID", "Status", "Description"],
    cells: (r, c) => [
      r.id, `${d(r, "firewallId")}${c.names.get(String(r.data.firewallId)) ? ` | ${c.names.get(String(r.data.firewallId))}` : ""}`,
      vpcLink(r.vpcId, c), d(r, "subnetId"), d(r, "az"), d(r, "endpointId"), status(r), d(r, "description"),
    ],
    details: () => [["Next step", "Point the VPC's route tables at the firewall endpoint so its traffic is inspected."]],
  },
  "tls-inspection": {
    columns: ["Name", "Status", "Certificates", "Scope", "Associated policies", "Created"],
    cells: (r, c) => [
      r.name, status(r),
      `${((r.data.certificateArns as string[]) ?? []).length} server${r.data.caCertificateArn ? ", 1 CA" : ""}`,
      `${str(r.data.destinationCidrs)} : ${str(r.data.destinationPorts)}`,
      String(c.all("firewall-policy").filter((p) => p.data.tlsInspectionId === r.id).length),
      when(r.createdAt),
    ],
    details: (r) => [
      ["Description", d(r, "description")],
      ["Server certificates", ((r.data.certificateArns as string[]) ?? []).join("\n") || dash],
      ["CA certificate", d(r, "caCertificateArn")],
      ["Source ranges", d(r, "sourceCidrs")],
      ["Destination ranges", d(r, "destinationCidrs")],
      ["Destination ports", d(r, "destinationPorts")],
      ["Revocation check", r.data.revocationCheck ? `On (revoked: ${String(r.data.revokedAction)}, unknown: ${String(r.data.unknownAction)})` : "Off"],
    ],
  },
  "container-association": {
    columns: ["Name", "State", "Type", "CIDRs", "Description"],
    cells: (r) => [r.name, status(r), d(r, "clusterType"), d(r, "cidrs"), d(r, "description")],
    details: (r) => [["Cluster", d(r, "clusterName")], ["Firewall", d(r, "firewallId")]],
  },
  cgw: {
    columns: ["Name", "Customer gateway ID", "State", "BGP ASN", "IP address", "Type", "Certificate ARN"],
    cells: (r) => [r.name || dash, r.id, status(r), d(r, "bgpAsn"), d(r, "ipAddress"), d(r, "gatewayType"), d(r, "certificateArn")],
    details: (r) => [["Device", d(r, "deviceName")]],
  },
  vgw: {
    columns: ["Name", "Virtual private gateway ID", "State", "VPC attachment state", "Type", "VPC", "Rivan ASN"],
    cells: (r, c) => [r.name || dash, r.id, status(r), cap(d(r, "attachment")), d(r, "gatewayType"), vpcLink(r.vpcId, c), d(r, "asn")],
  },
  "vpn-concentrator": {
    columns: ["Name", "VPN Concentrator ID", "Transit gateway ID", "Transit gateway attachment ID", "State", "Type"],
    cells: (r) => [r.name || dash, r.id, d(r, "transitGatewayId"), d(r, "attachmentId"), status(r), d(r, "concentratorType")],
  },
  vpn: {
    columns: ["Name", "VPN ID", "State", "Virtual private gateway", "Transit gateway", "VPN Concentrator ID", "Customer gateway", "Customer gateway address", "Routing"],
    cells: (r) => [r.name || dash, r.id, status(r), d(r, "vgwId"), dash, d(r, "concentratorId"), d(r, "cgwId"), d(r, "customerIp"), cap(d(r, "routing"))],
    details: (r) => [
      ["Tunnels", ((r.data.tunnels as { outsideIp: string; insideCidr: string; status: string }[]) ?? []).map((t, i) => `Tunnel ${i + 1}: ${t.outsideIp}, inside ${t.insideCidr}, ${t.status}`).join("\n")],
      ["Static routes", d(r, "staticRoutes")],
      ["Tunnel status", "Tunnels come up once your device connects. Download the configuration to set it up."],
    ],
  },
  "client-vpn": {
    columns: ["Name", "Client VPN endpoint ID", "State", "VPC ID", "Transit Gateway ID", "Client CIDR"],
    cells: (r, c) => [r.name || dash, r.id, status(r), vpcLink(r.vpcId, c), dash, d(r, "clientCidr")],
    details: (r) => [
      ["DNS name", d(r, "dnsName")],
      ["Transport", `${String(r.data.transport).toUpperCase()} ${d(r, "vpnPort")}, split-tunnel ${r.data.splitTunnel ? "on" : "off"}`],
      ["Authentication", r.data.authType === "mutual" ? "Mutual (certificates)" : "User-based"],
      ["Target networks", ((r.data.associations as { subnetId: string; az: string }[]) ?? []).map((a) => `${a.subnetId} (${a.az})`).join("\n") || "None yet. Associate a subnet so clients can connect."],
      ["Authorization rules", ((r.data.authorizationRules as { destination: string; group: string }[]) ?? []).map((a) => `${a.destination}: ${a.group}`).join("\n") || "None yet. Add a rule to let clients reach the VPC."],
    ],
  },
};

type MirrorRule = { rule: number; action: string; protocol: string; source: string; destination: string; port: string };
const mirrorLines = (v: unknown) =>
  ((v as MirrorRule[]) ?? []).map((x) => `${x.rule} ${x.action} ${x.protocol} ${x.source} ${x.destination}${x.port && x.port !== "ANY" ? ` ${x.port}` : ""}`);
const mirrorText = (v: unknown) => mirrorLines(v).join("\n") || "No rules";

const bytes = (n: unknown) => {
  const b = Number(n ?? 0);
  if (!b) return dash;
  return b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KiB` : `${(b / 1048576).toFixed(1)} MiB`;
};
const local = (ms: number) => new Date(ms).toLocaleString("en-US", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" }) + " (UTC)";

const RDS_VIEWS: Record<string, View> = {
  "rds-snapshot": {
    columns: ["Snapshot name", "Engine version", "DB instance or cluster", "Snapshot creation time", "DB Instance created time", "Status", "Size"],
    cells: (r) => [r.name, d(r, "engineVersion"), d(r, "instanceName"), local(r.createdAt), r.data.instanceCreatedAt ? local(Number(r.data.instanceCreatedAt)) : dash, status(r), r.data.simulated ? "Simulated" : bytes(r.data.sizeBytes)],
    details: (r) => [
      ["Engine", `${d(r, "engine")} ${d(r, "engineVersion")}`], ["Master username", d(r, "masterUsername")],
      ["Allocated storage", `${d(r, "storageGb")} GiB`], ["Type", r.data.kind === "system" ? "System (automated)" : "Manual"],
    ],
  },
  "rds-subnet-group": {
    columns: ["Name", "Description", "Status", "VPC"],
    cells: (r, c) => [r.name, d(r, "description"), status(r), vpcLink(r.vpcId, c)],
    details: (r, c) => [
      ["Subnets", ((r.data.subnetIds as string[]) ?? []).map((s) => { const sub = c.all("subnet").find((x) => x.id === s); return `${s} (${String(sub?.data.az ?? "?")}, ${String(sub?.data.cidr ?? "?")})`; }).join("\n") || dash],
      ["Used by", c.all("rds-instance").filter((i) => i.data.subnetGroupId === r.id).map((i) => i.name).join(", ") || "No DB instances"],
    ],
  },
  "rds-param-group": {
    columns: ["Name", "Family", "Type", "Description", "Changed parameters", "Used by"],
    cells: (r, c) => [
      r.name, d(r, "family"), "DB Parameter Group", d(r, "description"), String(Object.keys((r.data.parameters as object) ?? {}).length),
      count(c.all("rds-instance").filter((i) => i.data.paramGroupId === r.id).map((i) => i.id), "instance"),
    ],
    details: (r) => [["Parameters", Object.entries((r.data.parameters as Record<string, string>) ?? {}).map(([k, v]) => `${k} = ${v}`).join("\n") || "All defaults"]],
  },
  "rds-option-group": {
    columns: ["Name", "Description", "Engine", "Engine version", "Options"],
    cells: (r) => [r.name, d(r, "description"), r.data.engine === "mariadb" ? "MariaDB" : "MySQL Community", d(r, "major"), ((r.data.options as { name: string }[]) ?? []).map((o) => o.name).join(", ") || dash],
  },
  "rds-proxy": {
    columns: ["Proxy identifier", "Status", "Engine family", "Target database", "Endpoint", "Idle timeout"],
    cells: (r, c) => [r.name, status(r), r.data.engineFamily === "POSTGRESQL" ? "PostgreSQL" : "MariaDB and MySQL", c.names.get(String(r.data.targetInstanceId)) ?? d(r, "targetInstanceId"), d(r, "endpoint"), `${d(r, "idleTimeout")} minutes`],
    details: (r) => [["TLS", r.data.requireTls ? "Required" : "Optional"], ["IAM authentication", r.data.iamAuth ? "On" : "Off"], ["Note", "Proxies are recorded in this lab; connect to the database endpoint directly."]],
  },
  "rds-capacity": {
    columns: ["ID", "Name", "Status", "Engine", "DB instance class", "Reserved capacity per AZ", "Start date", "End date"],
    cells: (r) => [r.id, r.name, status(r), d(r, "engine"), d(r, "instanceClass"), d(r, "countPerAz"), when(Number(r.data.startsAt)), when(Number(r.data.endsAt))],
  },
  "rds-event-sub": {
    columns: ["Name", "Status", "Email", "Source type", "Categories"],
    cells: (r) => [r.name, status(r), d(r, "email"), d(r, "sourceType"), ((r.data.categories as string[]) ?? []).join(", ") || "All"],
    details: (r) => [["Specific sources", d(r, "sourceIds")]],
  },
};

const kindsText = (r: VpcResource) =>
  [r.data.includeInstances && "EC2 instances", r.data.includeSubnets && "Subnets", r.data.includeEndpoints && "VPC endpoints"]
    .filter(Boolean)
    .join(", ") || dash;

function subnetsUsing(r: VpcResource, c: Ctx) {
  return c.all("subnet").filter((s) => s.data.networkAclId === r.id).map((s) => s.id);
}

/** Shared server body for every networking list page (see lib/network-specs.ts). */
export async function NetworkResourcePage({
  type,
  vpcFilter,
  showList,
  frame,
}: {
  type: NetworkType;
  vpcFilter?: string;
  /** Shown inside the EC2 console (Security Groups, Elastic IPs): EC2 breadcrumbs and instance usage. */
  frame?: "ec2";
  /** Rule groups show the DNS Firewall overview until the first one exists; this skips it. */
  showList?: boolean;
}) {
  const spec = NETWORK_SPECS[type];
  const baseView = VIEWS[type] ?? MORE_VIEWS[type] ?? RDS_VIEWS[type];
  const rds = spec.service === "rds";
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const cache = new Map<string, VpcResource[]>();
  const all = (t: string) => {
    if (!cache.has(t)) cache.set(t, listResources(account.id, region, t as VpcType));
    return cache.get(t)!;
  };
  const listNames = new Map<string, string>([
    ...MANAGED_DOMAIN_LISTS.map((m) => [managedListId(region, m.key), m.name] as [string, string]),
    ...all("dns-domain-list").map((l) => [l.id, l.name] as [string, string]),
  ]);
  const view = frame === "ec2" && type === "sg" ? withInstances(baseView, instancesBySecurityGroup(account.id, region)) : baseView;
  const ctx: Ctx = {
    names: namesById(account.id),
    owner: account.accountId,
    all,
    listNames,
    members: (g) => resourceGroupMembers(account.id, region, g),
    frame,
  };

  if (type === "dns-rule-group" && !showList && all(type).length === 0) {
    return (
      <div>
        <Breadcrumbs items={[{ label: "VPC", href: "/console/vpc" }, { label: "DNS Firewall" }]} />
        <DnsFirewallLanding />
      </div>
    );
  }

  const rows: NetworkRow[] = all(type)
    .filter((r) => type !== "rds-snapshot" || r.data.kind !== "system")
    .filter((r) => {
      if (!vpcFilter || !spec.vpcScoped) return true;
      return r.vpcId === vpcFilter || r.data.peerVpcId === vpcFilter;
    })
    .map((r) => {
      // Extra facts the action forms prefill from.
      const data = { ...r.data };
      if (type === "nacl") data.subnetIds = subnetsUsing(r, ctx);
      if (type === "sg" && data.groupName === "default") data.default = true;
      if (type === "rds-param-group") {
        data.parameters = Object.entries((r.data.parameters as Record<string, string>) ?? {}).map(([k, v]) => `${k}=${v}`).join("\n");
      }
      if (type === "tgw-route-table") {
        data.routes = ((r.data.routes as { destination: string; attachmentId: string | null; blackhole: boolean }[]) ?? [])
          .map((x) => `${x.destination} ${x.blackhole ? "blackhole" : x.attachmentId}`)
          .join("\n");
      }
      if (type === "mirror-filter") {
        data.inboundRules = mirrorLines(r.data.inboundRules).join("\n");
        data.outboundRules = mirrorLines(r.data.outboundRules).join("\n");
      }
      if (type === "nfw-resource-group") {
        data.tagFilters = ((r.data.tagFilters as { key: string; value: string }[]) ?? []).map((t) => `${t.key}=${t.value}`).join("\n");
      }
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

  const extra = extraTabs(type, region, ctx, account);
  return (
    <div>
      <Breadcrumbs
        items={[
          frame === "ec2" ? { label: "EC2", href: "/console/ec2" } : rds ? { label: "RDS", href: "/console/rds" } : { label: "VPC", href: "/console/vpc" },
          { label: BREADCRUMB[type] ?? spec.label },
        ]}
      />
      <div className="px-4 pb-10 pt-4 sm:px-6">
        <NetworkResourceList
          type={type}
          columns={view.columns}
          rows={rows}
          options={buildOptions(account, region)}
          note={vpcFilter && spec.vpcScoped ? `Showing resources in ${vpcFilter}.` : undefined}
          {...extra}
        />
      </div>
    </div>
  );
}

/** Adds an "Instances" column: the EC2 instances that use each security group. */
function withInstances(view: View, using: Map<string, { id: string; name: string }[]>): View {
  const links = (r: VpcResource): ReactNode => {
    const list = using.get(r.id) ?? [];
    if (!list.length) return dash;
    return list.map((i, n) => (
      <span key={i.id}>
        {n > 0 && ", "}
        <Link href={`/console/ec2/instances/${i.id}`} className="underline decoration-1 underline-offset-2 hover:text-link">
          {i.name ? `${i.name} (${i.id})` : i.id}
        </Link>
      </span>
    ));
  };
  return {
    columns: [...view.columns, "Instances"],
    cells: (r, c) => [...view.cells(r, c), links(r)],
    details: (r, c) => [
      ...(view.details?.(r, c) ?? []),
      ["Used by instances", (using.get(r.id) ?? []).map((i) => (i.name ? `${i.name} (${i.id})` : i.id)).join("\n") || dash],
    ],
  };
}

const BREADCRUMB: Partial<Record<NetworkType, string>> = {
  "dns-rule-group": "DNS Firewall: Rule groups",
  "dns-domain-list": "DNS Firewall: Domain lists",
  firewall: "Network Firewall: Firewalls",
  "firewall-policy": "Network Firewall: Firewall policies",
  "container-association": "Network Firewall: Container associations",
  "nfw-rule-group": "Network Firewall: Rule groups",
  "tls-inspection": "Network Firewall: TLS inspection configurations",
  "nfw-resource-group": "Network Firewall: Resource groups",
  "vpc-endpoint-association": "Network Firewall: VPC endpoint associations",
  "vpn-concentrator": "VPN Concentrators",
};

/** Read-only tabs next to the main list (Domain lists, Firewalls, Snapshots, Parameter groups). */
function extraTabs(type: NetworkType, region: string, ctx: Ctx, account: { id: string; accountId: string }) {
  if (type === "rds-snapshot") {
    const system: StaticRow[] = ctx.all("rds-snapshot").filter((s) => s.data.kind === "system").map((s) => ({
      id: s.id,
      cells: [s.name, String(s.data.engineVersion), String(s.data.instanceName), local(s.createdAt), s.data.retained ? "Retained" : "Available", s.data.simulated ? "Simulated" : bytes(s.data.sizeBytes)],
      details: [["Engine", `${String(s.data.engine)} ${String(s.data.engineVersion)}`], ["Restore it", "Use Automated backups → Restore to point in time."]],
    }));
    const exportRows: StaticRow[] = listExportTasks(account, region).map((e) => ({
      id: e.id,
      cells: [e.id, e.sourceEngine, e.status, `s3://${e.bucket}/${e.prefix ? `${e.prefix}/` : ""}${e.id}/`, e.snapshotName],
      details: [
        ["Snapshot", e.snapshotName],
        ["Status", e.status],
        ["Message", e.message],
        ["Created", when(e.createdAt)],
        ["Completed", e.completedAt ? when(e.completedAt) : dash],
      ],
    }));
    const empty = (id: string, label: string, title: string, text: string) => ({
      id, label, content: <StaticTable title={title} columns={["Snapshot name", "Engine version", "DB instance or cluster", "Snapshot creation time", "Status"]} rows={[]} empty={text} />,
    });
    return {
      title: "Manual snapshots",
      mainTabLabel: "Manual",
      tabs: [
        {
          id: "system", label: "System",
          content: <StaticTable title="System snapshots" description="Automated daily backups, kept for each DB instance's backup retention period." columns={["Snapshot name", "Engine version", "DB instance or cluster", "Snapshot creation time", "Status", "Size"]} rows={system} empty="No system snapshots" emptyHint="They appear once a day for DB instances with automated backups turned on." refresh />,
        },
        empty("shared", "Shared with me", "Shared with me", "No snapshots have been shared with you"),
        empty("public", "Public", "Public snapshots", "No public snapshots"),
        empty("backup", "Backup service", "Backup service snapshots", "No snapshots from a backup service"),
        {
          id: "exports", label: "Exports in Amazon S3",
          content: <StaticTable title="Exports in Amazon S3" columns={["Name", "Source type", "Status", "S3 bucket", "Source"]} rows={exportRows} empty="No exports created" emptyHint="Select a snapshot and choose Actions → Export to Amazon S3, or open Exports in Amazon S3." emptyLink={{ label: "Open Exports in Amazon S3", href: "/console/rds/exports" }} refresh />,
        },
      ],
    };
  }
  if (type === "rds-param-group") {
    const defaults: StaticRow[] = RDS_FAMILIES.map((f) => ({
      id: `default.${f}`,
      cells: [`default.${f}`, f, "DB Parameter Group", `Default parameter group for ${f}`],
      details: [["Parameters", RDS_PARAMETERS[engineOfFamily(f)].map((p) => `${p.name} = ${p.default}  (${p.description})`).join("\n")]],
    }));
    return {
      title: "Custom parameter groups",
      mainTabLabel: "Custom",
      tabs: [{ id: "default", label: "Default", content: <StaticTable title="Default parameter groups" columns={["Name", "Family", "Type", "Description"]} rows={defaults} empty="No parameter groups" /> }],
    };
  }
  if (type === "dns-domain-list") {
    const managed: StaticRow[] = MANAGED_DOMAIN_LISTS.map((m) => ({
      id: managedListId(region, m.key),
      cells: [m.name, managedListId(region, m.key)],
      details: [["Description", m.description], ["Domains", m.domains.join("\n")], ["Managed by", "Rivan"]],
    }));
    const auto: StaticRow[] = ctx.all("dns-rule-group").flatMap((g) =>
      ((g.data.rules as (DnsRule & { autoAllowlist?: { id: string; domains: string[] } })[]) ?? [])
        .filter((r) => r.action === "AUTO_ALLOWLIST" && r.autoAllowlist)
        .map((r) => ({
          id: r.autoAllowlist!.id,
          cells: [`${g.name}-${r.name}`, r.autoAllowlist!.id, "Learning", g.id],
          details: [["Learned domains", r.autoAllowlist!.domains.join("\n") || "None yet"], ["Rule group", `${g.name} (${g.id})`]] as [string, string][],
        })),
    );
    return {
      title: "Owned domain lists",
      mainTabLabel: "Owned domain lists",
      cardDescription: "You create and maintain these domain lists.",
      tabs: [
        {
          id: "managed",
          label: "Rivan managed domain lists",
          content: (
            <StaticTable title="Rivan managed domain lists" description="Rivan creates and maintains these domain lists for you." columns={["Name", "ID"]} rows={managed} empty="No domain lists" />
          ),
        },
        {
          id: "auto",
          label: "Automated Allowlists",
          content: (
            <StaticTable
              title="Automated Allowlists"
              description="DNS Firewall creates and maintains these domain lists from your VPCs' DNS queries."
              columns={["Name", "ID", "Status", "Rule group ID"]}
              rows={auto}
              empty="No Automated Allowlists"
              emptyHint="Automated Allowlists are created together with an Automated Allowlist rule in a rule group."
              emptyLink={{ label: "Go to rule groups", href: "/console/vpc/dns-firewall-rule-groups?list=1" }}
            />
          ),
        },
      ],
    };
  }
  if (type === "firewall") {
    return {
      title: "Firewalls",
      mainTabLabel: "Network firewalls",
      tabs: [
        {
          id: "internet",
          label: "Internet firewalls",
          badge: "NSM managed",
          content: (
            <StaticTable
              title="Internet firewalls"
              description="Generated by Network Security Manager from Internet Protection deployments. Change them in Network Security Manager."
              columns={["Firewall name", "Status", "Configuration sync state", "Enforcement mode", "Policy mode", "Protected VPC", "Associated policy"]}
              rows={[]}
              empty="No Internet firewalls"
              refresh
              externalCreate={{ label: "Create in Network Security Manager", why: "Network Security Manager isn't available in Rivan Console yet." }}
            />
          ),
        },
      ],
    };
  }
  return {};
}
