import "server-only";
import { db } from "./db";
import { addNotification } from "./console-data";
import { cidrSize, formatCidr, isNetworkAddress, parseCidr } from "./cidr";
import type { Tag } from "./vpc-plan";
import {
  VpcInputError,
  cleanTags,
  getResource,
  insertAll,
  listByVpc,
  newResourceId,
  transaction,
  type VpcResource,
} from "./vpc-store";

export type Route = { destination: string; target: string; state: string };

export type RouteTargetKind = "igw" | "nat" | "endpoint" | "pcx" | "tgw" | "firewall";
export type RouteTarget = { id: string; label: string; kind: RouteTargetKind };

/**
 * Targets a route table in `vpcId` can use, from the Region's resources: its internet gateways,
 * NAT gateways and gateway endpoints, active peering connections it is part of, transit
 * gateways it has an attachment to, and Network Firewall endpoints in the VPC.
 */
export function routeTargetsIn(all: VpcResource[], vpcId: string): RouteTarget[] {
  const label = (id: string, name: string) => (name ? `${id} | ${name}` : id);
  const out: RouteTarget[] = [];
  for (const r of all) {
    const t = r.type as string;
    if ((t === "igw" || t === "nat" || t === "endpoint") && r.vpcId === vpcId) out.push({ id: r.id, label: label(r.id, r.name), kind: t });
    else if (t === "pcx" && r.state === "active" && (r.vpcId === vpcId || r.data.peerVpcId === vpcId)) out.push({ id: r.id, label: label(r.id, r.name), kind: "pcx" });
    else if (t === "tgw" && all.some((a) => (a.type as string) === "tgw-attachment" && a.data.tgwId === r.id && a.vpcId === vpcId)) out.push({ id: r.id, label: label(r.id, r.name), kind: "tgw" });
    else if (t === "firewall" && r.vpcId === vpcId) {
      for (const e of (r.data.endpoints as { endpointId: string; az: string }[]) ?? []) out.push({ id: e.endpointId, label: `${e.endpointId} | ${r.name} (${e.az})`, kind: "firewall" });
    } else if (t === "vpc-endpoint-association" && r.vpcId === vpcId && r.data.endpointId) {
      out.push({ id: String(r.data.endpointId), label: `${String(r.data.endpointId)} | ${r.name || "firewall"} (${String(r.data.az ?? "")})`, kind: "firewall" });
    }
  }
  return out;
}

function regionResources(accountUuid: string, region: string): VpcResource[] {
  return (db.prepare("SELECT * FROM vpc_resources WHERE account_id = ? AND region = ?").all(accountUuid, region) as {
    id: string; region: string; type: string; name: string; vpc_id: string | null; state: string; data: string; created_at: number;
  }[]).map((r) => ({ id: r.id, region: r.region, type: r.type as VpcResource["type"], name: r.name, vpcId: r.vpc_id, state: r.state, data: JSON.parse(r.data), createdAt: r.created_at }));
}

function write(r: VpcResource, data: Record<string, unknown>, name = r.name) {
  db.prepare("UPDATE vpc_resources SET name = ?, data = ? WHERE id = ?").run(name, JSON.stringify(data), r.id);
}

export function isPublicRoutes(routes: Route[] | undefined): boolean {
  return (routes ?? []).some((r) => r.destination === "0.0.0.0/0" && r.target.startsWith("igw-"));
}

/**
 * Recompute every subnet's effective route table (explicit association, otherwise the
 * VPC's main table) and whether it is public. Call after any association/route change.
 */
export function normalizeVpcRouting(accountUuid: string, vpcId: string) {
  const items = listByVpc(accountUuid, vpcId);
  const tables = items.filter((i) => i.type === "route-table");
  const main = tables.find((t) => t.data.main);
  for (const s of items.filter((i) => i.type === "subnet")) {
    const explicit = tables.find((t) => ((t.data.subnetIds as string[]) ?? []).includes(s.id));
    const rt = explicit ?? main;
    const routeTableId = rt?.id ?? null;
    const pub = isPublicRoutes(rt?.data.routes as Route[]);
    if (s.data.routeTableId !== routeTableId || s.data.public !== pub) {
      write(s, { ...s.data, routeTableId, public: pub });
    }
  }
}

