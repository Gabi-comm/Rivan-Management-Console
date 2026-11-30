import "server-only";
import { graphFromResources, type ResourceGraph } from "./vpc-graph";
import type { Tag } from "./vpc-plan";
import { getResource, listByVpc, listResources, type FlowLog, type VpcResource } from "./vpc-store";

export type RelatedResource = { type: string; id: string; name: string; state: string; href: string };

export type VpcView = {
  id: string;
  name: string;
  region: string;
  arn: string;
  state: string;
  cidr: string;
  secondaryCidrs: string[];
  ipv6Cidr: string | null;
  tenancy: string;
  dnsHostnames: boolean;
  dnsResolution: boolean;
  dhcpOptionsId: string;
  mainRouteTableId: string;
  mainNetworkAclId: string;
  defaultSecurityGroupId: string;
  isDefault: boolean;
  ownerId: string;
  blockPublicAccess: string;
  encryptionControlId: string | null;
  encryptionMode: string | null;
  tags: Tag[]; // includes Name
  flowLogs: FlowLog[];
  internetMonitor: string | null;
  related: RelatedResource[];
  graph: ResourceGraph;
  apiUrl: string;
};

const TYPE_LABEL: Record<string, { label: string; slug: string }> = {
  subnet: { label: "Subnet", slug: "subnets" },
  "route-table": { label: "Route table", slug: "route-tables" },
  igw: { label: "Internet gateway", slug: "internet-gateways" },
  nat: { label: "NAT gateway", slug: "nat-gateways" },
  eip: { label: "Elastic IP", slug: "elastic-ips" },
  endpoint: { label: "Endpoint", slug: "endpoints" },
  nacl: { label: "Network ACL", slug: "network-acls" },
  sg: { label: "Security group", slug: "security-groups" },
  "encryption-control": { label: "Encryption control", slug: "vpcs?tab=encryption" },
  // RDS resources placed in this VPC link to the RDS console.
  "rds-instance": { label: "DB instance", slug: "/console/rds/databases/:id" },
  "rds-subnet-group": { label: "DB subnet group", slug: "/console/rds/subnet-groups" },
  "rds-proxy": { label: "RDS proxy", slug: "/console/rds/proxies" },
};

export function arnFor(region: string, ownerId: string, type: string, id: string) {
  return `arn:rivan:ec2:${region}:${ownerId}:${type}/${id}`;
}

export function buildVpcView(vpc: VpcResource, items: VpcResource[]): VpcView {
  const d = vpc.data as Record<string, unknown>;
  const ec = items.find((i) => i.type === "encryption-control");
  const ownerId = String(d.ownerId ?? "");
  return {
    id: vpc.id,
    name: vpc.name,
    region: vpc.region,
    arn: arnFor(vpc.region, ownerId, "vpc", vpc.id),
    state: vpc.state,
    cidr: String(d.cidr),
    secondaryCidrs: (d.secondaryCidrs as string[]) ?? [],
    ipv6Cidr: (d.ipv6Cidr as string | null) ?? null,
    tenancy: String(d.tenancy ?? "default"),
    dnsHostnames: !!d.dnsHostnames,
    dnsResolution: d.dnsResolution !== false,
    dhcpOptionsId: String(d.dhcpOptionsId ?? ""),
    mainRouteTableId: String(d.mainRouteTableId ?? ""),
    mainNetworkAclId: String(d.mainNetworkAclId ?? ""),
    defaultSecurityGroupId: String(d.defaultSecurityGroupId ?? ""),
    isDefault: !!d.isDefault,
    ownerId,
    blockPublicAccess: String(d.blockPublicAccess ?? "Off"),
    encryptionControlId: ec?.id ?? null,
    encryptionMode: ec ? String(ec.data.mode) : null,
    tags: [...(vpc.name ? [{ key: "Name", value: vpc.name }] : []), ...((d.tags as Tag[]) ?? [])],
    flowLogs: (d.flowLogs as FlowLog[]) ?? [],
    internetMonitor: (d.internetMonitor as string | null) ?? null,
    related: items
      .filter((i) => i.id !== vpc.id && TYPE_LABEL[i.type])
      .map((i) => {
        const t = TYPE_LABEL[i.type];
        const href = t.slug.startsWith("/") ? t.slug.replace(":id", i.id)
          : t.slug.includes("?") ? `/console/vpc/${t.slug}` : `/console/vpc/${t.slug}?vpc=${vpc.id}`;
        return { type: t.label, id: i.id, name: i.name, state: i.state, href };
      }),
    graph: graphFromResources(vpc, items),
    apiUrl: `/api/vpc/${vpc.id}`,
  };
}

export function getVpcView(accountUuid: string, vpcId: string): VpcView | null {
  const vpc = getResource(accountUuid, vpcId);
  if (!vpc || vpc.type !== "vpc") return null;
  return buildVpcView(vpc, listByVpc(accountUuid, vpcId));
}

export function listVpcViews(accountUuid: string, region: string): VpcView[] {
  return listResources(accountUuid, region, "vpc").map((v) => buildVpcView(v, listByVpc(accountUuid, v.id)));
}
