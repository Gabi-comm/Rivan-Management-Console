import "server-only";
import { randomBytes } from "node:crypto";
import { db } from "./db";
import { settle } from "./ec2-settle";

import { addNotification } from "./console-data";
import {
  computeRate,
  findAmi,
  findInstanceType,
  publicIpRate,
  TRANSITION_MS,
  VOLUME_TYPES,
  volumeRate,
  type InstanceState,
  type VolumeType,
} from "./ec2-catalog";
import {
  allocateIps,
  newGroupRules,
  privateDnsName,
  publicDnsName,
  usableIps,
  validateLaunchInput,
  validateTags,
  type LaunchInput,
} from "./ec2-plan";
import { generateKeyPair, parsePublicKey } from "./ec2-keys";
import { getResource, listResources, type VpcResource } from "./vpc-store";
import { arnFor } from "./vpc-views";
import { listInstanceProfiles, roleForInstanceProfile } from "./iam-store";
import type { Tag } from "./vpc-plan";
import type {
  CreatedKeyPair,
  Ec2Counts,
  Ec2LaunchOptions,
  InstanceOp,
  InstanceStateAction,
  InstanceView,
  KeyPairView,
  VolumeView,
} from "./ec2-types";

export { settle } from "./ec2-settle";

type Account = { id: string; accountId: string };
type Kind = "instance" | "key-pair" | "volume";
type Resource<D> = {
  id: string;
  region: string;
  type: Kind;
  name: string;
  vpcId: string | null;
  state: string;
  data: D;
  createdAt: number;
};
type Row = {
  id: string;
  region: string;
  type: Kind;
  name: string;
  vpc_id: string | null;
  state: string;
  data: string;
  created_at: number;
};
type InstanceData = {
  amiId: string;
  instanceType: string;
  keyName: string;
  subnetId: string;
  az: string;
  privateIp: string;
  publicIp: string | null;
  autoAssignPublicIp: boolean;
  securityGroupIds: string[];
  rootVolumeId: string;
  tenancy: "default" | "dedicated";
  userData: string;
  terminationProtection: boolean;
  tags: Tag[];
  launchTime: number;
  transitionAt?: number;
  terminatedAt?: number;
  stateReason: string;
  computeMeterId?: string;
  ipMeterId?: string;
  /** Associated Elastic IP (allocation ID). Its own meter bills it; it stays through stop/start. */
  eipId?: string;
  computeHourlyRate: number;
  ipHourlyRate: number;
  /** IAM instance profile name and its role at the time it was set (role deletion checks this). */
  iamInstanceProfile?: string | null;
  iamRole?: string | null;
};
type VolumeData = {
  type: VolumeType;
  sizeGiB: number;
  attachedTo: string | null;
  device: string | null;
  deleteOnTermination: boolean;
  az: string;
  encrypted: boolean;
  hourlyRate: number;
};
type KeyData = {
  keyType: "rsa" | "ed25519";
  fingerprint: string;
  publicKey: string;
  imported: boolean;
  tags: Tag[];
};

/** Field errors returned by EC2 operations for display in forms. */
export class Ec2InputError extends Error {
  constructor(public errors: Record<string, string>) {
    super(Object.values(errors)[0] || "Invalid EC2 settings.");
  }
}

function fail(key: string, message: string): never {
  throw new Ec2InputError({ [key]: message });
}

const newId = (prefix: string) => `${prefix}-${randomBytes(9).toString("hex").slice(0, 17)}`;
const reason = (now: number) =>
  `User initiated (${new Date(now).toISOString().slice(0, 16).replace("T", " ")} UTC)`;
