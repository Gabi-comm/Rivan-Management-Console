/**
 * Pure "Create VPC" planner, shared by the form preview (client) and the API (server),
 * so what the preview draws is exactly what gets created.
 */

import { contains, formatCidr, nthSubnet, overlaps, parseCidr, validateBlock } from "./cidr";
import { LOCAL_ZONES } from "./regions";

export type Tag = { key: string; value: string };
export type EncryptionMode = "none" | "monitor" | "enforce";
export type NatMode = "none" | "regional" | "zonal";

export type VpcInput = {
  mode: "vpc-only" | "vpc-and-more";
  name: string; // Name tag (vpc-only) or auto-generate prefix (vpc-and-more)
  autoName: boolean;
  cidr: string;
  ipv6: "none" | "rivan";
  tenancy: "default" | "dedicated";
  encryption: EncryptionMode;
  tags: Tag[];
  // VPC and more
  azCount: 1 | 2 | 3;
  azs: string[]; // chosen AZ names, length azCount
  publicSubnets: number; // 0 or azCount
  privateSubnets: number; // 0, azCount or 2 * azCount
  subnetCidrs: { public: string[]; private: string[] }; // empty strings = defaults
  nat: NatMode;
  s3Endpoint: boolean;
  dnsHostnames: boolean;
  dnsResolution: boolean;
};

export type AvailabilityZone = { name: string; id: string };

const DIRECTION: Record<string, string> = {
  north: "n", south: "s", east: "e", west: "w", central: "c",
  northeast: "ne", northwest: "nw", southeast: "se", southwest: "sw",
};

/** VPCs live in a region; a Local Zone selection maps to its parent region. */
export function parentRegion(location: string): string {
  return LOCAL_ZONES.find((z) => z.code === location)?.parent ?? location;
}

/** e.g. ap-southeast-1 → apse1 */
export function regionShortId(region: string): string {
  const [geo, dir, num] = region.split("-");
  return `${geo}${DIRECTION[dir] ?? dir[0]}${num}`;
}

export function availabilityZones(region: string): AvailabilityZone[] {
  const short = regionShortId(region);
  const ids = ["az2", "az1", "az3"]; // AZ names map to different IDs per account, like the real thing
  return ["a", "b", "c"].map((l, i) => ({ name: `${region}${l}`, id: `${short}-${ids[i]}` }));
}

export function defaultInput(region: string): VpcInput {
  const azs = availabilityZones(region);
  return {
    mode: "vpc-only",
    name: "",
    autoName: true,
    cidr: "10.0.0.0/16",
    ipv6: "none",
    tenancy: "default",
    encryption: "none",
    tags: [],
    azCount: 2,
    azs: [azs[0].name, azs[1].name],
    publicSubnets: 2,
    privateSubnets: 2,
    subnetCidrs: { public: [], private: [] },
    nat: "none",
    s3Endpoint: true,
    dnsHostnames: true,
    dnsResolution: true,
  };
}

/** Default subnet blocks: /prefix+4, public from the start, private from the middle. */
export function defaultSubnetCidrs(vpcCidr: string, publicCount: number, privateCount: number) {
  const vpc = parseCidr(vpcCidr);
  if (!vpc) return { public: [] as string[], private: [] as string[] };
  const prefix = Math.min(vpc.prefix + 4, 28);
  const blocks = 2 ** (prefix - vpc.prefix);
  const half = Math.max(1, Math.floor(blocks / 2));
  return {
    public: Array.from({ length: publicCount }, (_, i) => formatCidr(nthSubnet(vpc, prefix, i))),
    private: Array.from({ length: privateCount }, (_, i) => formatCidr(nthSubnet(vpc, prefix, half + i))),
  };
}

export type PlannedSubnet = { key: string; name: string; cidr: string; az: string; public: boolean };
export type PlannedRouteTable = {
  key: string;
  name: string;
  main: boolean;
  subnetKeys: string[];
  routes: { destination: string; targetKey: string }[]; // targetKey: "local" | igw/nat/vpce key
};
export type PlannedConnection = {
  key: string;
  name: string;
  kind: "igw" | "nat" | "vpce";
  az?: string; // zonal NAT
  subnetKey?: string; // zonal NAT lives in a public subnet
};

export type VpcPlan = {
  vpcName: string;
  cidr: string;
  subnets: PlannedSubnet[];
  routeTables: PlannedRouteTable[];
  connections: PlannedConnection[];
};

function nameFor(input: VpcInput, suffix: string): string {
  if (input.mode === "vpc-only") return input.name.trim();
  return input.autoName && input.name.trim() ? `${input.name.trim()}-${suffix}` : "";
}

