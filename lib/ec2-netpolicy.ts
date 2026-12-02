/**
 * VPC traffic rules for one EC2 instance container (or one RDS database on a VPC network):
 * the subnet's route table, its network ACL, the security groups and any Network Firewall
 * the route table sends traffic through, flattened into plain CIDR rules that ec2-agent turns
 * into iptables rules (see ec2-agent/index.js, networkScript).
 *
 * Pure (no database access): the caller passes lookups for VPC resources, so this is shared
 * by the runtime and the tests.
 */

import { contains, formatCidr, overlaps, parseCidr } from "./cidr";

export type NetProto = "all" | "tcp" | "udp" | "icmp";
/** One rule. NACL rules allow or deny (first match wins); security group rules only allow. */
export type NetRule = { proto: NetProto; from: number; to: number; cidr: string; allow: boolean };
/**
 * A non-local route: `out` = new connections to it leave the VPC, `in` = connections from it
 * are accepted. `via` is the target (igw-, nat-, pcx-, tgw- or a firewall's vpce- endpoint).
 */
export type NetRoute = { cidr: string; out: boolean; in: boolean; via: string };

/** A Network Firewall rule: addresses are CIDRs, "!CIDR" or null (any); ports are ranges or null. */
export type FwRule = {
  proto: NetProto;
  src: string | null;
  dst: string | null;
  srcPorts: [number, number] | null;
  dstPorts: [number, number] | null;
  action: "pass" | "drop" | "reject" | "forward";
};

/** A firewall that some of the instance's routes go through (its policy, compiled). */
export type NetFirewall = {
  id: string;
  /** Route destinations sent through the firewall's endpoint. */
  cidrs: string[];
  /** Stateless rules in priority order; then the stateless default action. */
  stateless: FwRule[];
  statelessDefault: "pass" | "drop" | "forward";
  /** Stateful rules (new connections), in evaluation order; then the stateful default action. */
  stateful: FwRule[];
  statefulDefault: "pass" | "drop";
  /** Domain list rule groups (HTTP host / TLS SNI). */
  domains: { deny: string[]; allow: string[] | null };
};

export type NetPolicy = {
  vpcId: string;
  vpcCidrs: string[];
  subnetCidr: string;
  privateIp: string;
  /** Non-local IPv4 routes of the subnet's route table, longest prefix first. */
  routes: NetRoute[];
  /** The AWS API endpoints (S3, IAM, STS, EKS on the Rivan VM): internet route or an S3 gateway endpoint. */
  awsApi: boolean;
  naclIn: NetRule[];
  naclOut: NetRule[];
  sgIn: NetRule[];
  sgOut: NetRule[];
  /** Network Firewalls on the instance's routes. */
  firewalls: NetFirewall[];
  /** Other live instances and databases in the VPC, for /etc/hosts (name -> private IP). */
  peers: { ip: string; names: string[] }[];
  /** IDs used, for messages on the Connect page. */
  routeTableId: string | null;
  networkAclId: string | null;
};

export type NetResource = { id: string; type: string; state: string; vpcId: string | null; data: Record<string, unknown> };
export type NetLookup = (id: string) => NetResource | null;
/** All resources of a type in the instance's Region (attachments, firewalls…). */
export type NetFind = (type: string) => NetResource[];

export type NetInstance = {
  id: string;
  state: string;
  vpcId: string;
  subnetId: string;
  privateIp: string;
  privateDns: string;
  publicIp: string | null;
  securityGroups: { id: string }[];
  /** Host names other instances use for it (default: private DNS name, short name, instance ID). */
  names?: string[];
};

const MAX_SG_RULES = 300;
const MAX_FW_RULES = 300;
const MAX_FIREWALLS = 4;
const LIVE = ["pending", "running"];

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

function normCidr(text: string): string | null {
  const c = parseCidr(text);
  if (!c) return null;
  // Use the network address, as AWS does when a rule is saved with host bits set.
  const mask = c.prefix === 0 ? 0 : (0xffffffff << (32 - c.prefix)) >>> 0;
  return formatCidr({ base: (c.base & mask) >>> 0, prefix: c.prefix });
}