/** Point one subnet at a route table (removing any other explicit association). */
export function associateSubnet(accountUuid: string, subnetId: string, routeTableId: string) {
  const subnet = getResource(accountUuid, subnetId);
  if (!subnet || subnet.type !== "subnet") throw new VpcInputError({ subnet: "Subnet not found." });
  const tables = listByVpc(accountUuid, subnet.vpcId!).filter((r) => r.type === "route-table");
  const target = tables.find((t) => t.id === routeTableId);
  if (!target) throw new VpcInputError({ routeTableId: "Choose a route table in this VPC." });
  transaction(() => {
    for (const t of tables) {
      const list = ((t.data.subnetIds as string[]) ?? []).filter((x) => x !== subnetId);
      if (t.id === target.id) list.push(subnetId); // explicit, even for the main table
      write(t, { ...t.data, subnetIds: list });
    }
    normalizeVpcRouting(accountUuid, subnet.vpcId!);
  });
}

export function createRouteTable(account: { id: string; accountId: string }, vpcId: string, tags: Tag[]) {
  const vpc = getResource(account.id, vpcId);
  if (!vpc || vpc.type !== "vpc") throw new VpcInputError({ vpcId: "Select a VPC." });
  const t = cleanTags(tags);
  const id = newResourceId("route-table");
  transaction(() => {
    insertAll(account.id, vpc.region, [{
      id, type: "route-table", name: t.name, vpcId, state: "available",
      data: { main: false, routes: [vpc.data.cidr as string, ...((vpc.data.secondaryCidrs as string[]) ?? [])].map((b) => ({ destination: b, target: "local", state: "active" })), subnetIds: [], tags: t.tags },
    }], Date.now());
    addNotification(account.id, "vpc", `Created route table ${t.name || id} in ${vpc.name || vpcId}.`);
  });
  return id;
}

export function deleteRouteTables(accountUuid: string, ids: string[]) {
  const tables = ids.map((id) => getResource(accountUuid, id));
  for (const t of tables) {
    if (!t || t.type !== "route-table") throw new VpcInputError({ form: "Route table not found." });
    if (t.data.main) throw new VpcInputError({ form: `${t.name || t.id} is the main route table and can't be deleted.` });
    if (((t.data.subnetIds as string[]) ?? []).length) {
      throw new VpcInputError({ form: `${t.name || t.id} has subnet associations. Remove them before deleting it.` });
    }
  }
  transaction(() => {
    for (const t of tables as VpcResource[]) db.prepare("DELETE FROM vpc_resources WHERE account_id = ? AND id = ?").run(accountUuid, t.id);
    addNotification(accountUuid, "vpc", `Deleted ${ids.length} route table${ids.length === 1 ? "" : "s"}.`);
  });
}

export type RouteTableOp =
  | { op: "tags"; tags: Tag[] }
  | { op: "routes"; routes: { destination: string; target: string }[] }
  | { op: "associations"; subnetIds: string[] }
  | { op: "set-main" }
  | { op: "edge"; igwId: string | null };