export function planVpc(input: VpcInput): VpcPlan {
  const plan: VpcPlan = {
    vpcName: nameFor(input, "vpc"),
    cidr: input.cidr.trim(),
    subnets: [],
    routeTables: [],
    connections: [],
  };

  if (input.mode === "vpc-only") {
    plan.routeTables.push({ key: "rtb-main", name: "", main: true, subnetKeys: [], routes: [] });
    return plan;
  }

  const defaults = defaultSubnetCidrs(input.cidr, input.publicSubnets, input.privateSubnets);
  const azs = input.azs.slice(0, input.azCount);
  const azOf = (i: number) => azs[i % azs.length];

  for (let i = 0; i < input.publicSubnets; i++) {
    const az = azOf(i);
    plan.subnets.push({
      key: `public${i + 1}`,
      name: nameFor(input, `subnet-public${i + 1}-${az}`),
      cidr: input.subnetCidrs.public[i]?.trim() || defaults.public[i],
      az,
      public: true,
    });
  }
  for (let i = 0; i < input.privateSubnets; i++) {
    const az = azOf(i);
    plan.subnets.push({
      key: `private${i + 1}`,
      name: nameFor(input, `subnet-private${i + 1}-${az}`),
      cidr: input.subnetCidrs.private[i]?.trim() || defaults.private[i],
      az,
      public: false,
    });
  }

  const publicSubnets = plan.subnets.filter((s) => s.public);
  const privateSubnets = plan.subnets.filter((s) => !s.public);

  if (publicSubnets.length) {
    plan.connections.push({ key: "igw", name: nameFor(input, "igw"), kind: "igw" });
  }

  // NAT gateways
  const natByAz = new Map<string, string>();
  if (privateSubnets.length && input.nat === "regional") {
    plan.connections.push({ key: "nat-regional", name: nameFor(input, "regional-nat"), kind: "nat" });
  } else if (privateSubnets.length && input.nat === "zonal" && publicSubnets.length) {
    for (const az of azs) {
      const host = publicSubnets.find((s) => s.az === az);
      if (!host) continue;
      const key = `nat-${az}`;
      natByAz.set(az, key);
      plan.connections.push({
        key,
        name: nameFor(input, `nat-${host.key}-${az}`),
        kind: "nat",
        az,
        subnetKey: host.key,
      });
    }
  }

  // Main route table (VPC default) is always created; subnets get explicit tables.
  plan.routeTables.push({ key: "rtb-main", name: "", main: true, subnetKeys: [], routes: [] });

  if (publicSubnets.length) {
    plan.routeTables.push({
      key: "rtb-public",
      name: nameFor(input, "rtb-public"),
      main: false,
      subnetKeys: publicSubnets.map((s) => s.key),
      routes: [{ destination: "0.0.0.0/0", targetKey: "igw" }],
    });
  }
  privateSubnets.forEach((s, i) => {
    const natKey = input.nat === "regional" ? "nat-regional" : natByAz.get(s.az);
    plan.routeTables.push({
      key: `rtb-private${i + 1}`,
      name: nameFor(input, `rtb-private${i + 1}-${s.az}`),
      main: false,
      subnetKeys: [s.key],
      routes: natKey ? [{ destination: "0.0.0.0/0", targetKey: natKey }] : [],
    });
  });

  if (input.s3Endpoint) {
    plan.connections.push({ key: "vpce-s3", name: nameFor(input, "vpce-s3"), kind: "vpce" });
    const targets = plan.routeTables.filter((r) => !r.main && r.key.startsWith("rtb-private"));
    const attachTo = targets.length ? targets : plan.routeTables.filter((r) => !r.main);
    for (const rt of attachTo) rt.routes.push({ destination: "pl-s3", targetKey: "vpce-s3" });
  }

  return plan;
}

/** All validation errors for an input, keyed by field. Empty object = valid. */
/**
 * Fill fields an API caller left out from the form defaults, and reject fields of the wrong
 * type with a field error instead of crashing later in validation or planning.
 */
export function normalizeVpcInput(raw: unknown, region: string): { input: VpcInput; errors: Record<string, string> } {
  const base = defaultInput(region);
  const errors: Record<string, string> = {};
  const given = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...base };
  for (const [key, fallback] of Object.entries(base)) {
    const v = given[key];
    if (v === undefined || v === null) continue;
    const ok = Array.isArray(fallback) ? Array.isArray(v) : typeof v === typeof fallback;
    if (ok) out[key] = v;
    else errors[key] = `Invalid value for ${key}.`;
  }
  const input = out as VpcInput;
  if (!input.tags.every((t) => t && typeof t === "object" && typeof t.key === "string" && typeof t.value === "string")) {
    errors.tags = "Each tag needs a text key and value.";
    input.tags = [];
  }
  if (!input.azs.every((a) => typeof a === "string")) errors.azs = "Choose availability zones in this region.";
  const sc = input.subnetCidrs as Partial<VpcInput["subnetCidrs"]>;
  const list = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
  if (!list(sc.public ?? []) || !list(sc.private ?? [])) errors.subnetCidrs = "Subnet CIDR blocks must be text.";
  input.subnetCidrs = { public: list(sc.public) ? sc.public! : [], private: list(sc.private) ? sc.private! : [] };
  if (![1, 2, 3].includes(input.azCount)) errors.azCount = "Choose 1, 2 or 3 availability zones.";
  return { input, errors };
}

