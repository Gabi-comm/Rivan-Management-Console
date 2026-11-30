import "server-only";
import { randomBytes } from "node:crypto";
import { db } from "./db";
import { associateSubnet } from "./route-table-store";
import { addNotification } from "./console-data";
import { cidrSize, contains, formatCidr, isNetworkAddress, overlaps, parseCidr, validateBlock } from "./cidr";
import { availabilityZones, type Tag } from "./vpc-plan";
import {
  VpcInputError,
  cleanTags,
  getResource,
  insertAll,
  listByVpc,
  createFlowLog,
  newResourceId,
  transaction,
  type FlowLog,
  type VpcResource,
} from "./vpc-store";

export type CidrReservation = { id: string; family: "ipv4"; cidr: string; type: "prefix" | "explicit"; description: string };
export type SubnetShare = { id: string; name: string; principal: string; createdAt: number; updatedAt: number };

export type NewSubnet = { name: string; az: string; cidr: string; tags: Tag[] };

/** Which IPv4 blocks a VPC owns (primary + secondary). */
function vpcBlocks(vpc: VpcResource): string[] {
  return [vpc.data.cidr as string, ...((vpc.data.secondaryCidrs as string[]) ?? [])];
}


export function createSubnets(account: { id: string; accountId: string }, vpcId: string, specs: NewSubnet[]) {
  const vpc = getResource(account.id, vpcId);
  if (!vpc || vpc.type !== "vpc") throw new VpcInputError({ vpcId: "Select a VPC." });
  if (!Array.isArray(specs) || specs.length === 0) throw new VpcInputError({ form: "Add at least one subnet." });
  if (specs.length > 20) throw new VpcInputError({ form: "You can create up to 20 subnets at once." });

  const items = listByVpc(account.id, vpcId);
  const existing = items.filter((i) => i.type === "subnet");
  const blocks = vpcBlocks(vpc).map((b) => parseCidr(b)!);
  const azs = availabilityZones(vpc.region);
  const errors: Record<string, string> = {};
  const taken: { cidr: string; label: string }[] = existing.map((s) => ({
    cidr: s.data.cidr as string,
    label: `${s.name || s.id} (${s.data.cidr})`,
  }));

  specs.forEach((spec, i) => {
    const cidr = String(spec?.cidr ?? "").trim();
    const err = validateBlock(cidr);
    if (err) return (errors[`subnet${i}.cidr`] = err);
    const c = parseCidr(cidr)!;
    if (!blocks.some((b) => contains(b, c))) {
      return (errors[`subnet${i}.cidr`] = `Must be inside the VPC CIDR ${vpcBlocks(vpc).join(" or ")}.`);
    }
    const clash = taken.find((t) => overlaps(parseCidr(t.cidr)!, c));
    if (clash) return (errors[`subnet${i}.cidr`] = `Overlaps ${clash.label}.`);
    taken.push({ cidr, label: `subnet ${i + 1} (${cidr})` });
    if (spec.az && !azs.some((a) => a.name === spec.az)) errors[`subnet${i}.az`] = "Choose an Availability Zone in this Region.";
    if (String(spec.name ?? "").length > 256) errors[`subnet${i}.name`] = "Name can be up to 256 characters.";
    try {
      cleanTags(spec.tags ?? []);
    } catch (e) {
      if (e instanceof VpcInputError) errors[`subnet${i}.tags`] = Object.values(e.errors)[0];
    }
  });
  if (Object.keys(errors).length) throw new VpcInputError(errors);

  const mainRtb = vpc.data.mainRouteTableId as string;
  const nacl = vpc.data.mainNetworkAclId as string;
  const now = Date.now();
  const created: string[] = [];
  transaction(() => {
    insertAll(
      account.id,
      vpc.region,
      specs.map((spec, i) => {
        const az = azs.find((a) => a.name === spec.az) ?? azs[i % azs.length];
        const id = newResourceId("subnet");
        created.push(id);
        const cidr = String(spec.cidr).trim();
        return {
          id,
          type: "subnet" as const,
          name: String(spec.name ?? "").trim(),
          vpcId,
          state: "available",
          data: {
            cidr,
            az: az.name,
            azId: az.id,
            public: false,
            availableIps: cidrSize(parseCidr(cidr)!) - 5,
            mapPublicIp: false,
            routeTableId: mainRtb,
            networkAclId: nacl,
            tags: cleanTags(spec.tags ?? []).tags,
          },
        };
      }),
      now,
    );
    addNotification(account.id, "vpc", `Created ${created.length} subnet${created.length === 1 ? "" : "s"} in ${vpc.name || vpcId}.`);
  });
  return created;
}