function proto(raw: unknown): NetProto | null {
  const p = str(raw).trim().toLowerCase();
  if (p === "all" || p === "-1" || p === "") return "all";
  if (p === "tcp" || p === "6") return "tcp";
  if (p === "udp" || p === "17") return "udp";
  if (p === "icmp" || p === "1") return "icmp";
  return null; // other protocols (e.g. ICMPv6) don't apply to these IPv4 containers
}

function ports(raw: unknown, p: NetProto): [number, number] | null {
  if (p === "all" || p === "icmp") return [0, 65535];
  const s = str(raw).trim();
  if (!s || /^all$/i.test(s)) return [0, 65535];
  const m = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(s);
  if (!m) return null;
  const a = Number(m[1]);
  const b = m[2] ? Number(m[2]) : a;
  if (a > 65535 || b > 65535 || a > b) return null;
  return [a, b];
}

/** CIDRs a rule's peer stands for: a CIDR, a prefix list's entries, or a security group's members. */
function peerCidrs(peer: string, lookup: NetLookup, sgMembers: (sgId: string) => string[]): string[] {
  if (peer.startsWith("sg-")) return sgMembers(peer).map((ip) => `${ip}/32`);
  if (peer.startsWith("pl-")) {
    const pl = lookup(peer.split(" ")[0]);
    const entries = Array.isArray(pl?.data.entries) ? (pl.data.entries as { cidr?: unknown }[]) : [];
    return entries.map((e) => normCidr(str(e.cidr))).filter((c): c is string => !!c);
  }
  const c = normCidr(peer);
  return c ? [c] : []; // IPv6 peers (::/0) don't apply to the IPv4-only containers
}

type RawRule = Record<string, unknown>;
const rulesOf = (v: unknown): RawRule[] => (Array.isArray(v) ? (v as RawRule[]).filter((r) => r && typeof r === "object") : []);
const peerOf = (r: RawRule) => str(r.peer ?? r.source ?? r.destination).trim();

export function naclRules(raw: unknown): NetRule[] {
  const numbered = rulesOf(raw)
    .filter((r) => r.rule !== "*" && Number.isInteger(Number(r.rule)))
    .sort((a, b) => Number(a.rule) - Number(b.rule));
  const out: NetRule[] = [];
  for (const r of numbered) {
    const p = proto(r.protocol);
    const range = p && ports(r.port, p);
    const cidr = normCidr(peerOf(r));
    if (!p || !range || !cidr) continue;
    out.push({ proto: p, from: range[0], to: range[1], cidr, allow: str(r.action).toLowerCase() !== "deny" });
  }
  return out;
}

function sgRules(raw: unknown, lookup: NetLookup, sgMembers: (sgId: string) => string[]): NetRule[] {
  const out: NetRule[] = [];
  for (const r of rulesOf(raw)) {
    const p = proto(r.protocol);
    const range = p && ports(r.port, p);
    if (!p || !range) continue;
    for (const cidr of peerCidrs(peerOf(r), lookup, sgMembers)) out.push({ proto: p, from: range[0], to: range[1], cidr, allow: true });
  }
  return out;
}