export function validateVpcInput(input: VpcInput): Record<string, string> {
  const errors: Record<string, string> = {};
  const cidrError = validateBlock(input.cidr);
  if (cidrError) errors.cidr = cidrError;

  if (input.mode === "vpc-only" && input.name.length > 256) errors.name = "Name can be up to 256 characters.";
  if (input.mode === "vpc-and-more" && input.autoName && !input.name.trim()) {
    errors.name = "Enter a name prefix, or turn off auto-generate.";
  }
  input.tags.forEach((t, i) => {
    if (!t.key.trim()) errors[`tag${i}`] = "Tag key is required.";
    else if (t.key.trim().toLowerCase() === "name") errors[`tag${i}`] = "Set the Name tag in the name field instead.";
  });
  if (input.tags.length > 50) errors.tags = "You can add up to 50 tags.";

  if (input.mode === "vpc-and-more" && !cidrError) {
    const vpc = parseCidr(input.cidr)!;
    const plan = planVpc(input);
    plan.subnets.forEach((s, i) => {
      const field = `subnet-${s.key}`;
      const err = validateBlock(s.cidr ?? "");
      if (err) return (errors[field] = err);
      const c = parseCidr(s.cidr)!;
      if (!contains(vpc, c)) return (errors[field] = `Must be inside the VPC block ${input.cidr}.`);
      const clash = plan.subnets.slice(0, i).find((o) => {
        const oc = parseCidr(o.cidr);
        return oc && overlaps(oc, c);
      });
      if (clash) errors[field] = `Overlaps ${clash.cidr}.`;
    });
    if (input.nat === "zonal" && input.publicSubnets === 0) {
      errors.nat = "Zonal NAT gateways need at least one public subnet.";
    }
  }
  return errors;
}

/** The equivalent RivanShell CLI commands, for "Preview code". */
export function previewCommands(input: VpcInput, region: string): string {
  const plan = planVpc(input);
  const tagSpec = (name: string) => {
    const tags = [...(name ? [{ key: "Name", value: name }] : []), ...input.tags];
    return tags.length ? ` \\\n  --tags ${tags.map((t) => `Key=${t.key},Value=${t.value}`).join(" ")}` : "";
  };
  const lines = [
    `rivan ec2 create-vpc --region ${region} \\\n  --cidr-block ${plan.cidr} --instance-tenancy ${input.tenancy}` +
      (input.ipv6 === "rivan" ? " --rivan-provided-ipv6-cidr-block" : "") +
      (input.encryption !== "none" ? ` --encryption-control-mode ${input.encryption}` : "") +
      tagSpec(plan.vpcName),
  ];
  for (const s of plan.subnets) {
    lines.push(`rivan ec2 create-subnet --vpc-id $VPC_ID --cidr-block ${s.cidr} --availability-zone ${s.az}${tagSpec(s.name)}`);
  }
  for (const c of plan.connections) {
    if (c.kind === "igw") lines.push(`rivan ec2 create-internet-gateway${tagSpec(c.name)}\nrivan ec2 attach-internet-gateway --vpc-id $VPC_ID --internet-gateway-id $IGW_ID`);
    if (c.kind === "nat") lines.push(`rivan ec2 allocate-address --domain vpc\nrivan ec2 create-nat-gateway ${c.subnetKey ? `--subnet-id $SUBNET_${c.subnetKey.toUpperCase()}` : "--vpc-id $VPC_ID --availability-mode regional"} --allocation-id $EIP_ID${tagSpec(c.name)}`);
    if (c.kind === "vpce") lines.push(`rivan ec2 create-vpc-endpoint --vpc-id $VPC_ID --service-name com.rivan.${region}.s3 --vpc-endpoint-type Gateway${tagSpec(c.name)}`);
  }
  for (const rt of plan.routeTables.filter((r) => !r.main)) {
    lines.push(`rivan ec2 create-route-table --vpc-id $VPC_ID${tagSpec(rt.name)}`);
  }
  if (input.mode === "vpc-and-more") {
    lines.push(
      `rivan ec2 modify-vpc-attribute --vpc-id $VPC_ID --enable-dns-hostnames ${input.dnsHostnames}`,
      `rivan ec2 modify-vpc-attribute --vpc-id $VPC_ID --enable-dns-support ${input.dnsResolution}`,
    );
  }
  return lines.join("\n\n");
}