export function deleteSubnets(accountUuid: string, ids: string[]) {
  const subnets = ids.map((id) => getResource(accountUuid, id));
  if (subnets.some((s) => !s || s.type !== "subnet")) throw new VpcInputError({ form: "Subnet not found." });
  for (const s of subnets as VpcResource[]) {
    const nat = listByVpc(accountUuid, s.vpcId!).find((r) => r.type === "nat" && r.data.subnetId === s.id);
    if (nat) {
      throw new VpcInputError({
        form: `${s.name || s.id} has dependencies and can't be deleted: NAT gateway ${nat.name || nat.id} lives in it.`,
      });
    }
  }
  transaction(() => {
    for (const s of subnets as VpcResource[]) {
      for (const rt of listByVpc(accountUuid, s.vpcId!).filter((r) => r.type === "route-table")) {
        const list = (rt.data.subnetIds as string[]) ?? [];
        if (list.includes(s.id)) {
          db.prepare("UPDATE vpc_resources SET data = ? WHERE id = ?").run(
            JSON.stringify({ ...rt.data, subnetIds: list.filter((x) => x !== s.id) }),
            rt.id,
          );
        }
      }
      db.prepare("DELETE FROM vpc_resources WHERE account_id = ? AND id = ?").run(accountUuid, s.id);
    }
    addNotification(accountUuid, "vpc", `Deleted ${ids.length} subnet${ids.length === 1 ? "" : "s"}.`);
  });
}

export type SubnetOp =
  | { op: "tags"; tags: Tag[] }
  | {
      op: "settings";
      mapPublicIp: boolean;
      hostnameType: "ip-name" | "resource-name";
      dnsA: boolean;
      dnsAAAA: boolean;
    }
  | { op: "replace-route-table"; routeTableId: string }
  | { op: "replace-nacl"; networkAclId: string }
  | { op: "create-flow-log"; flowLog: Partial<FlowLog> }
  | { op: "delete-flow-logs"; ids: string[] }
  | { op: "add-reservation"; cidr: string; type: "prefix" | "explicit"; description: string }
  | { op: "remove-reservation"; id: string }
  | { op: "share"; name: string; principal: string }
  | { op: "unshare"; ids: string[] };

const short = () => randomBytes(9).toString("hex").slice(0, 17);