function transaction<T>(fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function decode<D>(r: Row): Resource<D> {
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

function rows<D>(accountUuid: string, type: Kind, region?: string): Resource<D>[] {
  return (
    region === undefined
      ? db
          .prepare(
            "SELECT * FROM ec2_resources WHERE account_id = ? AND type = ? ORDER BY created_at DESC, rowid DESC",
          )
          .all(accountUuid, type)
      : db
          .prepare(
            "SELECT * FROM ec2_resources WHERE account_id = ? AND type = ? AND region = ? ORDER BY created_at DESC, rowid DESC",
          )
          .all(accountUuid, type, region)
  ).map((r) => decode<D>(r as Row));
}

function get<D>(accountUuid: string, id: string, type: Kind): Resource<D> | null {
  const r = db
    .prepare("SELECT * FROM ec2_resources WHERE account_id = ? AND id = ? AND type = ?")
    .get(accountUuid, id, type) as Row | undefined;
  return r ? decode<D>(r) : null;
}

function save<D>(accountUuid: string, r: Resource<D>) {
  db.prepare("UPDATE ec2_resources SET name = ?, state = ?, data = ? WHERE account_id = ? AND id = ?").run(
    r.name,
    r.state,
    JSON.stringify(r.data),
    accountUuid,
    r.id,
  );
}

function insert<D>(accountUuid: string, r: Resource<D>) {
  db.prepare(
    "INSERT INTO ec2_resources (id, account_id, region, type, name, vpc_id, state, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(r.id, accountUuid, r.region, r.type, r.name, r.vpcId, r.state, JSON.stringify(r.data), r.createdAt);
}

function remove(accountUuid: string, id: string) {
  db.prepare("DELETE FROM ec2_resources WHERE account_id = ? AND id = ?").run(accountUuid, id);
}

function meter(
  accountUuid: string,
  id: string,
  service: string,
  type: string,
  name: string,
  region: string,
  rate: number,
  now: number,
) {
  db.prepare(
    "INSERT INTO resources (id, account_id, service, type, name, region, status, hourly_rate, started_at) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)",
  ).run(id, accountUuid, service, type, name, region, rate, now);
}

function stopMeter(accountUuid: string, id: string | undefined, now: number) {
  if (id)
    db.prepare(
      "UPDATE resources SET stopped_at = ?, status = 'stopped' WHERE account_id = ? AND id = ? AND stopped_at IS NULL",
    ).run(now, accountUuid, id);
}

function randomPublicIp(accountUuid: string): string {
  const used = new Set(rows<InstanceData>(accountUuid, "instance").map((r) => r.data.publicIp));
  const network = db.prepare("SELECT data FROM vpc_resources WHERE account_id = ?").all(accountUuid) as {
    data: string;
  }[];
  for (const r of network) {
    const ip = JSON.parse(r.data).publicIp;
    if (typeof ip === "string") used.add(ip);
  }
  for (;;) {
    const b = randomBytes(3);
    const ip = `13.${200 + (b[0] % 50)}.${b[1]}.${1 + (b[2] % 254)}`;
    if (!used.has(ip)) return ip;
  }
}

function startMeters(accountUuid: string, r: Resource<InstanceData>, now: number) {
  const d = r.data;
  d.computeHourlyRate = computeRate(d.instanceType, findAmi(d.amiId), r.region);
  d.computeMeterId = `${r.id}#${now}#${randomBytes(6).toString("hex")}`;
  meter(
    accountUuid,
    d.computeMeterId,
    "EC2 - Compute",
    `Instance (${d.instanceType})`,
    r.name || r.id,
    r.region,
    d.computeHourlyRate,
    now,
  );
  d.publicIp = null;
  d.ipHourlyRate = 0;
  delete d.ipMeterId;
  const eip = d.eipId ? getResource(accountUuid, d.eipId) : null;
  if (eip && eip.data.associatedWith === r.id) {
    d.publicIp = String(eip.data.publicIp);
  } else if (d.autoAssignPublicIp) {
    delete d.eipId;
    d.publicIp = randomPublicIp(accountUuid);
    d.ipHourlyRate = publicIpRate(r.region);
    d.ipMeterId = `${r.id}#ipv4#${now}#${randomBytes(6).toString("hex")}`;
    meter(
      accountUuid,
      d.ipMeterId,
      "Virtual Private Cloud",
      "Public IPv4 address",
      r.name || r.id,
      r.region,
      d.ipHourlyRate,
      now,
    );
  }
}

function stopInstanceMeters(accountUuid: string, r: Resource<InstanceData>, now: number) {
  stopMeter(accountUuid, r.data.computeMeterId, now);
  stopMeter(accountUuid, r.data.ipMeterId, now);
  delete r.data.ipMeterId;
  // An Elastic IP stays with a stopped instance; an auto-assigned address is released.
  if (!r.data.eipId) r.data.publicIp = null;
}

function saveEip(accountUuid: string, eip: VpcResource, associatedWith: string | null) {
  db.prepare("UPDATE vpc_resources SET state = ?, data = ? WHERE account_id = ? AND id = ?").run(
    associatedWith ? "associated" : "unassociated",
    JSON.stringify({ ...eip.data, associatedWith, associatedType: associatedWith ? "instance" : null }),
    accountUuid,
    eip.id,
  );
}

function releaseEip(accountUuid: string, r: Resource<InstanceData>) {
  const eip = r.data.eipId ? getResource(accountUuid, r.data.eipId) : null;
  if (eip && eip.data.associatedWith === r.id) saveEip(accountUuid, eip, null);
  delete r.data.eipId;
}

/** Associate an Elastic IP with an instance in the same Region (EC2 → Elastic IPs → Associate). */
export function associateAddress(account: Account, eipId: string, instanceId: string): void {
  settle(account.id);
  transaction(() => {
    const eip = getResource(account.id, eipId);
    if (!eip || eip.type !== "eip") fail("eip", "Elastic IP address not found.");
    if (eip.data.associatedWith) fail("eip", `This address is already associated with ${String(eip.data.associatedWith)}. Disassociate it first.`);
    const r = get<InstanceData>(account.id, instanceId, "instance");
    if (!r || r.region !== eip.region) fail("instanceId", "Choose an instance in this Region.");
    if (["shutting-down", "terminated"].includes(r.state)) fail("instanceId", `Instance ${instanceId} is ${r.state}.`);
    if (r.data.eipId) fail("instanceId", `Instance ${instanceId} already has Elastic IP ${r.data.eipId}. Disassociate it first.`);
    const now = Date.now();
    stopMeter(account.id, r.data.ipMeterId, now);
    delete r.data.ipMeterId;
    r.data.ipHourlyRate = 0;
    r.data.eipId = eip.id;
    r.data.publicIp = String(eip.data.publicIp);
    save(account.id, r);
    saveEip(account.id, eip, r.id);
    addNotification(account.id, "ec2", `Associated Elastic IP ${String(eip.data.publicIp)} with instance ${r.id}.`);
  });
}

/** Disassociate an Elastic IP from its instance. A running instance with auto-assign gets a new public IP. */
export function disassociateAddress(account: Account, eipId: string): void {
  settle(account.id);
  transaction(() => {
    const eip = getResource(account.id, eipId);
    if (!eip || eip.type !== "eip") fail("eip", "Elastic IP address not found.");
    const r = eip.data.associatedWith ? get<InstanceData>(account.id, String(eip.data.associatedWith), "instance") : null;
    if (!r) fail("eip", "This address isn't associated with an instance.");
    releaseEip(account.id, r);
    r.data.publicIp = null;
    if (r.data.autoAssignPublicIp && ["pending", "running"].includes(r.state)) {
      const now = Date.now();
      r.data.publicIp = randomPublicIp(account.id);
      r.data.ipHourlyRate = publicIpRate(r.region);
      r.data.ipMeterId = `${r.id}#ipv4#${now}#${randomBytes(6).toString("hex")}`;
      meter(account.id, r.data.ipMeterId, "Virtual Private Cloud", "Public IPv4 address", r.name || r.id, r.region, r.data.ipHourlyRate, now);
    }
    save(account.id, r);
    addNotification(account.id, "ec2", `Disassociated Elastic IP ${String(eip.data.publicIp)} from instance ${r.id}.`);
  });
}

function networkResource(accountUuid: string, region: string, id: string, type: string): VpcResource | null {
  if (typeof id !== "string") return null;
  const r = getResource(accountUuid, id);
  return r && r.region === region && r.type === type ? r : null;
}

function groupIds(accountUuid: string, region: string, vpcId: string, ids: string[]): string[] {
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string"))
    fail("securityGroupIds", "Choose valid security groups.");
  const unique = [...new Set(ids)];
  if (!unique.length || unique.length > 5) fail("securityGroupIds", "Choose from 1 to 5 security groups.");
  for (const id of unique) {
    if (networkResource(accountUuid, region, id, "sg")?.vpcId !== vpcId)
      fail("securityGroupIds", `Security group ${id} is not in this VPC.`);
  }
  return unique;
}

/** Private IPs taken in a subnet: instances and RDS databases. */
export function usedIps(accountUuid: string, subnetId: string): string[] {
  const dbs = (db.prepare("SELECT data FROM vpc_resources WHERE account_id = ? AND type = 'rds-instance'").all(accountUuid) as { data: string }[])
    .map((r) => JSON.parse(r.data) as { subnetId?: string; privateIp?: string })
    .filter((d) => d.subnetId === subnetId && d.privateIp)
    .map((d) => d.privateIp!);
  return [
    ...rows<InstanceData>(accountUuid, "instance")
      .filter((r) => r.state !== "terminated" && r.data.subnetId === subnetId)
      .map((r) => r.data.privateIp),
    ...dbs,
  ];
}

function adjustSubnet(accountUuid: string, subnetId: string, delta: number) {
  const subnet = getResource(accountUuid, subnetId);
  if (subnet?.type !== "subnet") return;
  subnet.data.availableIps = Math.max(
    0,
    Math.min(usableIps(String(subnet.data.cidr)), Number(subnet.data.availableIps) + delta),
  );
  db.prepare("UPDATE vpc_resources SET data = ? WHERE account_id = ? AND id = ?").run(
    JSON.stringify(subnet.data),
    accountUuid,
    subnetId,
  );
}
const cleanTags = (tags: Tag[]) => tags.map((t) => ({ key: t.key.trim(), value: t.value.trim() }));

/** Launch simulated instances with their network, volume and billing records atomically. */
export function launchInstances(
  account: Account,
  region: string,
  input: LaunchInput,
): { instanceIds: string[]; securityGroupId?: string } {
  settle(account.id);
  const errors = validateLaunchInput(input);
  if (Object.keys(errors).length) throw new Ec2InputError(errors as Record<string, string>);
  return transaction(() => {
    const vpc = networkResource(account.id, region, input.vpcId, "vpc");
    if (!vpc) fail("vpcId", "Choose a VPC in this region.");
    const subnet = networkResource(account.id, region, input.subnetId, "subnet");
    if (!subnet || subnet.vpcId !== vpc.id) fail("subnetId", "Choose a subnet in this VPC.");
    if (input.keyName && !rows<KeyData>(account.id, "key-pair", region).some((k) => k.name === input.keyName))
      fail("keyName", "Choose a key pair in this region.");
    const profile = instanceProfile(account.id, input.iamInstanceProfile);
    const used = usedIps(account.id, subnet.id);
    const ips = allocateIps(String(subnet.data.cidr), used, input.count);
    if (!ips)
      fail(
        "subnetId",
        `Subnet ${subnet.id} has only ${Math.max(0, usableIps(String(subnet.data.cidr)) - new Set(used).size)} free addresses.`,
      );
    const now = Date.now();
    let securityGroupId: string | undefined;
    let securityGroupIds: string[];
    if (input.firewall === "existing")
      securityGroupIds = groupIds(account.id, region, vpc.id, input.securityGroupIds);
    else {
      const g = input.newSecurityGroup;
      const name = g.name.trim();
      if (
        listResources(account.id, region, "sg").some(
          (r) => r.vpcId === vpc.id && String(r.data.groupName).toLowerCase() === name.toLowerCase(),
        )
      )
        fail("newSecurityGroup.name", "A security group with that name already exists in this VPC.");
      securityGroupId = newId("sg");
      securityGroupIds = [securityGroupId];
      db.prepare(
        "INSERT INTO vpc_resources (id, account_id, region, type, name, vpc_id, state, data, created_at) VALUES (?, ?, ?, 'sg', ?, ?, 'available', ?, ?)",
      ).run(
        securityGroupId,
        account.id,
        region,
        name,
        vpc.id,
        JSON.stringify({
          ownerId: account.accountId,
          tags: [{ key: "Name", value: name }],
          groupName: name,
          description: g.description.trim(),
          ...newGroupRules(g),
        }),
        now,
      );
    }
    const instanceIds: string[] = [];
    for (const privateIp of ips) {
      const id = newId("i");
      const volumeId = newId("vol");
      const ami = findAmi(input.amiId)!;
      const r: Resource<InstanceData> = {
        id,
        region,
        type: "instance",
        name: input.name.trim(),
        vpcId: vpc.id,
        state: "pending",
        createdAt: now,
        data: {
          amiId: input.amiId,
          instanceType: input.instanceType,
          keyName: input.keyName,
          subnetId: subnet.id,
          az: String(subnet.data.az),
          privateIp,
          publicIp: null,
          autoAssignPublicIp: input.autoAssignPublicIp,
          securityGroupIds,
          rootVolumeId: volumeId,
          tenancy: vpc.data.tenancy === "dedicated" ? "dedicated" : "default",
          userData: input.userData,
          terminationProtection: input.terminationProtection,
          tags: cleanTags(input.tags ?? []),
          launchTime: now,
          transitionAt: now + TRANSITION_MS,
          stateReason: reason(now),
          computeHourlyRate: 0,
          ipHourlyRate: 0,
          iamInstanceProfile: profile?.name ?? null,
          iamRole: profile?.role ?? null,
        },
      };
      startMeters(account.id, r, now);
      insert(account.id, r);
      const rate = volumeRate(input.volumeType, input.volumeSize, region);
      insert<VolumeData>(account.id, {
        id: volumeId,
        region,
        type: "volume",
        name: r.name,
        vpcId: vpc.id,
        state: "in-use",
        createdAt: now,
        data: {
          type: input.volumeType,
          sizeGiB: input.volumeSize,
          attachedTo: id,
          device: ami.rootDevice,
          deleteOnTermination: input.deleteOnTermination,
          az: r.data.az,
          encrypted: false,
          hourlyRate: rate,
        },
      });
      meter(
        account.id,
        volumeId,
        "EC2 - Other",
        `EBS volume (${input.volumeType})`,
        r.name || volumeId,
        region,
        rate,
        now,
      );
      instanceIds.push(id);
    }
    adjustSubnet(account.id, subnet.id, -input.count);
    addNotification(
      account.id,
      "ec2",
      `Launched ${instanceIds.length} instance${instanceIds.length === 1 ? "" : "s"} (${instanceIds.join(", ")}) in ${region}.`,
    );
    return { instanceIds, ...(securityGroupId ? { securityGroupId } : {}) };
  });
}

/** Apply a validated state action to a batch of instances and update their meters. */
export function changeInstanceState(account: Account, ids: string[], action: InstanceStateAction): void {
  settle(account.id);
  if (!Array.isArray(ids) || !ids.length || ids.length > 50 || ids.some((id) => typeof id !== "string"))
    fail("ids", "Choose from 1 to 50 instances.");
  if (!["start", "stop", "reboot", "terminate"].includes(action))
    fail("action", "Choose a valid instance action.");
  transaction(() => {
    const instances = [...new Set(ids)].map((id) => {
      const r = get<InstanceData>(account.id, id, "instance");
      if (!r) fail("instance", `Instance ${id} not found.`);
      const allowed = {
        start: r.state === "stopped",
        stop: ["running", "pending"].includes(r.state),
        reboot: r.state === "running",
        terminate: !["shutting-down", "terminated"].includes(r.state),
      };
      if (!allowed[action]) fail("state", `Cannot ${action} instance ${id} while it is ${r.state}.`);
      if (action === "terminate" && r.data.terminationProtection)
        fail("terminationProtection", `Turn off termination protection for ${id} first.`);
      return r;
    });
    const now = Date.now();
    for (const r of instances) {
      if (action === "reboot") continue;
      r.data.stateReason = reason(now);
      r.data.transitionAt = now + TRANSITION_MS;
      if (action === "start") {
        r.state = "pending";
        r.data.launchTime = now;
        startMeters(account.id, r, now);
      } else {
        r.state = action === "stop" ? "stopping" : "shutting-down";
        stopInstanceMeters(account.id, r, now);
        if (action === "terminate") {
          releaseEip(account.id, r);
          r.data.publicIp = null;
          const volume = get<VolumeData>(account.id, r.data.rootVolumeId, "volume");
          if (volume) {
            if (volume.data.deleteOnTermination) {
              stopMeter(account.id, volume.id, now);
              remove(account.id, volume.id);
            } else {
              volume.state = "available";
              volume.data.attachedTo = null;
              volume.data.device = null;
              save(account.id, volume);
            }
          }
          adjustSubnet(account.id, r.data.subnetId, 1);
        }
      }
      save(account.id, r);
    }
    addNotification(
      account.id,
      "ec2",
      `${{ start: "Started", stop: "Stopped", reboot: "Rebooted", terminate: "Terminated" }[action]} instance${instances.length === 1 ? "" : "s"} ${instances.map((r) => r.id).join(", ")}.`,
    );
  });
}

/** Update instance settings after checking ownership and lifecycle restrictions. */
export function updateInstance(account: Account, id: string, op: InstanceOp): void {
  settle(account.id);
  transaction(() => {
    const r = get<InstanceData>(account.id, id, "instance");
    if (!r) fail("instance", "Instance not found.");
    if (["terminated", "shutting-down"].includes(r.state))
      fail("state", `Instance ${id} is ${r.state} and cannot be changed.`);
    if (!op || typeof op !== "object") fail("op", "Invalid request.");
    switch (op.op) {
      case "tags": {
        const errors = validateTags(op.tags);
        if (Object.keys(errors).length) throw new Ec2InputError(errors);
        const tags = cleanTags(op.tags);
        r.name = tags.find((t) => t.key === "Name")?.value ?? "";
        r.data.tags = tags.filter((t) => t.key !== "Name");
        for (const meterId of [r.data.computeMeterId, r.data.ipMeterId])
          if (meterId)
            db.prepare(
              "UPDATE resources SET name = ? WHERE account_id = ? AND id = ? AND stopped_at IS NULL",
            ).run(r.name || r.id, account.id, meterId);
        break;
      }
      case "instance-type":
        if (r.state !== "stopped")
          fail("instanceType", `Stop instance ${id} before changing its type (currently ${r.state}).`);
        if (!findInstanceType(op.instanceType)) fail("instanceType", "Choose an instance type.");
        r.data.instanceType = op.instanceType;
        break;
      case "security-groups":
        r.data.securityGroupIds = groupIds(account.id, r.region, r.vpcId!, op.securityGroupIds);
        break;
      case "termination-protection":
        if (typeof op.enabled !== "boolean") fail("enabled", "Choose enabled or disabled.");
        r.data.terminationProtection = op.enabled;
        break;
      case "iam-role": {
        const profile = instanceProfile(account.id, op.instanceProfile ?? "");
        r.data.iamInstanceProfile = profile?.name ?? null;
        r.data.iamRole = profile?.role ?? null;
        break;
      }
      default:
        fail("op", "Choose a valid instance operation.");
    }
    save(account.id, r);
  });
}

/** Validate an instance profile name ("" or null = none) and find its role. */
function instanceProfile(accountUuid: string, name: string | null | undefined): { name: string; role: string | null } | null {
  if (name === undefined || name === null || name === "") return null;
  if (typeof name !== "string") fail("iamInstanceProfile", "Choose an IAM instance profile.");
  const role = roleForInstanceProfile(accountUuid, name);
  const exists = role || db.prepare("SELECT 1 FROM iam_resources WHERE account_id = ? AND type = 'instance-profile' AND lower(name) = lower(?)").get(accountUuid, name);
  if (!exists) fail("iamInstanceProfile", `Instance profile ${name} doesn't exist.`);
  return { name, role: role?.name ?? null };
}

function keyName(accountUuid: string, region: string, name: string): string {
  if (typeof name !== "string" || !name.trim() || name.trim().length > 255 || !/^[\x20-\x7e]+$/.test(name))
    fail("name", "Use 1 to 255 printable ASCII characters for the name.");
  name = name.trim();
  if (rows<KeyData>(accountUuid, "key-pair", region).some((r) => r.name === name))
    fail("name", "A key pair with that name already exists in this region.");
  return name;
}

/** Generate a key pair, persisting only the public half and returning the private key once. */
export function createKeyPair(
  account: Account,
  region: string,
  name: string,
  keyType: "rsa" | "ed25519",
): CreatedKeyPair {
  settle(account.id);
  return transaction(() => {
    name = keyName(account.id, region, name);
    if (keyType !== "rsa" && keyType !== "ed25519") fail("keyType", "Choose RSA or ED25519.");
    const pair = generateKeyPair(keyType, name);
    const id = newId("key");
    insert<KeyData>(account.id, {
      id,
      region,
      type: "key-pair",
      name,
      vpcId: null,
      state: "available",
      createdAt: Date.now(),
      data: { keyType, fingerprint: pair.fingerprint, publicKey: pair.publicKey, imported: false, tags: [] },
    });
    addNotification(account.id, "ec2", `Created key pair ${name} in ${region}.`);
    return { id, name, fileName: `${name}.pem`, privateKey: pair.privateKey };
  });
}

/** Validate and store a public SSH key in the selected region. */
export function importKeyPair(
  account: Account,
  region: string,
  name: string,
  publicKey: string,
): { id: string; name: string } {
  settle(account.id);
  return transaction(() => {
    name = keyName(account.id, region, name);
    let parsed: ReturnType<typeof parsePublicKey>;
    try {
      parsed = parsePublicKey(publicKey);
    } catch (err) {
      return fail("publicKey", err instanceof Error ? err.message : "Invalid public key.");
    }
    const id = newId("key");
    insert<KeyData>(account.id, {
      id,
      region,
      type: "key-pair",
      name,
      vpcId: null,
      state: "available",
      createdAt: Date.now(),
      data: { ...parsed, imported: true, tags: [] },
    });
    addNotification(account.id, "ec2", `Imported key pair ${name} in ${region}.`);
    return { id, name };
  });
}

/** Delete key metadata without changing instances that were launched with it. */
export function deleteKeyPair(accountUuid: string, id: string): void {
  settle(accountUuid);
  transaction(() => {
    const r = get<KeyData>(accountUuid, id, "key-pair");
    if (!r) fail("keyPair", "Key pair not found.");
    remove(accountUuid, id);
    addNotification(accountUuid, "ec2", `Deleted key pair ${r.name}.`);
  });
}

/** Delete an unattached volume and close its billing meter. */
export function deleteVolume(accountUuid: string, id: string): void {
  settle(accountUuid);
  transaction(() => {
    const r = get<VolumeData>(accountUuid, id, "volume");
    if (!r) fail("volume", "Volume not found.");
    if (r.state !== "available")
      fail("state", `Volume ${id} is ${r.state}. Only available volumes can be deleted.`);
    stopMeter(accountUuid, id, Date.now());
    remove(accountUuid, id);
    addNotification(accountUuid, "ec2", `Deleted volume ${id}.`);
  });
}

function instanceView(account: Account, r: Resource<InstanceData>): InstanceView {
  const d = r.data;
  const ami = findAmi(d.amiId)!;
  const type = findInstanceType(d.instanceType)!;
  const volume = get<VolumeData>(account.id, d.rootVolumeId, "volume");
  return {
    id: r.id,
    name: r.name,
    arn: arnFor(r.region, account.accountId, "instance", r.id),
    ownerId: account.accountId,
    region: r.region,
    state: r.state as InstanceState,
    stateReason: d.stateReason,
    instanceType: d.instanceType,
    vcpu: type.vcpu,
    memoryGiB: type.memoryGiB,
    amiId: d.amiId,
    amiName: ami.name,
    platform: ami.platform,
    defaultUser: ami.defaultUser,
    az: d.az,
    vpcId: r.vpcId!,
    vpcName: getResource(account.id, r.vpcId!)?.name ?? "",
    subnetId: d.subnetId,
    subnetName: getResource(account.id, d.subnetId)?.name ?? "",
    privateIp: d.privateIp,
    privateDns: privateDnsName(d.privateIp, r.region),
    publicIp: d.publicIp,
    elasticIpId: d.eipId ?? null,
    publicDns: d.publicIp ? publicDnsName(d.publicIp, r.region) : null,
    autoAssignPublicIp: d.autoAssignPublicIp,
    keyName: d.keyName || null,
    securityGroups: d.securityGroupIds.map((id) => {
      const sg = getResource(account.id, id);
      return { id, name: String(sg?.data.groupName ?? sg?.name ?? id) };
    }),
    rootVolume:
      volume && volume.data.attachedTo === r.id
        ? {
            id: volume.id,
            sizeGiB: volume.data.sizeGiB,
            type: volume.data.type,
            device: volume.data.device!,
            deleteOnTermination: volume.data.deleteOnTermination,
          }
        : null,
    terminationProtection: d.terminationProtection,
    tenancy: d.tenancy,
    monitoring: "disabled",
    userData: d.userData,
    tags: [...(r.name ? [{ key: "Name", value: r.name }] : []), ...d.tags],
    launchTime: d.launchTime,
    createdAt: r.createdAt,
    hourlyRate: ["pending", "running"].includes(r.state)
      ? d.computeHourlyRate + (d.publicIp ? d.ipHourlyRate : 0)
      : 0,
    iamInstanceProfile: d.iamInstanceProfile ?? null,
    iamRole: d.iamRole ?? null,
  };
}

/** List settled instance details for one account and region. */
export function listInstanceViews(account: Account, region: string): InstanceView[] {
  settle(account.id);
  return rows<InstanceData>(account.id, "instance", region).map((r) => instanceView(account, r));
}

/** Read settled instance details, or null when the account cannot access it. */
export function getInstanceView(account: Account, id: string): InstanceView | null {
  settle(account.id);
  const r = get<InstanceData>(account.id, id, "instance");
  return r ? instanceView(account, r) : null;
}

/** List public key metadata and the instances using each key name. */
export function listKeyPairViews(account: Account, region: string): KeyPairView[] {
  settle(account.id);
  const instances = rows<InstanceData>(account.id, "instance", region).filter(
    (r) => r.state !== "terminated",
  );
  return rows<KeyData>(account.id, "key-pair", region).map((r) => ({
    id: r.id,
    name: r.name,
    ...r.data,
    usedBy: instances.filter((i) => i.data.keyName === r.name).map((i) => i.id),
    createdAt: r.createdAt,
  }));
}

/** List volumes with their attachment details and performance specifications. */
export function listVolumeViews(account: Account, region: string): VolumeView[] {
  settle(account.id);
  return rows<VolumeData>(account.id, "volume", region).map((r) => {
    const spec = VOLUME_TYPES.find((v) => v.value === r.data.type)!;
    return {
      id: r.id,
      name: r.name,
      ...r.data,
      state: r.state as "in-use" | "available",
      iops: spec.iops,
      throughput: spec.throughput,
      createdAt: r.createdAt,
    };
  });
}

/** Build region-scoped launch choices from the current VPC and EC2 resources. */
export function launchOptions(account: Account, region: string): Ec2LaunchOptions {
  settle(account.id);
  const vpcs = listResources(account.id, region, "vpc");
  const groups = listResources(account.id, region, "sg");
  const names = new Set(groups.map((g) => String(g.data.groupName).toLowerCase()));
  let n = 1;
  while (names.has(`launch-wizard-${n}`)) n++;
  return {
    region,
    vpcs: vpcs.map((r) => ({ id: r.id, name: r.name, cidr: String(r.data.cidr) })),
    subnets: listResources(account.id, region, "subnet").map((r) => {
      const vpc = vpcs.find((v) => v.id === r.vpcId);
      const routeTableId = String(r.data.routeTableId || vpc?.data.mainRouteTableId || "");
      const table = networkResource(account.id, region, routeTableId, "route-table");
      const routes = (table?.data.routes ?? []) as { target: string }[];
      return {
        id: r.id,
        name: r.name,
        vpcId: r.vpcId!,
        az: String(r.data.az),
        cidr: String(r.data.cidr),
        public: routes.some((route) => route.target?.startsWith("igw-")),
        freeIps: Math.max(0, usableIps(String(r.data.cidr)) - new Set(usedIps(account.id, r.id)).size),
      };
    }),
    securityGroups: groups.map((r) => ({
      id: r.id,
      name: String(r.data.groupName ?? r.name),
      vpcId: r.vpcId!,
      description: String(r.data.description ?? ""),
    })),
    keyPairs: rows<KeyData>(account.id, "key-pair", region).map((r) => ({
      name: r.name,
      keyType: r.data.keyType,
    })),
    suggestedGroupName: `launch-wizard-${n}`,
    instanceProfiles: listInstanceProfiles(account).map((p) => ({ name: p.name, role: p.roles[0] ?? null })),
  };
}

/** Count the resources displayed on the regional EC2 dashboard. */
export function ec2Counts(account: Account, region: string): Ec2Counts {
  settle(account.id);
  const instances = rows<InstanceData>(account.id, "instance", region);
  return {
    instancesRunning: instances.filter((r) => r.state === "running").length,
    instances: instances.filter((r) => r.state !== "terminated").length,
    keyPairs: rows<KeyData>(account.id, "key-pair", region).length,
    volumes: rows<VolumeData>(account.id, "volume", region).length,
    securityGroups: listResources(account.id, region, "sg").length,
    elasticIps: listResources(account.id, region, "eip").length,
  };
}

/** Instances (not terminated) using each security group, for the EC2 Security Groups page. */
export function instancesBySecurityGroup(accountUuid: string, region: string): Map<string, { id: string; name: string }[]> {
  settle(accountUuid);
  const out = new Map<string, { id: string; name: string }[]>();
  for (const r of rows<InstanceData>(accountUuid, "instance", region)) {
    if (r.state === "terminated") continue;
    for (const sg of r.data.securityGroupIds ?? []) {
      if (!out.has(sg)) out.set(sg, []);
      out.get(sg)!.push({ id: r.id, name: r.name });
    }
  }
  return out;
}
