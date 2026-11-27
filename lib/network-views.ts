import "server-only";
import type { CidrReservation, SubnetShare } from "./subnet-store";
import type { Route } from "./route-table-store";
import type { Tag } from "./vpc-plan";
import { listResources, namesById, type FlowLog, type VpcResource } from "./vpc-store";
import { arnFor, type RelatedResource } from "./vpc-views";
import { db } from "./db";

export type RouteRow = Route & { origin: string; targetHref: string | null };
export type AclRule = { rule: number | string; protocol: string; port: string; source?: string; action: string };

export type SubnetView = {
  id: string;
  name: string;
  arn: string;
  state: string;
  cidr: string;
  availableIps: number;
  az: string;
  azId: string;
  region: string;
  vpcId: string;
  vpcName: string;
  isPublic: boolean;
  routeTable: { id: string; name: string; explicit: boolean; routes: RouteRow[] } | null;
  nacl: { id: string; name: string; isDefault: boolean; inbound: AclRule[]; outbound: AclRule[] } | null;
  mapPublicIp: boolean;
  hostnameType: "ip-name" | "resource-name";
  dnsA: boolean;
  ownerId: string;
  tags: Tag[];
  flowLogs: FlowLog[];
  reservations: CidrReservation[];
  shares: SubnetShare[];
  related: RelatedResource[];
  apiUrl: string;
  routeTableOptions: { id: string; label: string }[];
  naclOptions: { id: string; label: string }[];
};

export type RouteTableView = {
  id: string;
  name: string;
  arn: string;
  main: boolean;
  vpcId: string;
  vpcName: string;
  ownerId: string;
  routes: RouteRow[];
  explicitSubnets: { id: string; name: string; cidr: string }[];
  implicitSubnets: { id: string; name: string; cidr: string }[];
  edgeIgw: { id: string; name: string; state: string } | null;
  vpcSubnets: { id: string; name: string; cidr: string; routeTableId: string | null; explicitTable: string | null }[];
  vpcIgws: { id: string; name: string }[];
  targetOptions: { id: string; label: string; kind: "igw" | "nat" | "endpoint" }[];
  tags: Tag[];
  flowLogs: FlowLog[];
  related: RelatedResource[];
  apiUrl: string;
};

const LIST: Record<string, string> = {
  igw: "internet-gateways",
  nat: "nat-gateways",
  vpce: "endpoints",
};

/** Local routes always mirror the VPC's current CIDR blocks; the rest come from the table. */
function routeRows(routes: Route[] | undefined, vpc: VpcResource | undefined, vpcId: string): RouteRow[] {
  const blocks = vpc ? [String(vpc.data.cidr), ...((vpc.data.secondaryCidrs as string[]) ?? [])] : [];
  const local: Route[] = blocks.map((b) => ({ destination: b, target: "local", state: "active" }));
  const rest = (routes ?? []).filter((r) => r.target !== "local");
  return [...(vpc ? local : (routes ?? []).filter((r) => r.target === "local")), ...rest].map((r) => {
    const prefix = r.target.split("-")[0];
    return {
      ...r,
      origin: r.target === "local" ? "Create Route Table" : "Create Route",
      targetHref: LIST[prefix] ? `/console/vpc/${LIST[prefix]}?vpc=${vpcId}` : null,
    };
  });
}

/** All network resources of one account+region, loaded once per page. */
function load(accountUuid: string, region: string) {
  const rows = db
    .prepare("SELECT * FROM vpc_resources WHERE account_id = ? AND region = ?")
    .all(accountUuid, region) as { id: string; type: string; name: string; vpc_id: string | null; state: string; data: string; region: string; created_at: number }[];
  return rows.map(
    (r): VpcResource => ({
      id: r.id,
      region: r.region,
      type: r.type as VpcResource["type"],
      name: r.name,
      vpcId: r.vpc_id,
      state: r.state,
      data: JSON.parse(r.data),
      createdAt: r.created_at,
    }),
  );
}

const label = (r: VpcResource) => (r.name ? `${r.id} | ${r.name}` : r.id);