export function updateRouteTable(accountUuid: string, id: string, change: RouteTableOp) {
  const rt = getResource(accountUuid, id);
  if (!rt || rt.type !== "route-table") throw new VpcInputError({ rt: "Route table not found." });
  const items = listByVpc(accountUuid, rt.vpcId!);
  const vpc = items.find((i) => i.type === "vpc")!;

  switch (change.op) {
    case "tags": {
      const t = cleanTags(change.tags);
      write(rt, { ...rt.data, tags: t.tags }, t.name);
      return;
    }
    case "routes": {
      const blocks = [vpc.data.cidr as string, ...((vpc.data.secondaryCidrs as string[]) ?? [])];
      const options = routeTargetsIn(regionResources(accountUuid, rt.region), rt.vpcId!);
      const targets = new Set(options.map((o) => o.id));
      const gatewayEndpoints = new Set(options.filter((o) => o.kind === "endpoint").map((o) => o.id));
      const errors: Record<string, string> = {};
      const seen = new Set<string>(blocks);
      const old = (rt.data.routes as Route[]) ?? [];
      const routes: Route[] = blocks.map((b) => ({ destination: b, target: "local", state: "active" }));
      (Array.isArray(change.routes) ? change.routes : []).forEach((r, i) => {
        const dest = String(r?.destination ?? "").trim();
        const target = String(r?.target ?? "").trim();
        if (target === "local") return; // local routes are fixed
        if (dest.startsWith("pl-")) {
          if (!old.some((o) => o.destination === dest)) return (errors[`route${i}`] = "Prefix list routes come from gateway endpoints.");
        } else {
          const c = parseCidr(dest);
          if (!c) return (errors[`route${i}`] = "Enter a destination like 0.0.0.0/0.");
          if (!isNetworkAddress(c)) {
            return (errors[`route${i}`] = `Not a network address. Did you mean ${formatCidr({ base: c.base - (c.base % cidrSize(c)), prefix: c.prefix })}?`);
          }
        }
        if (seen.has(dest)) return (errors[`route${i}`] = `Destination ${dest} is already in this route table.`);
        if (!targets.has(target)) return (errors[`route${i}`] = "Choose a target in this VPC.");
        if (dest.startsWith("pl-") !== gatewayEndpoints.has(target)) {
          return (errors[`route${i}`] = "Gateway endpoints only route prefix lists.");
        }
        seen.add(dest);
        routes.push({ destination: dest, target, state: "active" });
      });
      if (Object.keys(errors).length) throw new VpcInputError(errors);
      transaction(() => {
        write(rt, { ...rt.data, routes });
        // Keep each endpoint's route table list in sync
        for (const ep of items.filter((i) => i.type === "endpoint")) {
          const uses = routes.some((r) => r.target === ep.id);
          const list = ((ep.data.routeTableIds as string[]) ?? []).filter((x) => x !== rt.id);
          if (uses) list.push(rt.id);
          write(ep, { ...ep.data, routeTableIds: list });
        }
        normalizeVpcRouting(accountUuid, rt.vpcId!);
      });
      return;
    }
    case "associations": {
      const subnets = items.filter((i) => i.type === "subnet");
      const wanted = (Array.isArray(change.subnetIds) ? change.subnetIds : []).filter((s) => subnets.some((x) => x.id === s));
      transaction(() => {
        for (const t of items.filter((i) => i.type === "route-table")) {
          let list = ((t.data.subnetIds as string[]) ?? []).filter((x) => !wanted.includes(x));
          if (t.id === rt.id) list = wanted;
          write(t, { ...t.data, subnetIds: list });
        }
        normalizeVpcRouting(accountUuid, rt.vpcId!);
      });
      return;
    }
    case "set-main": {
      if (rt.data.main) return;
      transaction(() => {
        for (const t of items.filter((i) => i.type === "route-table")) write(t, { ...t.data, main: t.id === rt.id });
        write(vpc, { ...vpc.data, mainRouteTableId: rt.id });
        normalizeVpcRouting(accountUuid, rt.vpcId!);
      });
      addNotification(accountUuid, "vpc", `${rt.name || rt.id} is now the main route table for ${vpc.name || vpc.id}.`);
      return;
    }
    case "edge": {
      if (change.igwId !== null && !items.some((i) => i.type === "igw" && i.id === change.igwId)) {
        throw new VpcInputError({ igwId: "Choose an internet gateway attached to this VPC." });
      }
      if (change.igwId) {
        const other = items.find((i) => i.type === "route-table" && i.id !== rt.id && i.data.edgeIgwId === change.igwId);
        if (other) throw new VpcInputError({ igwId: `That gateway is already associated with ${other.name || other.id}.` });
      }
      write(rt, { ...rt.data, edgeIgwId: change.igwId });
      return;
    }
    default:
      throw new VpcInputError({ op: "Unknown change." });
  }
}