const dedupe = (rules: NetRule[]) => {
  const seen = new Set<string>();
  return rules.filter((r) => {
    const k = `${r.proto}|${r.from}|${r.to}|${r.cidr}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

type Route = { destination?: unknown; target?: unknown; state?: unknown };

const igwWorks = (igw: NetResource | null, vpcId: string | null) => !!igw && igw.type === "igw" && igw.state === "attached" && igw.vpcId === vpcId;

// ---------------- Network Firewall ----------------

/** "443", "1024:65535" or "ANY" (null). */
function fwPorts(spec: unknown): [number, number] | null | undefined {
  const s = str(spec).trim();
  if (!s || /^any$/i.test(s)) return null;
  const m = /^(\d{1,5})(?::(\d{1,5}))?$/.exec(s);
  if (!m) return undefined;
  const a = Number(m[1]);
  const b = m[2] ? Number(m[2]) : a;
  return a <= b && b <= 65535 ? [a, b] : undefined;
}

/** Stateful rule protocols: application protocols are matched as their transport. */
function fwProto(raw: unknown): NetProto | null {
  const p = str(raw).toUpperCase();
  if (p === "IP" || p === "ALL") return "all";
  if (p === "UDP" || p === "DNS") return "udp";
  if (p === "ICMP") return "icmp";
  if (["TCP", "HTTP", "TLS", "SSH", "FTP", "SMTP"].includes(p)) return "tcp";
  return null;
}

/** Addresses: CIDR, ANY, $HOME_NET (the VPC), $EXTERNAL_NET (outside it), or "!" + one of those. */
function fwAddrs(raw: unknown, home: string[]): (string | null)[] | undefined {
  let s = str(raw).trim();
  if (!s || /^any$/i.test(s)) return [null];
  const neg = s.startsWith("!");
  if (neg) s = s.slice(1);
  if (s === "$HOME_NET") return neg ? [`!${home[0]}`] : home;
  if (s === "$EXTERNAL_NET") return neg ? home : [`!${home[0]}`];
  const c = normCidr(s);
  if (!c) return undefined;
  if (c === "0.0.0.0/0") return neg ? undefined : [null];
  return [neg ? `!${c}` : c];
}

function fwRules(base: { proto: NetProto | null; src: unknown; dst: unknown; sp: unknown; dp: unknown; action: FwRule["action"] }, home: string[]): FwRule[] {
  const srcs = fwAddrs(base.src, home);
  const dsts = fwAddrs(base.dst, home);
  const sp = fwPorts(base.sp);
  const dp = fwPorts(base.dp);
  if (!base.proto || !srcs || !dsts || sp === undefined || dp === undefined) return [];
  // Ports need a transport protocol: "ALL ... 443" means TCP or UDP port 443.
  const protos: NetProto[] = base.proto === "all" && (sp || dp) ? ["tcp", "udp"] : [base.proto];
  const out: FwRule[] = [];
  for (const p of protos)
    for (const src of srcs)
      for (const dst of dsts)
        out.push({ proto: p, src, dst, srcPorts: p === "icmp" ? null : sp, dstPorts: p === "icmp" ? null : dp, action: base.action });
  return out;
}

/** Compile a firewall's policy (its stateless and stateful rule groups) for the instance's VPC. */
export function compileFirewall(fw: NetResource, cidrs: string[], home: string[], lookup: NetLookup): NetFirewall {
  const policy = lookup(str(fw.data.policyId));
  const p = policy?.data ?? {};
  const groups = (ids: unknown) => (Array.isArray(ids) ? ids : []).map((id) => lookup(str(id))).filter((g): g is NetResource => !!g);

  const stateless: (FwRule & { prio: number })[] = [];
  for (const g of groups(p.statelessRuleGroupIds)) {
    for (const r of rulesOf(g.data.parsed)) {
      const action = str(r.action).toLowerCase();
      if (!["pass", "drop", "forward"].includes(action)) continue;
      const prio = Number(r.priority) || 65535;
      for (const x of fwRules({ proto: proto(str(r.protocol) === "ALL" ? "all" : r.protocol), src: r.source, dst: r.destination, sp: r.sourcePort, dp: r.destinationPort, action: action as FwRule["action"] }, home))
        stateless.push({ ...x, prio });
    }
  }
  stateless.sort((a, b) => a.prio - b.prio);

  const strict = str(p.ruleOrder || "strict") === "strict";
  const stateful: FwRule[] = [];
  const deny: string[] = [];
  let allow: string[] | null = null;
  for (const g of groups(p.statefulRuleGroupIds)) {
    if (g.data.format === "domain-list") {
      const names = (Array.isArray(g.data.domains) ? g.data.domains : []).map((d) => str(d).toLowerCase().replace(/^\./, "")).filter((d) => /^[a-z0-9.-]{1,253}$/.test(d));
      if (g.data.domainAction === "ALLOWLIST") allow = [...(allow ?? []), ...names];
      else deny.push(...names);
      continue;
    }
    if (g.data.format !== "standard") continue; // Suricata rule strings aren't enforced
    for (const r of rulesOf(g.data.parsed)) {
      const a = str(r.action).toLowerCase();
      if (a === "alert" || !["pass", "drop", "reject"].includes(a)) continue;
      const base = { proto: fwProto(r.protocol), sp: r.sourcePort, dp: r.destinationPort, action: a as FwRule["action"] };
      stateful.push(...fwRules({ ...base, src: r.source, dst: r.destination }, home));
      if (r.direction === "<>") stateful.push(...fwRules({ ...base, src: r.destination, dst: r.source, sp: r.destinationPort, dp: r.sourcePort }, home));
    }
  }
  // Action order: all pass rules first, then drop and reject.
  if (!strict) stateful.sort((a, b) => Number(a.action !== "pass") - Number(b.action !== "pass"));
  const sd = str(p.statefulDefault || "drop-established");
  const statelessDefault = (["pass", "drop", "forward"].includes(str(p.statelessDefault)) ? str(p.statelessDefault) : "forward") as NetFirewall["statelessDefault"];
  return {
    id: fw.id,
    cidrs,
    stateless: stateless.slice(0, MAX_FW_RULES).map(({ prio, ...r }) => { void prio; return r; }),
    statelessDefault,
    stateful: stateful.slice(0, MAX_FW_RULES),
    // Strict order ends with the default action; action order passes what no rule matched.
    statefulDefault: strict && (sd === "drop-established" || sd === "drop-strict") ? "drop" : "pass",
    domains: { deny: [...new Set(deny)].slice(0, 100), allow: allow ? [...new Set(allow as string[])].slice(0, 100) : null },
  };
}

/**
 * Build the policy for one instance. `instances` are the account's instances (and databases)
 * in the Region, for security group references and /etc/hosts; `find` lists Region resources
 * by type (transit gateway attachments, firewalls). Returns null when the VPC or subnet is gone.
 */
export function buildNetPolicy(instance: NetInstance, instances: NetInstance[], lookup: NetLookup, find: NetFind = () => []): NetPolicy | null {
  const vpc = lookup(instance.vpcId);
  const subnet = lookup(instance.subnetId);
  if (!vpc || !subnet) return null;
  const vpcCidrs = [str(vpc.data.cidr), ...(Array.isArray(vpc.data.secondaryCidrs) ? (vpc.data.secondaryCidrs as unknown[]).map(str) : [])]
    .map(normCidr)
    .filter((c): c is string => !!c);
  const subnetCidr = normCidr(str(subnet.data.cidr));
  if (!vpcCidrs.length || !subnetCidr) return null;

  const routeTableOf = (subnetId: string) => {
    const s = lookup(subnetId);
    const v = s?.vpcId ? lookup(s.vpcId) : null;
    return lookup(str(s?.data.routeTableId) || str(v?.data.mainRouteTableId));
  };
  const rt = routeTableOf(instance.subnetId);
  const naclId = str(subnet.data.networkAclId) || str(vpc.data.mainNetworkAclId);
  const nacl = naclId ? lookup(naclId) : null;

  const live = instances.filter((i) => LIVE.includes(i.state));
  // Security groups can be referenced across peered VPCs, so members come from the whole Region.
  const sgMembers = (sgId: string) => live.filter((i) => i.securityGroups.some((g) => g.id === sgId)).map((i) => i.privateIp);

  const publicIp = !!instance.publicIp;
  const natWorks = (nat: NetResource): boolean => {
    if (nat.state !== "available" || nat.data.connectivity === "private") return false;
    const routes = (routeTableOf(str(nat.data.subnetId))?.data.routes ?? []) as Route[];
    return routes.some((r) => str(r.destination) === "0.0.0.0/0" && igwWorks(lookup(str(r.target)), nat.vpcId));
  };
  /** Firewall (and the subnet its endpoint is in) for a vpce- route target. */
  const firewallOf = (endpointId: string): { fw: NetResource; subnetId: string } | null => {
    for (const fw of find("firewall")) {
      const ep = (Array.isArray(fw.data.endpoints) ? (fw.data.endpoints as { endpointId?: unknown; subnetId?: unknown }[]) : []).find((e) => str(e.endpointId) === endpointId);
      if (ep && fw.vpcId === instance.vpcId) return { fw, subnetId: str(ep.subnetId) };
    }
    const assoc = find("vpc-endpoint-association").find((a) => str(a.data.endpointId) === endpointId && a.vpcId === instance.vpcId);
    const fw = assoc ? lookup(str(assoc.data.firewallId)) : null;
    return fw && assoc ? { fw, subnetId: str(assoc.data.subnetId) } : null;
  };
  /** Where a route's target takes traffic: [out, in]. */
  const reach = (target: string, cidr: string, depth = 0): [boolean, boolean] => {
    const t = lookup(target);
    if (target.startsWith("igw-")) return igwWorks(t, instance.vpcId) ? [publicIp, publicIp] : [false, false];
    if (target.startsWith("nat-")) return t?.type === "nat" && t.vpcId === instance.vpcId && natWorks(t) ? [true, false] : [false, false];
    if (target.startsWith("pcx-")) {
      const ok = t?.type === "pcx" && t.state === "active" && (t.vpcId === instance.vpcId || str(t.data.peerVpcId) === instance.vpcId);
      return [ok, ok];
    }
    if (target.startsWith("tgw-") && !target.startsWith("tgw-attach")) {
      const ok = t?.type === "tgw" && t.state === "available" &&
        find("tgw-attachment").some((a) => str(a.data.tgwId) === target && a.vpcId === instance.vpcId && a.state === "available");
      return [ok, ok];
    }
    if (target.startsWith("vpce-") && depth === 0) {
      // Through a Network Firewall endpoint: on from the firewall subnet's own route.
      const f = firewallOf(target);
      if (!f || !["ready", "available"].includes(f.fw.state)) return [false, false];
      const fwRoutes = (routeTableOf(f.subnetId)?.data.routes ?? []) as Route[];
      const next = fwRoutes.find((r) => normCidr(str(r.destination)) === cidr) ?? fwRoutes.find((r) => str(r.destination) === "0.0.0.0/0");
      return next && str(next.state) !== "blackhole" ? reach(str(next.target), cidr, 1) : [false, false];
    }
    return [false, false];
  };

  // ---- routes ----
  const routes: NetRoute[] = [];
  const fwRoutes = new Map<string, { fw: NetResource; cidrs: string[] }>();
  let s3Endpoint = false;
  for (const r of (rt?.data.routes ?? []) as Route[]) {
    const dest = str(r.destination);
    const target = str(r.target);
    if (target === "local") continue;
    if (dest.startsWith("pl-")) {
      const ep = lookup(target);
      if (ep?.type === "endpoint" && ep.state === "available" && /\.s3$/.test(str(ep.data.serviceName))) s3Endpoint = true;
      continue;
    }
    const cidr = normCidr(dest);
    if (!cidr) continue;
    const [out, inbound] = str(r.state) === "blackhole" ? [false, false] : reach(target, cidr);
    routes.push({ cidr, out, in: inbound, via: target });
    if ((out || inbound) && target.startsWith("vpce-")) {
      const f = firewallOf(target)!;
      const entry = fwRoutes.get(f.fw.id) ?? { fw: f.fw, cidrs: [] };
      entry.cidrs.push(cidr);
      fwRoutes.set(f.fw.id, entry);
    }
  }
  routes.sort((a, b) => Number(b.cidr.split("/")[1]) - Number(a.cidr.split("/")[1]));
  const internet = routes.find((r) => r.cidr === "0.0.0.0/0");

  // ---- security groups ----
  const groups = instance.securityGroups.map((g) => lookup(g.id)).filter((g): g is NetResource => !!g);
  const sgIn = dedupe(groups.flatMap((g) => sgRules(g.data.inbound, lookup, sgMembers))).slice(0, MAX_SG_RULES);
  const sgOut = dedupe(groups.flatMap((g) => sgRules(g.data.outbound, lookup, sgMembers))).slice(0, MAX_SG_RULES);

  // ---- peers (/etc/hosts): this VPC's live instances and databases ----
  const peers = live
    .filter((i) => i.vpcId === instance.vpcId && i.id !== instance.id && i.privateIp && i.privateDns)
    .map((i) => ({ ip: i.privateIp, names: (i.names ?? [i.privateDns, i.privateDns.split(".")[0], i.id]).slice(0, 3) }));

  return {
    vpcId: instance.vpcId,
    vpcCidrs,
    subnetCidr,
    privateIp: instance.privateIp,
    routes,
    awsApi: s3Endpoint || !!internet?.out,
    naclIn: nacl ? naclRules(nacl.data.inbound) : [],
    naclOut: nacl ? naclRules(nacl.data.outbound) : [],
    sgIn,
    sgOut,
    firewalls: [...fwRoutes.values()].slice(0, MAX_FIREWALLS).map((f) => compileFirewall(f.fw, f.cidrs, vpcCidrs, lookup)),
    peers,
    routeTableId: rt?.id ?? null,
    networkAclId: nacl?.id ?? null,
  };
}

/** First NACL rule matching (protocol, port, peer CIDR); NACLs end with an implicit deny. */
export function naclAllows(rules: NetRule[], p: "tcp" | "udp", port: number, peer = "0.0.0.0/0"): boolean {
  const target = parseCidr(peer)!;
  for (const r of rules) {
    if (r.proto !== "all" && r.proto !== p) continue;
    if (port < r.from || port > r.to) continue;
    if (!contains(parseCidr(r.cidr)!, target)) continue;
    return r.allow;
  }
  return false;
}

/**
 * Why SSH from outside the VPC won't work, for the Connect page (empty = nothing blocks it
 * at the route table or network ACL; security groups are covered by the published ports).
 */
export function sshBlockers(policy: NetPolicy, port = 22): string[] {
  const out: string[] = [];
  const internet = policy.routes.find((r) => r.cidr === "0.0.0.0/0");
  if (!internet?.in) {
    out.push(
      internet?.via.startsWith("igw-")
        ? `Route table ${policy.routeTableId} sends 0.0.0.0/0 to ${internet.via}, which isn't attached to this VPC (or the instance has no public IPv4 address).`
        : internet
        ? `Route table ${policy.routeTableId} sends 0.0.0.0/0 to ${internet.via}, not to an attached internet gateway, so connections from outside the VPC are dropped.`
        : `Route table ${policy.routeTableId ?? "(none)"} has no 0.0.0.0/0 route to an internet gateway, so connections from outside the VPC are dropped.`,
    );
  }
  if (policy.networkAclId && !naclAllows(policy.naclIn, "tcp", port))
    out.push(`Network ACL ${policy.networkAclId} doesn't allow inbound TCP ${port} from 0.0.0.0/0.`);
  if (policy.networkAclId && !naclAllows(policy.naclOut, "tcp", 50000))
    out.push(`Network ACL ${policy.networkAclId} doesn't allow outbound TCP 1024-65535 to 0.0.0.0/0, so replies (to the client's ephemeral port) are dropped. NACLs are stateless.`);
  return out;
}

