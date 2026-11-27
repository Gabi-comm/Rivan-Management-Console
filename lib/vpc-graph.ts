/**
 * Resource map model: VPC → Subnets → Route tables → Network connections.
 * Built either from a create plan (preview) or from stored resources (live VPC).
 * Client + server safe.
 */
import type { VpcInput, VpcPlan } from "./vpc-plan";

export type GraphNode = { id: string; label: string; details: string[] };
export type GraphSubnet = GraphNode & { az: string; public: boolean; badge: string };
export type GraphRouteTable = GraphNode & { subnetIds: string[]; targetIds: string[] };
export type ResourceGraph = {
  vpc: GraphNode;
  subnets: GraphSubnet[];
  routeTables: GraphRouteTable[];
  connections: GraphNode[];
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const azLetter = (az: string) => az.slice(-1).toUpperCase();

function subnetOrder(a: GraphSubnet, b: GraphSubnet) {
  return a.az.localeCompare(b.az) || Number(b.public) - Number(a.public) || a.label.localeCompare(b.label);
}

function routeDetails(subnetCount: number, routeCount: number) {
  return [
    subnetCount ? plural(subnetCount, "subnet association") : "No subnet associations",
    `${plural(routeCount, "route")} including local`,
  ];
}

function connectionDetails(
  kind: "igw" | "nat" | "vpce",
  subnets: GraphSubnet[],
  routeTables: GraphRouteTable[],
  id: string,
  natIds: Set<string>,
): string[] {
  if (kind === "vpce") return ["Gateway endpoint to S3"];
  if (kind === "nat") {
    const users = routeTables.filter((r) => r.targetIds.includes(id)).flatMap((r) => r.subnetIds);
    return ["NAT gateway", `${plural(users.length, "private subnet")} route through it`];
  }
  const viaIgw = routeTables.filter((r) => r.targetIds.includes(id)).flatMap((r) => r.subnetIds);
  const viaNat = routeTables.filter((r) => r.targetIds.some((t) => natIds.has(t))).flatMap((r) => r.subnetIds);
  const pub = subnets.filter((s) => viaIgw.includes(s.id)).length;
  const priv = subnets.filter((s) => !s.public && viaNat.includes(s.id)).length;
  return ["Internet gateway", `Internet routes to ${plural(pub, "public subnet")}`, `${plural(priv, "private subnet")} route to the Internet`];
}

/** Preview for the Create VPC form (main route table is not shown, like the real wizard). */
export function graphFromPlan(plan: VpcPlan, input: VpcInput): ResourceGraph {
  const subnets: GraphSubnet[] = plan.subnets
    .map((s) => ({
      id: s.key,
      label: s.name || s.key,
      az: s.az,
      public: s.public,
      badge: azLetter(s.az),
      details: [s.cidr, "No IPv6"],
    }))
    .sort(subnetOrder);
  const routeTables: GraphRouteTable[] = plan.routeTables
    .filter((r) => !r.main)
    .map((r) => ({
      id: r.key,
      label: r.name || r.key,
      subnetIds: r.subnetKeys,
      targetIds: [...new Set(r.routes.map((x) => x.targetKey))],
      details: routeDetails(r.subnetKeys.length, r.routes.length + 1),
    }));
  const natIds = new Set(plan.connections.filter((c) => c.kind === "nat").map((c) => c.key));
  const connections = plan.connections.map((c) => ({
    id: c.key,
    label: c.name || c.key,
    details: connectionDetails(c.kind, subnets, routeTables, c.key, natIds),
  }));
  return {
    vpc: {
      id: "vpc",
      label: plan.vpcName || "vpc",
      details: [plan.cidr, input.ipv6 === "rivan" ? "Rivan-provided IPv6" : "No IPv6"],
    },
    subnets,
    routeTables,
    connections,
  };
}

/** Minimal stored-resource shape (matches VpcResource from the store). */
export type StoredResource = { id: string; type: string; name: string; data: Record<string, unknown> };

export function graphFromResources(vpc: StoredResource, items: StoredResource[]): ResourceGraph {
  const subnets: GraphSubnet[] = items
    .filter((r) => r.type === "subnet")
    .map((r) => {
      const az = String(r.data.az);
      return {
        id: r.id,
        label: r.name || r.id,
        az,
        public: !!r.data.public,
        badge: azLetter(az),
        details: [String(r.data.cidr), r.data.ipv6Cidr ? String(r.data.ipv6Cidr) : "No IPv6"],
      };
    })
    .sort(subnetOrder);
  const connectionItems = items.filter((r) => r.type === "igw" || r.type === "nat" || r.type === "endpoint");
  const connectionIds = new Set(connectionItems.map((c) => c.id));
  const routeTables: GraphRouteTable[] = items
    .filter((r) => r.type === "route-table")
    .map((r) => {
      const routes = (r.data.routes as { target: string }[]) ?? [];
      const subnetIds = (r.data.subnetIds as string[]) ?? [];
      return {
        id: r.id,
        label: r.name || r.id,
        main: !!r.data.main,
        subnetIds,
        targetIds: [...new Set(routes.map((x) => x.target).filter((t) => connectionIds.has(t)))],
        details: routeDetails(subnetIds.length, routes.length),
      };
    })
    .sort((a, b) => Number(a.main) - Number(b.main) || a.label.localeCompare(b.label))
    .map((r) => ({ id: r.id, label: r.label, subnetIds: r.subnetIds, targetIds: r.targetIds, details: r.details }));
  const natIds = new Set(connectionItems.filter((c) => c.type === "nat").map((c) => c.id));
  const connections = connectionItems.map((c) => ({
    id: c.id,
    label: c.name || c.id,
    details: connectionDetails(
      c.type === "endpoint" ? "vpce" : (c.type as "igw" | "nat"),
      subnets,
      routeTables,
      c.id,
      natIds,
    ),
  }));
  const secondary = (vpc.data.secondaryCidrs as string[]) ?? [];
  return {
    vpc: {
      id: vpc.id,
      label: vpc.name || vpc.id,
      details: [String(vpc.data.cidr), ...secondary, vpc.data.ipv6Cidr ? String(vpc.data.ipv6Cidr) : "No IPv6"],
    },
    subnets,
    routeTables,
    connections,
  };
}
