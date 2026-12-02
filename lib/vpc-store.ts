import "server-only";
import { randomBytes } from "node:crypto";
import { db } from "./db";
import { settle } from "./ec2-settle";
import { addNotification } from "./console-data";
import { writeFlowLog } from "./s3-flow-logs";
import { cidrSize, contains, overlaps, parseCidr, validateBlock } from "./cidr";
import { hourlyRate } from "./pricing";
import type { VpcType } from "./vpc-catalog";
import { availabilityZones, normalizeVpcInput, planVpc, validateVpcInput, type EncryptionMode, type Tag, type VpcInput } from "./vpc-plan";

export type WorkflowStep = { label: string; resourceId?: string };

export type VpcResource = {
  id: string;
  region: string;
  type: VpcType;
  name: string;
  vpcId: string | null;
  state: string;
  data: Record<string, unknown>;
  createdAt: number;
};

type Row = {
  id: string;
  region: string;
  type: VpcType;
  name: string;
  vpc_id: string | null;
  state: string;
  data: string;
  created_at: number;
};

const PREFIX: Record<string, string> = {
  vpc: "vpc", subnet: "subnet", "route-table": "rtb", igw: "igw", nat: "nat", eip: "eipalloc",
  endpoint: "vpce", nacl: "acl", sg: "sg", "dhcp-options": "dopt", "encryption-control": "vpcec",
};

export function newResourceId(type: string): string {
  return `${PREFIX[type] ?? type}-${randomBytes(9).toString("hex").slice(0, 17)}`;
}

function toResource(r: Row): VpcResource {
  return {
    id: r.id,
    region: r.region,
    type: r.type,
    name: r.name,
    vpcId: r.vpc_id,
    state: r.state,
    data: JSON.parse(r.data),
    createdAt: r.created_at,
  };
}

/** Types whose lists include the default VPC's resources (created on first look, like AWS). */
const DEFAULT_VPC_TYPES = new Set<string>(["vpc", "subnet", "route-table", "igw", "nacl", "sg"]);
/** Unit tests build their own VPCs and call ensureDefaultVpc directly. */
const AUTO_DEFAULT_VPC = !process.env.VITEST;

export function listResources(accountUuid: string, region: string, type: VpcType): VpcResource[] {
  if (AUTO_DEFAULT_VPC && DEFAULT_VPC_TYPES.has(type)) ensureDefaultVpc(accountUuid, region);
  const list = (
    db
      .prepare("SELECT * FROM vpc_resources WHERE account_id = ? AND region = ? AND type = ? ORDER BY created_at DESC")
      .all(accountUuid, region, type) as Row[]
  ).map(toResource);
  // The default VPC comes first, so "Select a VPC" dropdowns start on it, as on AWS.
  return type === "vpc" ? list.sort((a, b) => Number(!!b.data.isDefault) - Number(!!a.data.isDefault)) : list;
}

export function getResource(accountUuid: string, id: string): VpcResource | null {
  const row = db.prepare("SELECT * FROM vpc_resources WHERE account_id = ? AND id = ?").get(accountUuid, id) as
    | Row
    | undefined;
  return row ? toResource(row) : null;
}

/** { type: { region: count } } across every region, for the dashboard cards. */
export function countsByRegion(accountUuid: string): Record<string, Record<string, number>> {
  const rows = db
    .prepare("SELECT type, region, COUNT(*) AS n FROM vpc_resources WHERE account_id = ? GROUP BY type, region")
    .all(accountUuid) as { type: string; region: string; n: number }[];
  const out: Record<string, Record<string, number>> = {};
  for (const r of rows) (out[r.type] ??= {})[r.region] = r.n;
  return out;
}

/** Look up names for a set of IDs (for "VPC: vpc-… | name" style cells). */
export function namesById(accountUuid: string): Map<string, string> {
  const rows = db.prepare("SELECT id, name FROM vpc_resources WHERE account_id = ?").all(accountUuid) as {
    id: string;
    name: string;
  }[];
  return new Map(rows.map((r) => [r.id, r.name]));
}

type Insert = { id: string; type: VpcType; name: string; vpcId: string | null; state: string; data: object };