export function listSubnetViews(accountUuid: string, region: string, ownerId: string): SubnetView[] {
  const all = load(accountUuid, region);
  const names = namesById(accountUuid);
  return all
    .filter((r) => r.type === "subnet")
    .sort((a, b) => b.createdAt - a.createdAt || a.name.localeCompare(b.name))
    .map((s) => {
      const d = s.data;
      const inVpc = all.filter((r) => r.vpcId === s.vpcId);
      const tables = inVpc.filter((r) => r.type === "route-table");
      const explicit = tables.find((t) => ((t.data.subnetIds as string[]) ?? []).includes(s.id));
      const rt = explicit ?? tables.find((t) => t.data.main);
      const acl = inVpc.find((r) => r.id === d.networkAclId);
      const nat = inVpc.find((r) => r.type === "nat" && r.data.subnetId === s.id);
      const related: RelatedResource[] = [
        { type: "VPC", id: s.vpcId!, name: names.get(s.vpcId!) ?? "", state: "available", href: `/console/vpc/vpcs/${s.vpcId}` },
        ...(rt ? [{ type: "Route table", id: rt.id, name: rt.name, state: rt.state, href: `/console/vpc/route-tables?id=${rt.id}` }] : []),
        ...(acl ? [{ type: "Network ACL", id: acl.id, name: acl.name, state: acl.state, href: `/console/vpc/network-acls?vpc=${s.vpcId}` }] : []),
        ...(nat ? [{ type: "NAT gateway", id: nat.id, name: nat.name, state: nat.state, href: `/console/vpc/nat-gateways?vpc=${s.vpcId}` }] : []),
      ];
      return {
        id: s.id,
        name: s.name,
        arn: arnFor(s.region, ownerId, "subnet", s.id),
        state: s.state,
        cidr: String(d.cidr),
        availableIps: Number(d.availableIps ?? 0),
        az: String(d.az),
        azId: String(d.azId),
        region: s.region,
        vpcId: s.vpcId!,
        vpcName: names.get(s.vpcId!) ?? "",
        isPublic: !!d.public,
        routeTable: rt ? { id: rt.id, name: rt.name, explicit: !!explicit, routes: routeRows(rt.data.routes as Route[], all.find((r) => r.id === s.vpcId), s.vpcId!) } : null,
        nacl: acl
          ? { id: acl.id, name: acl.name, isDefault: !!acl.data.default, inbound: (acl.data.inbound as AclRule[]) ?? [], outbound: (acl.data.outbound as AclRule[]) ?? [] }
          : null,
        mapPublicIp: !!d.mapPublicIp,
        hostnameType: (d.hostnameType as "ip-name" | "resource-name") ?? "ip-name",
        dnsA: !!d.dnsA,
        ownerId,
        tags: [...(s.name ? [{ key: "Name", value: s.name }] : []), ...((d.tags as Tag[]) ?? [])],
        flowLogs: (d.flowLogs as FlowLog[]) ?? [],
        reservations: (d.cidrReservations as CidrReservation[]) ?? [],
        shares: (d.shares as SubnetShare[]) ?? [],
        related,
        apiUrl: `/api/vpc/subnets/${s.id}`,
        routeTableOptions: tables.map((t) => ({ id: t.id, label: label(t) + (t.data.main ? " (main)" : "") })),
        naclOptions: inVpc.filter((r) => r.type === "nacl").map((a) => ({ id: a.id, label: label(a) + (a.data.default ? " (default)" : "") })),
      };
    });
}

export function listRouteTableViews(accountUuid: string, region: string, ownerId: string): RouteTableView[] {
  const all = load(accountUuid, region);
  const names = namesById(accountUuid);
  return all
    .filter((r) => r.type === "route-table")
    .sort((a, b) => Number(a.data.main) - Number(b.data.main) || a.name.localeCompare(b.name) || b.createdAt - a.createdAt)
    .map((rt) => {
      const inVpc = all.filter((r) => r.vpcId === rt.vpcId);
      const subnets = inVpc.filter((r) => r.type === "subnet");
      const tables = inVpc.filter((r) => r.type === "route-table");
      const explicitOf = (id: string) => tables.find((t) => ((t.data.subnetIds as string[]) ?? []).includes(id))?.id ?? null;
      const ids = (rt.data.subnetIds as string[]) ?? [];
      const brief = (s: VpcResource) => ({ id: s.id, name: s.name, cidr: String(s.data.cidr) });
      const igw = inVpc.find((r) => r.id === rt.data.edgeIgwId);
      const routes = routeRows(rt.data.routes as Route[], all.find((r) => r.id === rt.vpcId), rt.vpcId!);
      const targetIds = new Set(routes.map((r) => r.target));
      return {
        id: rt.id,
        name: rt.name,
        arn: arnFor(rt.region, ownerId, "route-table", rt.id),
        main: !!rt.data.main,
        vpcId: rt.vpcId!,
        vpcName: names.get(rt.vpcId!) ?? "",
        ownerId,
        routes,
        explicitSubnets: subnets.filter((s) => ids.includes(s.id)).map(brief),
        implicitSubnets: subnets.filter((s) => !explicitOf(s.id)).map(brief),
        edgeIgw: igw ? { id: igw.id, name: igw.name, state: igw.state } : null,
        vpcSubnets: subnets.map((s) => ({ ...brief(s), routeTableId: (s.data.routeTableId as string) ?? null, explicitTable: explicitOf(s.id) })),
        vpcIgws: inVpc.filter((r) => r.type === "igw").map((g) => ({ id: g.id, name: g.name })),
        targetOptions: inVpc
          .filter((r) => r.type === "igw" || r.type === "nat" || r.type === "endpoint")
          .map((r) => ({ id: r.id, label: label(r), kind: r.type as "igw" | "nat" | "endpoint" })),
        tags: [...(rt.name ? [{ key: "Name", value: rt.name }] : []), ...((rt.data.tags as Tag[]) ?? [])],
        flowLogs: [],
        related: [
          { type: "VPC", id: rt.vpcId!, name: names.get(rt.vpcId!) ?? "", state: "available", href: `/console/vpc/vpcs/${rt.vpcId}` },
          ...subnets.filter((s) => ids.includes(s.id)).map((s) => ({ type: "Subnet", id: s.id, name: s.name, state: s.state, href: `/console/vpc/subnets?id=${s.id}` })),
          ...inVpc
            .filter((r) => targetIds.has(r.id))
            .map((r) => ({ type: r.type === "igw" ? "Internet gateway" : r.type === "nat" ? "NAT gateway" : "Endpoint", id: r.id, name: r.name, state: r.state, href: `/console/vpc/${LIST[r.id.split("-")[0]]}?vpc=${rt.vpcId}` })),
        ],
        apiUrl: `/api/vpc/route-tables/${rt.id}`,
      };
    });
}

/** VPCs for "Select a VPC" dropdowns on the create pages. */
export function vpcOptions(accountUuid: string, region: string) {
  return listResources(accountUuid, region, "vpc").map((v) => ({
    id: v.id,
    name: v.name,
    cidrs: [v.data.cidr as string, ...((v.data.secondaryCidrs as string[]) ?? [])],
  }));
}