export function updateSubnet(accountUuid: string, id: string, change: SubnetOp) {
  const subnet = getResource(accountUuid, id);
  if (!subnet || subnet.type !== "subnet") throw new VpcInputError({ subnet: "Subnet not found." });
  const data = { ...subnet.data };
  let name = subnet.name;
  const siblings = () => listByVpc(accountUuid, subnet.vpcId!);

  switch (change.op) {
    case "tags": {
      const t = cleanTags(change.tags);
      name = t.name;
      data.tags = t.tags;
      break;
    }
    case "settings": {
      if (!["ip-name", "resource-name"].includes(change.hostnameType)) {
        throw new VpcInputError({ hostnameType: "Choose a hostname type." });
      }
      data.mapPublicIp = !!change.mapPublicIp;
      data.hostnameType = change.hostnameType;
      data.dnsA = !!change.dnsA;
      data.dnsAAAA = false; // no IPv6 on Rivan subnets yet
      break;
    }
    case "replace-route-table": {
      associateSubnet(accountUuid, id, String(change.routeTableId ?? ""));
      return;
    }
    case "replace-nacl": {
      const acl = siblings().find((r) => r.id === change.networkAclId && r.type === "nacl");
      if (!acl) throw new VpcInputError({ networkAclId: "Choose a network ACL in this VPC." });
      data.networkAclId = acl.id;
      break;
    }
    case "create-flow-log": {
      data.flowLogs = [...((data.flowLogs as FlowLog[]) ?? []), createFlowLog(accountUuid, { id: subnet.vpcId!, region: subnet.region }, change.flowLog)];
      break;
    }
    case "delete-flow-logs": {
      const ids = Array.isArray(change.ids) ? change.ids : [];
      data.flowLogs = ((data.flowLogs as FlowLog[]) ?? []).filter((f) => !ids.includes(f.id));
      break;
    }
    case "add-reservation": {
      const c = parseCidr(String(change.cidr ?? ""));
      const block = parseCidr(data.cidr as string)!;
      if (!c) throw new VpcInputError({ cidr: "Enter a CIDR like 10.0.16.0/28." });
      if (!isNetworkAddress(c)) {
        throw new VpcInputError({ cidr: `Not a network address. Did you mean ${formatCidr({ base: c.base - (c.base % cidrSize(c)), prefix: c.prefix })}?` });
      }
      if (!contains(block, c)) throw new VpcInputError({ cidr: `Must be inside the subnet CIDR ${data.cidr}.` });
      const list = (data.cidrReservations as CidrReservation[]) ?? [];
      const clash = list.find((r) => overlaps(parseCidr(r.cidr)!, c));
      if (clash) throw new VpcInputError({ cidr: `Overlaps reservation ${clash.cidr}.` });
      if (!["prefix", "explicit"].includes(change.type)) throw new VpcInputError({ type: "Choose a reservation type." });
      data.cidrReservations = [
        ...list,
        { id: `scr-${short()}`, family: "ipv4", cidr: formatCidr(c), type: change.type, description: String(change.description ?? "").trim().slice(0, 255) },
      ];
      break;
    }
    case "remove-reservation": {
      data.cidrReservations = ((data.cidrReservations as CidrReservation[]) ?? []).filter((r) => r.id !== change.id);
      break;
    }
    case "share": {
      const shareName = String(change.name ?? "").trim();
      const principal = String(change.principal ?? "").replace(/\s/g, "");
      const errors: Record<string, string> = {};
      if (!/^[A-Za-z0-9 ._-]{1,255}$/.test(shareName)) errors.name = "Name uses letters, numbers, spaces, periods, hyphens and underscores.";
      if (!/^\d{12}$/.test(principal)) errors.principal = "Enter a 12-digit Rivan account ID.";
      else if (principal === String(subnet.data.ownerId ?? "")) errors.principal = "You already own this subnet.";
      if (Object.keys(errors).length) throw new VpcInputError(errors);
      const now = Date.now();
      data.shares = [...((data.shares as SubnetShare[]) ?? []), { id: `rs-${short()}`, name: shareName, principal, createdAt: now, updatedAt: now }];
      break;
    }
    case "unshare": {
      const ids = Array.isArray(change.ids) ? change.ids : [];
      data.shares = ((data.shares as SubnetShare[]) ?? []).filter((s) => !ids.includes(s.id));
      break;
    }
    default:
      throw new VpcInputError({ op: "Unknown change." });
  }
  save(subnet, name, data);
}

function save(r: VpcResource, name: string, data: Record<string, unknown>) {
  db.prepare("UPDATE vpc_resources SET name = ?, data = ? WHERE id = ?").run(name, JSON.stringify(data), r.id);
}