export function insertAll(accountUuid: string, region: string, items: Insert[], now: number) {
  const stmt = db.prepare(
    "INSERT INTO vpc_resources (id, account_id, region, type, name, vpc_id, state, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const i of items) stmt.run(i.id, accountUuid, region, i.type, i.name, i.vpcId, i.state, JSON.stringify(i.data), now);
}

export function meter(accountUuid: string, id: string, type: string, name: string, region: string, rate: number, now: number) {
  db.prepare(
    `INSERT INTO resources (id, account_id, service, type, name, region, status, hourly_rate, started_at)
     VALUES (?, ?, 'Virtual Private Cloud', ?, ?, ?, 'running', ?, ?)`,
  ).run(id, accountUuid, type, name || id, region, rate, now);
}

export function transaction<T>(fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** The region's default DHCP option set (created on first use, like a fresh account). */
function ensureDefaultDhcp(accountUuid: string, region: string, now: number): string {
  const existing = db
    .prepare("SELECT id FROM vpc_resources WHERE account_id = ? AND region = ? AND type = 'dhcp-options' LIMIT 1")
    .get(accountUuid, region) as { id: string } | undefined;
  if (existing) return existing.id;
  const id = newResourceId("dhcp-options");
  insertAll(accountUuid, region, [{
    id, type: "dhcp-options", name: "", vpcId: null, state: "available",
    data: { domainName: `${region}.compute.internal`, domainNameServers: "RivanProvidedDNS", default: true },
  }], now);
  return id;
}

db.exec(`CREATE TABLE IF NOT EXISTS vpc_defaults (
  account_id TEXT NOT NULL,
  region     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, region)
)`);
const defaultsDone = new Set<string>();

/**
 * The region's default VPC, as every AWS account has: 172.31.0.0/16 with a public /20 subnet
 * per Availability Zone (public IPs on by default), an attached internet gateway, a main route
 * table with 0.0.0.0/0 to it, and the default network ACL and security group. Created once per
 * account and Region; deleting it later doesn't bring it back.
 */
export function ensureDefaultVpc(accountUuid: string, region: string) {
  const key = `${accountUuid}|${region}`;
  if (defaultsDone.has(key)) return;
  const azs = availabilityZones(region);
  if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(region) || !azs.length) return;
  const done = db.prepare("SELECT 1 FROM vpc_defaults WHERE account_id = ? AND region = ?").get(accountUuid, region);
  if (done) {
    defaultsDone.add(key);
    return;
  }
  const owner = db.prepare("SELECT account_id FROM accounts WHERE id = ?").get(accountUuid) as { account_id: string } | undefined;
  if (!owner) return;
  const own = !db.isTransaction;
  if (own) db.exec("BEGIN IMMEDIATE");
  try {
    // Another worker may have won the race.
    if (!db.prepare("SELECT 1 FROM vpc_defaults WHERE account_id = ? AND region = ?").get(accountUuid, region)) {
      const now = Date.now();
      const dhcpId = ensureDefaultDhcp(accountUuid, region, now);
      const vpcId = newResourceId("vpc");
      const rtbId = newResourceId("route-table");
      const naclId = newResourceId("nacl");
      const sgId = newResourceId("sg");
      const igwId = newResourceId("igw");
      const cidr = "172.31.0.0/16";
      const items: Insert[] = [
        {
          id: vpcId, type: "vpc", name: "", vpcId, state: "available",
          data: {
            cidr, ipv6Cidr: null, tenancy: "default", encryption: "none", dnsHostnames: true, dnsResolution: true,
            dhcpOptionsId: dhcpId, mainRouteTableId: rtbId, mainNetworkAclId: naclId, defaultSecurityGroupId: sgId,
            blockPublicAccess: "Off", isDefault: true, ownerId: owner.account_id, tags: [],
          },
        },
        {
          id: naclId, type: "nacl", name: "", vpcId, state: "available",
          data: {
            default: true,
            inbound: [{ rule: 100, protocol: "All", port: "All", source: "0.0.0.0/0", action: "Allow" }, { rule: "*", protocol: "All", port: "All", source: "0.0.0.0/0", action: "Deny" }],
            outbound: [{ rule: 100, protocol: "All", port: "All", source: "0.0.0.0/0", action: "Allow" }, { rule: "*", protocol: "All", port: "All", source: "0.0.0.0/0", action: "Deny" }],
          },
        },
        {
          id: sgId, type: "sg", name: "", vpcId, state: "available",
          data: {
            groupName: "default", description: "default VPC security group",
            inbound: [{ protocol: "All", port: "All", source: sgId }],
            outbound: [{ protocol: "All", port: "All", destination: "0.0.0.0/0" }],
          },
        },
        { id: igwId, type: "igw", name: "", vpcId, state: "attached", data: { tags: [] } },
        {
          id: rtbId, type: "route-table", name: "", vpcId, state: "available",
          data: {
            main: true, subnetIds: [], tags: [],
            routes: [{ destination: cidr, target: "local", state: "active" }, { destination: "0.0.0.0/0", target: igwId, state: "active" }],
          },
        },
        ...azs.map((az, i) => ({
          id: newResourceId("subnet"), type: "subnet" as VpcType, name: "", vpcId, state: "available",
          data: {
            cidr: `172.31.${i * 16}.0/20`, az: az.name, azId: az.id, public: true, availableIps: 4091,
            mapPublicIp: true, defaultForAz: true, routeTableId: rtbId, networkAclId: naclId, tags: [],
          },
        })),
      ];
      insertAll(accountUuid, region, items, now);
      db.prepare("INSERT INTO vpc_defaults (account_id, region, created_at) VALUES (?, ?, ?)").run(accountUuid, region, now);
    }
    if (own) db.exec("COMMIT");
  } catch (err) {
    if (own) db.exec("ROLLBACK");
    throw err;
  }
  defaultsDone.add(key);
}

export class VpcInputError extends Error {
  constructor(public errors: Record<string, string>) {
    super("Invalid VPC settings");
  }
}

export function createVpc(account: { id: string; accountId: string }, region: string, raw: VpcInput) {
  const normalized = normalizeVpcInput(raw, region);
  if (Object.keys(normalized.errors).length) throw new VpcInputError(normalized.errors);
  const input = normalized.input;
  const errors = validateVpcInput(input);
  const validAzs = availabilityZones(region).map((a) => a.name);
  if (input.mode === "vpc-and-more" && input.azs.slice(0, input.azCount).some((a) => !validAzs.includes(a))) {
    errors.azs = "Choose availability zones in this region.";
  }
  if (Object.keys(errors).length) throw new VpcInputError(errors);

  const plan = planVpc(input);
  const now = Date.now();
  const tags: Tag[] = input.tags.map((t) => ({ key: t.key.trim(), value: t.value.trim() }));
  const idOf = new Map<string, string>(); // plan key -> real id

  return transaction(() => {
    const dhcpId = ensureDefaultDhcp(account.id, region, now);
    const vpcId = newResourceId("vpc");
    const mainRtbId = newResourceId("route-table");
    const naclId = newResourceId("nacl");
    const sgId = newResourceId("sg");
    idOf.set("rtb-main", mainRtbId);
    const items: Insert[] = [];

    items.push({
      id: vpcId, type: "vpc", name: plan.vpcName, vpcId, state: "available",
      data: {
        cidr: plan.cidr,
        ipv6Cidr: input.ipv6 === "rivan" ? `2406:da18:${randomBytes(2).toString("hex")}::/56` : null,
        tenancy: input.tenancy,
        encryption: input.encryption,
        dnsHostnames: input.mode === "vpc-and-more" ? input.dnsHostnames : false,
        dnsResolution: input.mode === "vpc-and-more" ? input.dnsResolution : true,
        dhcpOptionsId: dhcpId,
        mainRouteTableId: mainRtbId,
        mainNetworkAclId: naclId,
        defaultSecurityGroupId: sgId,
        blockPublicAccess: "Off",
        isDefault: false,
        ownerId: account.accountId,
        tags,
      },
    });
    items.push({
      id: naclId, type: "nacl", name: "", vpcId, state: "available",
      data: {
        default: true,
        inbound: [{ rule: 100, protocol: "All", port: "All", source: "0.0.0.0/0", action: "Allow" }, { rule: "*", protocol: "All", port: "All", source: "0.0.0.0/0", action: "Deny" }],
        outbound: [{ rule: 100, protocol: "All", port: "All", source: "0.0.0.0/0", action: "Allow" }, { rule: "*", protocol: "All", port: "All", source: "0.0.0.0/0", action: "Deny" }],
      },
    });
    items.push({
      id: sgId, type: "sg", name: "", vpcId, state: "available",
      data: {
        groupName: "default",
        description: "default VPC security group",
        inbound: [{ protocol: "All", port: "All", source: sgId }],
        outbound: [{ protocol: "All", port: "All", destination: "0.0.0.0/0" }],
      },
    });

    for (const s of plan.subnets) {
      const id = newResourceId("subnet");
      idOf.set(s.key, id);
      const az = availabilityZones(region).find((a) => a.name === s.az)!;
      items.push({
        id, type: "subnet", name: s.name, vpcId, state: "available",
        data: { cidr: s.cidr, az: az.name, azId: az.id, public: s.public, availableIps: cidrSize(parseCidr(s.cidr)!) - 5, mapPublicIp: false, tags },
      });
    }

    for (const c of plan.connections) {
      const type = c.kind === "vpce" ? "endpoint" : c.kind;
      const id = newResourceId(type);
      idOf.set(c.key, id);
      if (c.kind === "igw") {
        items.push({ id, type: "igw", name: c.name, vpcId, state: "attached", data: { tags } });
      } else if (c.kind === "nat") {
        const eipId = newResourceId("eip");
        const publicIp = `13.${200 + Math.floor(Math.random() * 50)}.${Math.floor(Math.random() * 255)}.${1 + Math.floor(Math.random() * 254)}`;
        items.push({
          id: eipId, type: "eip", name: c.name ? `${c.name}-eip` : "", vpcId, state: "associated",
          data: { publicIp, associatedWith: id, tags },
        });
        items.push({
          id, type: "nat", name: c.name, vpcId, state: "available",
          data: {
            availabilityMode: c.subnetKey ? "zonal" : "regional",
            connectivity: "public",
            subnetId: c.subnetKey ? idOf.get(c.subnetKey) : null,
            az: c.az ?? null,
            eipId,
            publicIp,
            tags,
          },
        });
        meter(account.id, id, "NAT gateway", c.name, region, hourlyRate("vpc:nat-gateway", region), now);
        meter(account.id, eipId, "Public IPv4 address", `${c.name || id} EIP`, region, hourlyRate("vpc:public-ipv4", region), now);
      } else {
        items.push({
          id, type: "endpoint", name: c.name, vpcId, state: "available",
          data: { serviceName: `com.rivan.${region}.s3`, endpointType: "Gateway", routeTableIds: [] as string[], tags },
        });
      }
    }

    for (const rt of plan.routeTables) {
      const id = rt.main ? mainRtbId : newResourceId("route-table");
      idOf.set(rt.key, id);
    }
    for (const rt of plan.routeTables) {
      const id = idOf.get(rt.key)!;
      const routes = [
        { destination: plan.cidr, target: "local", state: "active" },
        ...rt.routes.map((r) => ({
          destination: r.destination === "pl-s3" ? `pl-s3 (com.rivan.${region}.s3)` : r.destination,
          target: idOf.get(r.targetKey)!,
          state: "active",
        })),
      ];
      items.push({
        id, type: "route-table", name: rt.name, vpcId, state: "available",
        data: { main: rt.main, routes, subnetIds: rt.subnetKeys.map((k) => idOf.get(k)!), tags: rt.main ? [] : tags },
      });
      for (const r of rt.routes) {
        const ep = items.find((i) => i.id === idOf.get(r.targetKey) && i.type === "endpoint");
        if (ep) (ep.data as { routeTableIds: string[] }).routeTableIds.push(id);
      }
    }
    // Subnets know their route table
    for (const item of items.filter((i) => i.type === "subnet")) {
      const rt = items.find((i) => i.type === "route-table" && (i.data as { subnetIds: string[] }).subnetIds.includes(item.id));
      (item.data as Record<string, unknown>).routeTableId = rt?.id ?? mainRtbId;
      (item.data as Record<string, unknown>).networkAclId = naclId;
    }

    if (input.encryption !== "none") {
      const ecId = newResourceId("encryption-control");
      (items[0].data as Record<string, unknown>).encryptionControlId = ecId;
      items.push({
        id: ecId, type: "encryption-control", name: plan.vpcName ? `${plan.vpcName}-encryption` : "",
        vpcId, state: "available", data: { mode: input.encryption, exclusions: "None" },
      });
    }

    // Step-by-step log for the "Create VPC workflow" results page
    const steps: WorkflowStep[] = [];
    const step = (label: string, resourceId?: string) => steps.push(resourceId ? { label, resourceId } : { label });
    step("Create VPC", vpcId);
    if (input.mode === "vpc-and-more") {
      if (input.dnsHostnames) step("Enable DNS hostnames");
      if (input.dnsResolution) step("Enable DNS resolution");
    }
    step("Verifying VPC creation", vpcId);
    if (idOf.has("vpce-s3")) step("Create S3 endpoint", idOf.get("vpce-s3"));
    for (const s of plan.subnets) step("Create subnet", idOf.get(s.key));
    if (idOf.has("igw")) {
      step("Create internet gateway", idOf.get("igw"));
      step("Attach internet gateway to the VPC");
    }
    const nats = plan.connections.filter((c) => c.kind === "nat");
    for (const c of nats) {
      const nat = items.find((i) => i.id === idOf.get(c.key))!;
      step("Allocate elastic IP", (nat.data as { eipId: string }).eipId);
      step("Create NAT gateway", nat.id);
    }
    if (nats.length) step("Wait for NAT gateways to activate");
    const customTables = plan.routeTables.filter((r) => !r.main);
    for (const rt of customTables) {
      step(rt.key === "rtb-public" ? "Create public route table" : "Create private route table", idOf.get(rt.key));
      for (const r of rt.routes) if (r.targetKey !== "vpce-s3") step("Create route");
      for (let i = 0; i < rt.subnetKeys.length; i++) step("Associate route table");
    }
    if (customTables.length) step("Verifying route table creation");
    if (idOf.has("vpce-s3")) step("Associate S3 endpoint with private subnet route tables", idOf.get("vpce-s3"));
    const ec = items.find((i) => i.type === "encryption-control");
    if (ec) step("Create VPC encryption control", ec.id);
    (items[0].data as Record<string, unknown>).workflow = steps;

    insertAll(account.id, region, items, now);
    const summary = [
      `${plan.subnets.length} subnet${plan.subnets.length === 1 ? "" : "s"}`,
      `${plan.routeTables.length} route table${plan.routeTables.length === 1 ? "" : "s"}`,
      ...plan.connections.map((c) => (c.kind === "igw" ? "internet gateway" : c.kind === "nat" ? "NAT gateway" : "S3 endpoint")),
    ].join(", ");
    addNotification(account.id, "vpc", `Created VPC ${plan.vpcName || vpcId} (${plan.cidr}) in ${region} with ${summary}.`);
    return { vpcId, created: items.length };
  });
}

export function deleteVpc(accountUuid: string, vpcId: string) {
  settle(accountUuid);
  const vpc = getResource(accountUuid, vpcId);
  if (!vpc || vpc.type !== "vpc") return false;
  transaction(() => {
    const instance = db.prepare("SELECT id FROM ec2_resources WHERE account_id = ? AND vpc_id = ? AND type = 'instance' AND state != 'terminated' LIMIT 1")
      .get(accountUuid, vpcId) as { id: string } | undefined;
    if (instance) throw new VpcInputError({ op: `Instance ${instance.id} still uses this VPC. Terminate its instances before deleting the VPC.` });
    const database = db.prepare("SELECT type, name FROM vpc_resources WHERE account_id = ? AND vpc_id = ? AND type IN ('rds-instance', 'rds-proxy') LIMIT 1")
      .get(accountUuid, vpcId) as { type: string; name: string } | undefined;
    if (database) {
      const what = database.type === "rds-proxy" ? "RDS proxy" : "DB instance";
      throw new VpcInputError({ op: `${what} ${database.name} still uses this VPC. Delete it in RDS before deleting the VPC.` });
    }
    const cluster = db.prepare("SELECT name FROM vpc_resources WHERE account_id = ? AND vpc_id = ? AND type = 'eks-cluster' LIMIT 1")
      .get(accountUuid, vpcId) as { name: string } | undefined;
    if (cluster) throw new VpcInputError({ op: `EKS cluster ${cluster.name} still uses this VPC. Delete it in EKS before deleting the VPC.` });
    // DB snapshots outlive the VPC, like RDS: keep them, no longer tied to it.
    db.prepare("UPDATE vpc_resources SET vpc_id = NULL WHERE account_id = ? AND vpc_id = ? AND type = 'rds-snapshot'").run(accountUuid, vpcId);
    const ids = (
      db.prepare("SELECT id FROM vpc_resources WHERE account_id = ? AND vpc_id = ?").all(accountUuid, vpcId) as { id: string }[]
    ).map((r) => r.id);
    const stop = db.prepare("UPDATE resources SET stopped_at = ?, status = 'deleted' WHERE account_id = ? AND id = ? AND stopped_at IS NULL");
    for (const id of ids) stop.run(Date.now(), accountUuid, id);
    db.prepare("DELETE FROM vpc_resources WHERE account_id = ? AND vpc_id = ?").run(accountUuid, vpcId);
    addNotification(accountUuid, "vpc", `Deleted VPC ${vpc.name || vpcId} and its ${ids.length - 1} related resources.`);
  });
  return true;
}

export function createEncryptionControl(accountUuid: string, vpcId: string, mode: EncryptionMode, name: string) {
  const vpc = getResource(accountUuid, vpcId);
  if (!vpc || vpc.type !== "vpc") throw new VpcInputError({ vpcId: "Choose a VPC." });
  if (mode === "none") throw new VpcInputError({ mode: "Choose Monitor or Enforce mode." });
  const existing = db
    .prepare("SELECT 1 FROM vpc_resources WHERE account_id = ? AND vpc_id = ? AND type = 'encryption-control'")
    .get(accountUuid, vpcId);
  if (existing) throw new VpcInputError({ vpcId: "This VPC already has an encryption control." });
  const ecId = newResourceId("encryption-control");
  transaction(() => {
    insertAll(accountUuid, vpc.region, [{
      id: ecId, type: "encryption-control", name: name.trim(), vpcId,
      state: "available", data: { mode, exclusions: "None" },
    }], Date.now());
    db.prepare("UPDATE vpc_resources SET data = json_set(data, '$.encryption', ?, '$.encryptionControlId', ?) WHERE id = ?").run(mode, ecId, vpcId);
  });
}

/** Every resource inside one VPC (subnets, route tables, gateways…), VPC row included. */
export function listByVpc(accountUuid: string, vpcId: string): VpcResource[] {
  return (
    db
      .prepare("SELECT * FROM vpc_resources WHERE account_id = ? AND vpc_id = ? ORDER BY created_at, name")
      .all(accountUuid, vpcId) as Row[]
  ).map(toResource);
}

// ---------- Edits from the VPC details tabs ----------

export type FlowLog = {
  id: string;
  name: string;
  trafficType: "ACCEPT" | "REJECT" | "ALL";
  destinationType: "rivan-logs" | "s3";
  destinationName: string;
  interval: 60 | 600;
  createdAt: number;
};

export type VpcOp =
  | { op: "tags"; tags: Tag[] }
  | { op: "settings"; dnsHostnames: boolean; dnsResolution: boolean }
  | { op: "add-cidr"; cidr: string }
  | { op: "remove-cidr"; cidr: string }
  | { op: "create-flow-log"; flowLog: Omit<FlowLog, "id" | "createdAt"> }
  | { op: "delete-flow-logs"; ids: string[] }
  | { op: "monitor"; monitor: string | null };

export function updateVpc(accountUuid: string, vpcId: string, change: VpcOp) {
  const vpc = getResource(accountUuid, vpcId);
  if (!vpc || vpc.type !== "vpc") throw new VpcInputError({ vpc: "VPC not found." });
  const data = { ...vpc.data };
  let name = vpc.name;

  switch (change.op) {
    case "tags": {
      const tags = (Array.isArray(change.tags) ? change.tags : []).map((t) => ({
        key: String(t?.key ?? "").trim(),
        value: String(t?.value ?? "").trim(),
      }));
      const errors: Record<string, string> = {};
      const seen = new Set<string>();
      tags.forEach((t, i) => {
        if (!t.key) errors[`tag${i}`] = "Tag key is required.";
        else if (t.key.length > 128) errors[`tag${i}`] = "Keys can be up to 128 characters.";
        else if (seen.has(t.key)) errors[`tag${i}`] = "Keys must be unique.";
        else if (t.value.length > 256) errors[`tag${i}`] = "Values can be up to 256 characters.";
        seen.add(t.key);
      });
      if (tags.length > 50) errors.tags = "You can add up to 50 tags.";
      if (Object.keys(errors).length) throw new VpcInputError(errors);
      name = tags.find((t) => t.key === "Name")?.value ?? "";
      data.tags = tags.filter((t) => t.key !== "Name");
      break;
    }
    case "settings": {
      if (change.dnsHostnames && !change.dnsResolution) {
        throw new VpcInputError({ dnsHostnames: "DNS hostnames need DNS resolution turned on." });
      }
      data.dnsHostnames = !!change.dnsHostnames;
      data.dnsResolution = !!change.dnsResolution;
      break;
    }
    case "add-cidr": {
      const text = String(change.cidr ?? "").trim();
      const err = validateBlock(text);
      if (err) throw new VpcInputError({ cidr: err });
      const all = [data.cidr as string, ...((data.secondaryCidrs as string[]) ?? [])];
      if (all.length >= 5) throw new VpcInputError({ cidr: "A VPC can have up to 5 IPv4 CIDR blocks." });
      const c = parseCidr(text)!;
      const clash = all.find((o) => overlaps(parseCidr(o)!, c));
      if (clash) throw new VpcInputError({ cidr: `Overlaps ${clash}, which is already on this VPC.` });
      data.secondaryCidrs = [...((data.secondaryCidrs as string[]) ?? []), text];
      break;
    }
    case "remove-cidr": {
      const list = (data.secondaryCidrs as string[]) ?? [];
      if (!list.includes(change.cidr)) throw new VpcInputError({ cidr: "Only secondary CIDR blocks can be removed." });
      const block = parseCidr(change.cidr)!;
      const used = listByVpc(accountUuid, vpcId).find(
        (r) => r.type === "subnet" && contains(block, parseCidr(r.data.cidr as string)!),
      );
      if (used) throw new VpcInputError({ cidr: `Subnet ${used.name || used.id} still uses this block.` });
      data.secondaryCidrs = list.filter((c) => c !== change.cidr);
      break;
    }
    case "create-flow-log": {
      data.flowLogs = [...((data.flowLogs as FlowLog[]) ?? []), createFlowLog(accountUuid, vpc, change.flowLog)];
      break;
    }
    case "delete-flow-logs": {
      const ids = Array.isArray(change.ids) ? change.ids : [];
      data.flowLogs = ((data.flowLogs as FlowLog[]) ?? []).filter((f) => !ids.includes(f.id));
      break;
    }
    case "monitor": {
      const m = change.monitor === null ? null : String(change.monitor ?? "").trim();
      if (m !== null && !/^[A-Za-z0-9_.-]{1,255}$/.test(m)) {
        throw new VpcInputError({ monitor: "Monitor names use letters, numbers, periods, hyphens and underscores." });
      }
      data.internetMonitor = m;
      break;
    }
    default:
      throw new VpcInputError({ op: "Unknown change." });
  }
  db.prepare("UPDATE vpc_resources SET name = ?, data = ? WHERE id = ? AND account_id = ?").run(
    name,
    JSON.stringify(data),
    vpcId,
    accountUuid,
  );
}

/** Running EC2 instances per region (for the dashboard "Running Instances" card). */
export function runningInstancesByRegion(accountUuid: string): Record<string, number> {
  settle(accountUuid);
  const rows = db
    .prepare(
      "SELECT region, COUNT(*) AS n FROM ec2_resources WHERE account_id = ? AND type = 'instance' AND state IN ('pending', 'running') GROUP BY region",
    )
    .all(accountUuid) as { region: string; n: number }[];
  return Object.fromEntries(rows.map((r) => [r.region, r.n]));
}

/** Validate a "Create flow log" form; throws VpcInputError with field errors. */
/** Validate a new flow log and, for S3 destinations, write a sample log object into the bucket. */
export function createFlowLog(accountUuid: string, vpc: { id: string; region: string }, input: Partial<FlowLog> | undefined): FlowLog {
  const log = makeFlowLog(input);
  if (log.destinationType === "s3") {
    const owner = db.prepare("SELECT account_id FROM accounts WHERE id = ?").get(accountUuid) as { account_id: string } | undefined;
    if (!owner) throw new VpcInputError({ destinationName: "Account not found." });
    try {
      writeFlowLog({ id: accountUuid, accountId: owner.account_id }, vpc, log);
    } catch (e) {
      throw new VpcInputError({ destinationName: e instanceof Error ? e.message : "Could not write flow log to S3." });
    }
  }
  return log;
}

export function makeFlowLog(input: Partial<FlowLog> | undefined): FlowLog {
  const f = input ?? {};
  const errors: Record<string, string> = {};
  if (!["ACCEPT", "REJECT", "ALL"].includes(String(f.trafficType))) errors.trafficType = "Choose a traffic type.";
  if (!["rivan-logs", "s3"].includes(String(f.destinationType))) errors.destinationType = "Choose a destination.";
  const dest = String(f.destinationName ?? "").trim();
  if (!dest) errors.destinationName = f.destinationType === "s3" ? "Enter an S3 bucket name." : "Enter a log group name.";
  else if (f.destinationType === "s3" && !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(dest)) {
    errors.destinationName = "Bucket names use 3-63 lowercase letters, numbers, dots and hyphens.";
  }
  if (![60, 600].includes(Number(f.interval))) errors.interval = "Choose 1 minute or 10 minutes.";
  if (Object.keys(errors).length) throw new VpcInputError(errors);
  return {
    id: `fl-${randomBytes(9).toString("hex").slice(0, 17)}`,
    name: String(f.name ?? "").trim(),
    trafficType: f.trafficType as FlowLog["trafficType"],
    destinationType: f.destinationType as FlowLog["destinationType"],
    destinationName: dest,
    interval: Number(f.interval) as 60 | 600,
    createdAt: Date.now(),
  };
}

/** Validate a tag list where "Name" is allowed (it sets the resource name). */
export function cleanTags(input: unknown): { name: string; tags: Tag[] } {
  const tags = (Array.isArray(input) ? input : []).map((t: Partial<Tag>) => ({
    key: String(t?.key ?? "").trim(),
    value: String(t?.value ?? "").trim(),
  }));
  const errors: Record<string, string> = {};
  const seen = new Set<string>();
  tags.forEach((t, i) => {
    if (!t.key) errors[`tag${i}`] = "Tag key is required.";
    else if (t.key.length > 128) errors[`tag${i}`] = "Keys can be up to 128 characters.";
    else if (seen.has(t.key)) errors[`tag${i}`] = "Keys must be unique.";
    else if (t.value.length > 256) errors[`tag${i}`] = "Values can be up to 256 characters.";
    seen.add(t.key);
  });
  if (tags.length > 50) errors.tags = "You can add up to 50 tags.";
  if (Object.keys(errors).length) throw new VpcInputError(errors);
  return { name: tags.find((t) => t.key === "Name")?.value ?? "", tags: tags.filter((t) => t.key !== "Name") };
}
