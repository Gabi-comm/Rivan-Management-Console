/**
 * Pure "Launch an instance" rules, shared by the wizard (client) and the API (server),
 * so the form shows the same errors the server would return.
 */

import { cidrSize, ipToNumber, numberToIp, parseCidr } from "./cidr";
import {
  AMIS, INSTANCE_TYPES, MAX_INSTANCES_PER_LAUNCH, MAX_VOLUME_GIB, VOLUME_TYPES,
  findAmi, findInstanceType, type VolumeType,
} from "./ec2-catalog";
import type { Tag } from "./vpc-plan";

export type NewSecurityGroup = {
  name: string;
  description: string;
  allowSsh: boolean;
  allowRdp: boolean;
  /** Source for SSH/RDP: a CIDR such as 0.0.0.0/0 or 203.0.113.7/32. */
  adminSource: string;
  allowHttp: boolean;
  allowHttps: boolean;
};

export type LaunchInput = {
  name: string;
  /** Extra tags (the Name tag comes from `name`). */
  tags: Tag[];
  amiId: string;
  instanceType: string;
  /** Key pair name, or "" to launch without one. */
  keyName: string;
  vpcId: string;
  subnetId: string;
  autoAssignPublicIp: boolean;
  firewall: "existing" | "new";
  securityGroupIds: string[];
  newSecurityGroup: NewSecurityGroup;
  volumeSize: number;
  volumeType: VolumeType;
  deleteOnTermination: boolean;
  count: number;
  userData: string;
  terminationProtection: boolean;
  /** IAM instance profile name, or "" for none. */
  iamInstanceProfile?: string;
};

export type LaunchErrors = Partial<Record<keyof LaunchInput | "iamInstanceProfile" | "tags" | "newSecurityGroup.name" | "newSecurityGroup.description" | "newSecurityGroup.adminSource" | "newSecurityGroup.rules", string>>;

export const MAX_USER_DATA_BYTES = 16 * 1024;

export function defaultLaunchInput(): LaunchInput {
  const ami = AMIS[0];
  return {
    name: "",
    tags: [],
    amiId: ami.id,
    instanceType: "t3.micro",
    keyName: "",
    vpcId: "",
    subnetId: "",
    autoAssignPublicIp: true,
    firewall: "new",
    securityGroupIds: [],
    newSecurityGroup: {
      name: "launch-wizard-1",
      description: "launch-wizard-1 created by Rivan Console",
      allowSsh: true,
      allowRdp: false,
      adminSource: "0.0.0.0/0",
      allowHttp: false,
      allowHttps: false,
    },
    volumeSize: ami.minVolumeGiB,
    volumeType: "gp3",
    deleteOnTermination: true,
    count: 1,
    userData: "",
    terminationProtection: false,
  };
}

const PRINTABLE = /^[\x20-\x7E]*$/;
const SG_DESCRIPTION = /^[A-Za-z0-9 ._\-:/()#,@[\]+=&;{}!$*]*$/;

/** Name + tag rules shared with "Manage tags". Returns errors keyed tag0, tag1… or tags. */
export function validateTags(tags: Tag[]): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!Array.isArray(tags)) return { tags: "Tags must be a list." };
  if (tags.length > 50) errors.tags = "You can add up to 50 tags.";
  const seen = new Set<string>();
  tags.forEach((t, i) => {
    if (!t || typeof t.key !== "string" || typeof t.value !== "string") {
      errors[`tag${i}`] = "Tag keys and values must be text.";
      return;
    }
    const key = String(t?.key ?? "").trim();
    const value = String(t?.value ?? "").trim();
    if (!key) errors[`tag${i}`] = "Tag key is required.";
    else if (key.length > 128) errors[`tag${i}`] = "Keys can be up to 128 characters.";
    else if (key.toLowerCase().startsWith("rivan:")) errors[`tag${i}`] = "Keys can't start with rivan:.";
    else if (seen.has(key)) errors[`tag${i}`] = "Keys must be unique.";
    else if (value.length > 256) errors[`tag${i}`] = "Values can be up to 256 characters.";
    seen.add(key);
  });
  return errors;
}