// ---------------- Routers (peering connections and transit gateways) ----------------

/** A router container joining VPC networks: forward[] decides what it passes (first match). */
export type NetRouter = {
  id: string;
  legs: { vpcId: string; cidrs: string[] }[];
  forward: { src: string; dst: string; allow: boolean }[];
};

const vpcCidrsOf = (vpc: NetResource | null) =>
  vpc ? [str(vpc.data.cidr), ...(Array.isArray(vpc.data.secondaryCidrs) ? (vpc.data.secondaryCidrs as unknown[]).map(str) : [])].map(normCidr).filter((c): c is string => !!c) : [];

/** Overlap of two CIDRs (the smaller one), or null. */
function intersect(a: string, b: string): string | null {
  const x = parseCidr(a)!;
  const y = parseCidr(b)!;
  if (!overlaps(x, y)) return null;
  return x.prefix >= y.prefix ? a : b;
}

/**
 * Routers for the Region: one per active peering connection (forwards between the two VPCs;
 * each side's route table decides whether its instances use it) and one per transit gateway
 * with VPC attachments (forwards by the transit gateway route table associated with the
 * attachment the packet comes from, longest prefix first; blackhole routes drop).
 */
export function buildRouters(lookup: NetLookup, find: NetFind): NetRouter[] {
  const out: NetRouter[] = [];
  for (const pcx of find("pcx")) {
    if (pcx.state !== "active" || !pcx.vpcId) continue;
    const a = vpcCidrsOf(lookup(pcx.vpcId));
    const b = vpcCidrsOf(lookup(str(pcx.data.peerVpcId)));
    if (!a.length || !b.length) continue;
    const forward = [...a.flatMap((x) => b.map((y) => ({ src: x, dst: y, allow: true }))), ...b.flatMap((y) => a.map((x) => ({ src: y, dst: x, allow: true })))];
    out.push({ id: pcx.id, legs: [{ vpcId: pcx.vpcId, cidrs: a }, { vpcId: str(pcx.data.peerVpcId), cidrs: b }], forward });
  }
  const attachments = find("tgw-attachment").filter((a) => a.state === "available" && a.data.attachmentType === "vpc" && a.vpcId);
  const tables = find("tgw-route-table");
  for (const tgw of find("tgw")) {
    if (tgw.state !== "available") continue;
    const mine = attachments.filter((a) => str(a.data.tgwId) === tgw.id);
    if (mine.length < 2) continue;
    const cidrsOf = new Map(mine.map((a) => [a.id, vpcCidrsOf(lookup(a.vpcId!))]));
    const forward: NetRouter["forward"] = [];
    for (const from of mine) {
      const table = tables.find((t) => str(t.data.tgwId) === tgw.id && (Array.isArray(t.data.attachmentIds) ? (t.data.attachmentIds as unknown[]) : []).includes(from.id));
      if (!table) continue;
      type TgwRoute = { destination?: unknown; attachmentId?: unknown; blackhole?: unknown };
      const statics = (Array.isArray(table.data.routes) ? (table.data.routes as TgwRoute[]) : []).map((r) => ({ ...r, static: true }));
      const propagated = (Array.isArray(table.data.propagated) ? (table.data.propagated as TgwRoute[]) : []).map((r) => ({ ...r, static: false }));
      // Static routes win over propagated ones for the same destination.
      const routes = [...statics, ...propagated.filter((p) => !statics.some((s) => normCidr(str(s.destination)) === normCidr(str(p.destination))))]
        .map((r) => ({ ...r, cidr: normCidr(str(r.destination)) }))
        .filter((r): r is typeof r & { cidr: string } => !!r.cidr)
        .sort((x, y) => Number(y.cidr.split("/")[1]) - Number(x.cidr.split("/")[1]));
      for (const src of cidrsOf.get(from.id) ?? []) {
        for (const r of routes) {
          const to = str(r.attachmentId);
          if (r.blackhole || !cidrsOf.has(to)) {
            forward.push({ src, dst: r.cidr, allow: false });
            continue;
          }
          if (to === from.id) continue;
          // Only the part of the destination inside the target VPC is reachable through it.
          for (const c of cidrsOf.get(to)!) {
            const dst = intersect(r.cidr, c);
            if (dst) forward.push({ src, dst, allow: true });
          }
          forward.push({ src, dst: r.cidr, allow: false });
        }
      }
    }
    out.push({ id: tgw.id, legs: mine.map((a) => ({ vpcId: a.vpcId!, cidrs: cidrsOf.get(a.id)! })), forward: forward.slice(0, 400) });
  }
  return out;
}