/** Checks that need no database. The server adds key pair, subnet and security group checks. */
export function validateLaunchInput(input: LaunchInput): LaunchErrors {
  const e: LaunchErrors = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return { name: "Invalid launch settings." };
  for (const key of ["name", "amiId", "instanceType", "keyName", "vpcId", "subnetId", "userData"] as const) {
    if (typeof input[key] !== "string") e[key] = "Enter a text value.";
  }
  for (const key of ["autoAssignPublicIp", "deleteOnTermination", "terminationProtection"] as const) {
    if (typeof input[key] !== "boolean") e[key] = "Choose enabled or disabled.";
  }
  for (const key of ["volumeSize", "count"] as const) {
    if (typeof input[key] !== "number") e[key] = "Enter a number.";
  }
  if (Object.keys(e).length) return e;
  const name = String(input.name ?? "").trim();
  if (name.length > 255) e.name = "Names can be up to 255 characters.";

  const tagErrors = validateTags(input.tags ?? []);
  if (Object.keys(tagErrors).length) e.tags = Object.values(tagErrors)[0];
  else if ((input.tags ?? []).some((t) => t.key.trim() === "Name")) e.tags = "Set the Name tag in the Name field.";
  else if (name && input.tags?.length === 50) e.tags = "You can add up to 50 tags, including Name.";

  const ami = findAmi(input.amiId);
  if (!ami) e.amiId = "Choose an AMI.";
  if (!findInstanceType(input.instanceType)) e.instanceType = "Choose an instance type.";

  const key = String(input.keyName ?? "");
  if (key.length > 255 || !PRINTABLE.test(key)) e.keyName = "Choose a key pair.";

  if (!input.vpcId) e.vpcId = "Choose a VPC.";
  if (!input.subnetId) e.subnetId = "Choose a subnet.";

  if (input.firewall === "existing") {
    const ids = Array.isArray(input.securityGroupIds) ? input.securityGroupIds : [];
    if (!ids.length) e.securityGroupIds = "Choose at least one security group.";
    else if (new Set(ids).size > 5) e.securityGroupIds = "An instance can have up to 5 security groups.";
    else if (ids.some((id) => typeof id !== "string")) e.securityGroupIds = "Choose valid security groups.";
  } else if (input.firewall === "new") {
    const g = input.newSecurityGroup ?? ({} as NewSecurityGroup);
    if (typeof g !== "object" || Array.isArray(g)) return { ...e, "newSecurityGroup.name": "Enter security group settings." };
    if (typeof g.name !== "string" || typeof g.description !== "string" || typeof g.adminSource !== "string" ||
      [g.allowSsh, g.allowRdp, g.allowHttp, g.allowHttps].some((v) => typeof v !== "boolean")) {
      return { ...e, "newSecurityGroup.name": "Enter valid security group settings." };
    }
    const gName = String(g.name ?? "").trim();
    if (!gName) e["newSecurityGroup.name"] = "Enter a security group name.";
    else if (gName.length > 255 || !PRINTABLE.test(gName)) e["newSecurityGroup.name"] = "Use up to 255 plain letters, numbers and symbols.";
    else if (gName.toLowerCase() === "default" || gName.toLowerCase().startsWith("sg-")) {
      e["newSecurityGroup.name"] = "That name is reserved.";
    }
    const desc = String(g.description ?? "").trim();
    if (!desc) e["newSecurityGroup.description"] = "Enter a description.";
    else if (desc.length > 255 || !SG_DESCRIPTION.test(desc)) {
      e["newSecurityGroup.description"] = "Use up to 255 letters, numbers, spaces and ._-:/()#,@[]+=&;{}!$*";
    }
    if ((g.allowSsh || g.allowRdp) && !isIpv4Cidr(String(g.adminSource ?? ""))) {
      e["newSecurityGroup.adminSource"] = "Enter a source CIDR like 0.0.0.0/0 or 203.0.113.7/32.";
    }
  } else {
    e.firewall = "Choose a firewall option.";
  }

  const size = Number(input.volumeSize);
  const min = ami?.minVolumeGiB ?? 1;
  if (!Number.isInteger(size) || size < min || size > MAX_VOLUME_GIB) {
    e.volumeSize = `Enter a size from ${min} to ${MAX_VOLUME_GIB.toLocaleString("en-US")} GiB.`;
  }
  if (!VOLUME_TYPES.some((v) => v.value === input.volumeType)) e.volumeType = "Choose a volume type.";

  const count = Number(input.count);
  if (!Number.isInteger(count) || count < 1 || count > MAX_INSTANCES_PER_LAUNCH) {
    e.count = `Launch from 1 to ${MAX_INSTANCES_PER_LAUNCH} instances at a time.`;
  }

  const userData = String(input.userData ?? "");
  if (new TextEncoder().encode(userData).length > MAX_USER_DATA_BYTES) e.userData = "User data can be up to 16 KB.";

  return e;
}

/** A valid IPv4 CIDR with a network address (e.g. 203.0.113.7/32, 0.0.0.0/0). */
export function isIpv4Cidr(text: string): boolean {
  const c = parseCidr(text);
  return !!c && c.base % cidrSize(c) === 0;
}

/**
 * Pick `count` free private IPs in a subnet. Like the real service, the first four
 * addresses and the last one are reserved. Returns null when the subnet is full.
 */
export function allocateIps(subnetCidr: string, used: Iterable<string>, count: number): string[] | null {
  const c = parseCidr(subnetCidr);
  if (!c) return null;
  const taken = new Set<number>();
  for (const ip of used) {
    const n = ipToNumber(ip);
    if (n !== null) taken.add(n);
  }
  const out: string[] = [];
  const first = c.base + 4;
  const last = c.base + cidrSize(c) - 2;
  for (let n = first; n <= last && out.length < count; n++) {
    if (!taken.has(n)) out.push(numberToIp(n));
  }
  return out.length === count ? out : null;
}

/** Usable host addresses in a subnet (size minus the 5 reserved). */
export function usableIps(subnetCidr: string): number {
  const c = parseCidr(subnetCidr);
  return c ? Math.max(0, cidrSize(c) - 5) : 0;
}

export function privateDnsName(ip: string, region: string): string {
  return `ip-${ip.replace(/\./g, "-")}.${region}.compute.internal`;
}

export function publicDnsName(ip: string, region: string): string {
  return `ec2-${ip.replace(/\./g, "-")}.${region}.compute.rivan.local`;
}

/** Rules for a wizard-created security group, in the same shape as the VPC security group pages. */
export function newGroupRules(g: NewSecurityGroup) {
  const inbound: { protocol: string; port: string; peer: string; description: string }[] = [];
  if (g.allowSsh) inbound.push({ protocol: "TCP", port: "22", peer: g.adminSource.trim(), description: "SSH" });
  if (g.allowRdp) inbound.push({ protocol: "TCP", port: "3389", peer: g.adminSource.trim(), description: "RDP" });
  if (g.allowHttp) inbound.push({ protocol: "TCP", port: "80", peer: "0.0.0.0/0", description: "HTTP" });
  if (g.allowHttps) inbound.push({ protocol: "TCP", port: "443", peer: "0.0.0.0/0", description: "HTTPS" });
  const outbound = [{ protocol: "All", port: "All", peer: "0.0.0.0/0", description: "" }];
  return { inbound, outbound };
}

export { INSTANCE_TYPES };
