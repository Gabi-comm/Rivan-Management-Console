// Rivan EC2 agent
//
// Rivan Console ──HTTP + 60-second JWT──> this service ──Docker API──> rivanec2-<id> containers
//
// Every Linux EC2 instance is a container with sshd, running the AMI's image (see images/).
// Instances of one VPC share the Docker network rivan-ec2-<vpc-id> (a /24 from EC2_NETWORK_POOL).
// Each instance also holds its VPC private IP (10.0.1.25) on eth0, so instances talk over their
// real VPC addresses, and the agent keeps VPC rules in force inside every instance with iptables:
// the subnet's route table (which destinations leave the VPC, through an IGW or a NAT gateway),
// its network ACL (stateless, numbered rules) and the instance's security groups (stateful).
// The account's RivanShell joins the VPC networks and reaches instances by private DNS name.
// Instances with a public IPv4 address also get a VM port in 22000-23999 for each inbound TCP
// port their security groups allow; the rules above still decide who gets through.
//
// The agent also runs the rest of the VPC data plane:
//  • RDS databases (rivandb-<id>, run by rds-agent) join their VPC network with a private IP
//    from their subnet, and get the same rules (security groups, NACL) in their network
//    namespace, applied from a short-lived helper container.
//  • Each active peering connection and each transit gateway with VPC attachments is a small
//    router container (rivanrtr-<id>) on the VPC networks it joins. It forwards only what the
//    peering or the transit gateway route tables allow; the instances' route tables decide
//    which traffic is sent to it.
//  • Network Firewall rules are applied inside each instance, on the routes that go through a
//    firewall endpoint.
//
// The agent also serves the instance metadata service (IMDS) on :4301 of every VPC network.
// Containers reach it at http://169.254.169.254 (NAT set up at boot). Callers are identified by
// their source address, which instances can't spoof: NET_ADMIN and NET_RAW are dropped from
// their capability bounding set after boot (so neither can they change the VPC rules). Rules are
// applied with `docker exec` as root, which keeps the container's NET_ADMIN. Role credentials
// come from the web app.
//
// Security notes:
//  • This service mounts /var/run/docker.sock (root-equivalent on the VM). Nginx never routes
//    to it, and every API request needs a token signed with SESSION_SECRET (audience "ec2-agent").
//  • Images, options and limits are fixed here. User input is limited to strictly validated
//    identifiers, a public key, ports and base64 user data.

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import Docker from "dockerode";
import { SignJWT, jwtVerify } from "jose";

const PORT = Number(process.env.PORT || 4300);
const IMDS_PORT = Number(process.env.IMDS_PORT || 4301);
const DATA_DIR = process.env.DATA_DIR || "/data";
const NETWORK_PREFIX = "rivan-ec2-";
/** Docker subnets for VPC networks: one /24 each, out of the way of VPC and LAN ranges. */
const NETWORK_POOL = process.env.EC2_NETWORK_POOL || "100.64.0.0/16";
const [PORT_MIN, PORT_MAX] = (process.env.EC2_PUBLIC_PORTS || "22000-23999").split("-").map(Number);
const MAX_CPUS = Number(process.env.EC2_MAX_CPUS || 1);
const MAX_MB = Number(process.env.EC2_MAX_MB || 1024);
const MAX_INSTANCES = Number(process.env.EC2_MAX_INSTANCES_TOTAL || 30);
const WEB_URL = (process.env.EC2_WEB_URL || "http://web:3000").replace(/\/$/, "");
/** Endpoints the AWS CLI inside instances uses (nginx :9000 on the Docker host). */
const AWS_HOSTS = ["s3.rivan.internal", "eks.rivan.internal", "iam.rivan.internal", "sts.rivan.internal"];
const AWS_ENV = [
  "AWS_ENDPOINT_URL_S3=http://s3.rivan.internal:9000",
  "AWS_ENDPOINT_URL_S3_CONTROL=http://s3.rivan.internal:9000",
  "AWS_ENDPOINT_URL_EKS=http://eks.rivan.internal:9000",
  "AWS_ENDPOINT_URL_IAM=http://iam.rivan.internal:9000",
  "AWS_ENDPOINT_URL_STS=http://sts.rivan.internal:9000",
];

export const IMAGES = {
  "rivan-linux": "rivan/ec2:rivan-linux",
  "ubuntu-24.04": "rivan/ec2:ubuntu-24.04",
  "ubuntu-22.04": "rivan/ec2:ubuntu-22.04",
  "debian-12": "rivan/ec2:debian-12",
  "rhel-9": "rivan/ec2:rhel-9",
};

const secretValue = process.env.SESSION_SECRET;
const secret = new TextEncoder().encode(secretValue || "");
const docker = new Docker({ socketPath: "/var/run/docker.sock" });
const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------------- Validation ----------------

const ID = /^i-[0-9a-f]{17}$/;
const VOLUME = /^vol-[0-9a-f]{17}$/;
const ACCOUNT = /^\d{12}$/;
const USER = /^[a-z_][a-z0-9_-]{0,31}$/;
const PUBKEY = /^(ssh-rsa|ssh-ed25519|ecdsa-sha2-nistp256) [A-Za-z0-9+/=]{20,2000}( [\x20-\x7e]{0,200})?$/;
const HOSTNAME = /^ip-\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}$/;
const DNS = /^[a-z0-9.-]{1,253}$/;
const BASE64 = /^[A-Za-z0-9+/=]*$/;
const META_TEXT = /^[\x20-\x7e]{0,512}$/;

export class BadRequest extends Error {}

const VPC = /^vpc-[0-9a-f]{8,17}$/;
const RESOURCE_ID = /^[a-z]{2,5}-[0-9a-f]{8,17}$/;

function ipNum(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip));
  if (!m || m.slice(1).some((o) => Number(o) > 255)) return null;
  return m.slice(1).reduce((n, o) => n * 256 + Number(o), 0);
}
const isIp = (v) => typeof v === "string" && ipNum(v) !== null;
function isCidr(v) {
  if (typeof v !== "string") return false;
  const [ip, len, extra] = v.split("/");
  return extra === undefined && isIp(ip) && /^\d{1,2}$/.test(len ?? "") && Number(len) <= 32;
}
const PROTOS = ["all", "tcp", "udp", "icmp"];
const DOMAIN = /^[a-z0-9.-]{1,253}$/;
const ROUTER = /^(pcx|tgw)-[0-9a-f]{8,17}$/;
const DB = /^db-[0-9a-f]{17}$/;
const isRange = (r) => r === null || (Array.isArray(r) && r.length === 2 && r.every((n) => Number.isInteger(n) && n >= 0 && n <= 65535) && r[0] <= r[1]);
const isAddr = (a) => a === null || (typeof a === "string" && isCidr(a.replace(/^!/, "")));
function checkFirewalls(list) {
  if (list === undefined) return;
  if (!Array.isArray(list) || list.length > 4) throw new BadRequest("bad firewalls");
  for (const f of list) {
    if (!f || !RESOURCE_ID.test(f.id ?? "") || !Array.isArray(f.cidrs) || !f.cidrs.length || f.cidrs.length > 20 || !f.cidrs.every(isCidr)) throw new BadRequest("bad firewall");
    if (!["pass", "drop", "forward"].includes(f.statelessDefault) || !["pass", "drop"].includes(f.statefulDefault)) throw new BadRequest("bad firewall");
    for (const [rules, actions] of [[f.stateless, ["pass", "drop", "forward"]], [f.stateful, ["pass", "drop", "reject"]]]) {
      if (!Array.isArray(rules) || rules.length > 300) throw new BadRequest("bad firewall rules");
      for (const r of rules)
        if (!r || !PROTOS.includes(r.proto) || !isAddr(r.src) || !isAddr(r.dst) || !isRange(r.srcPorts) || !isRange(r.dstPorts) || !actions.includes(r.action)) throw new BadRequest("bad firewall rules");
    }
    const d = f.domains;
    if (!d || !Array.isArray(d.deny) || d.deny.length > 100 || !d.deny.every((x) => DOMAIN.test(x))) throw new BadRequest("bad firewall domains");
    if (d.allow !== null && (!Array.isArray(d.allow) || d.allow.length > 100 || !d.allow.every((x) => DOMAIN.test(x)))) throw new BadRequest("bad firewall domains");
  }
}
function checkRules(list, max, what) {
  if (!Array.isArray(list) || list.length > max) throw new BadRequest(`bad ${what}`);
  for (const r of list) {
    if (!r || !PROTOS.includes(r.proto) || !isCidr(r.cidr) || typeof r.allow !== "boolean") throw new BadRequest(`bad ${what}`);
    if (![r.from, r.to].every((n) => Number.isInteger(n) && n >= 0 && n <= 65535) || r.from > r.to) throw new BadRequest(`bad ${what}`);
  }
}

/** The VPC rules for one instance (built by the console from route tables, NACLs and SGs). */
export function checkNetwork(n) {
  if (!n || typeof n !== "object") throw new BadRequest("bad network");
  if (!VPC.test(n.vpcId ?? "")) throw new BadRequest("bad vpc id");
  if (!Array.isArray(n.vpcCidrs) || !n.vpcCidrs.length || n.vpcCidrs.length > 5 || !n.vpcCidrs.every(isCidr)) throw new BadRequest("bad vpc cidrs");
  if (!isCidr(n.subnetCidr) || !isIp(n.privateIp)) throw new BadRequest("bad subnet");
  if (!Array.isArray(n.routes) || n.routes.length > 50) throw new BadRequest("bad routes");
  for (const r of n.routes)
    if (!r || !isCidr(r.cidr) || typeof r.out !== "boolean" || typeof r.in !== "boolean" || !(r.via === "" || RESOURCE_ID.test(r.via ?? ""))) throw new BadRequest("bad routes");
  if (typeof n.awsApi !== "boolean") throw new BadRequest("bad network");
  checkRules(n.naclIn, 100, "network acl");
  checkRules(n.naclOut, 100, "network acl");
  checkRules(n.sgIn, 300, "security group rules");
  checkRules(n.sgOut, 300, "security group rules");
  checkFirewalls(n.firewalls);
  if (!Array.isArray(n.peers) || n.peers.length > 250) throw new BadRequest("bad peers");
  for (const p of n.peers)
    if (!p || !isIp(p.ip) || !Array.isArray(p.names) || p.names.length > 3 || !p.names.every((x) => typeof x === "string" && /^[a-z0-9][a-z0-9.-]{0,252}$/.test(x))) throw new BadRequest("bad peers");
}

/** A peering connection or transit gateway router: the VPCs it joins and what it forwards. */
export function checkRouter(r) {
  if (!r || typeof r !== "object" || !ROUTER.test(r.id ?? "") || !ACCOUNT.test(r.accountId ?? "")) throw new BadRequest("bad router");
  if (!Array.isArray(r.legs) || r.legs.length < 2 || r.legs.length > 20) throw new BadRequest("bad router legs");
  for (const l of r.legs) if (!l || !VPC.test(l.vpcId ?? "") || !Array.isArray(l.cidrs) || !l.cidrs.length || l.cidrs.length > 5 || !l.cidrs.every(isCidr)) throw new BadRequest("bad router legs");
  if (new Set(r.legs.map((l) => l.vpcId)).size !== r.legs.length) throw new BadRequest("bad router legs");
  if (!Array.isArray(r.forward) || r.forward.length > 400) throw new BadRequest("bad router rules");
  for (const f of r.forward) if (!f || !isCidr(f.src) || !isCidr(f.dst) || typeof f.allow !== "boolean") throw new BadRequest("bad router rules");
}

/** An RDS database on its VPC network: its rules and the names instances know it by. */
export function checkAttachment(a) {
  if (!a || typeof a !== "object" || !DB.test(a.id ?? "") || !ACCOUNT.test(a.accountId ?? "")) throw new BadRequest("bad attachment");
  checkNetwork(a.network);
}

/** Throws BadRequest unless the spec is something this agent will run. Exported for tests. */
export function checkSpec(s) {
  if (!s || typeof s !== "object") throw new BadRequest("bad spec");
  if (!ID.test(s.id ?? "")) throw new BadRequest("bad instance id");
  if (!ACCOUNT.test(s.accountId ?? "")) throw new BadRequest("bad account id");
  if (!Object.hasOwn(IMAGES, s.image ?? "")) throw new BadRequest("unsupported image");
  if (!USER.test(s.user ?? "")) throw new BadRequest("bad user name");
  if (s.publicKey != null && !PUBKEY.test(s.publicKey)) throw new BadRequest("bad public key");
  if (typeof s.userData !== "string" || s.userData.length > 22000 || !BASE64.test(s.userData)) throw new BadRequest("bad user data");
  if (!(s.cpus > 0 && s.cpus <= 64) || !Number.isInteger(s.memMb) || s.memMb < 128 || s.memMb > 1048576) throw new BadRequest("bad size");
  if (!HOSTNAME.test(s.hostname ?? "") || !DNS.test(s.privateDns ?? "")) throw new BadRequest("bad host name");
  if (!Array.isArray(s.ports) || s.ports.length > 10 || s.ports.some((p) => !Number.isInteger(p) || p < 1 || p > 65535)) throw new BadRequest("bad ports");
  if (typeof s.public !== "boolean") throw new BadRequest("bad public flag");
  if (!["running", "stopped"].includes(s.desiredState ?? "running")) throw new BadRequest("bad desired state");
  checkNetwork(s.network);
  const m = s.metadata;
  if (!m || typeof m !== "object") throw new BadRequest("bad metadata");
  for (const [k, v] of Object.entries(m)) {
    if (!/^[a-zA-Z]{1,40}$/.test(k)) throw new BadRequest("bad metadata key");
    if (v !== null && (typeof v !== "string" || !META_TEXT.test(v))) throw new BadRequest(`bad metadata ${k}`);
  }
}

/** Public ports to publish: the instance's inbound TCP ports, deduplicated, capped at 10. */
export function publicPorts(spec) {
  return spec.public ? [...new Set(spec.ports)].sort((a, b) => a - b).slice(0, 10) : [];
}

/** CPU and memory for the container: the instance type, capped by the VM limits. */
export function limits(spec) {
  return { cpus: Math.min(spec.cpus, MAX_CPUS), memMb: Math.min(spec.memMb, MAX_MB) };
}

// ---------------- State ----------------

const containerName = (id) => `rivanec2-${id}`;
const rootImage = (id) => `rivan/ec2-root:${id}`;
const volumeImage = (vol) => `rivan/ec2-volume:${vol}`;
const networkName = (vpcId) => `${NETWORK_PREFIX}${vpcId}`;
const specFile = (id) => path.join(DATA_DIR, "instances", `${id}.json`);

/** id -> { phase: "creating" | "modifying" | "failed", message? } while work is in flight */
const work = new Map();

function saveSpec(s) {
  fs.writeFileSync(specFile(s.id), JSON.stringify(s), { mode: 0o600 });
}
function loadSpec(id) {
  try {
    return JSON.parse(fs.readFileSync(specFile(id), "utf8"));
  } catch {
    return null;
  }
}

// ---------------- Docker helpers ----------------

async function inspectOrNull(c) {
  try {
    return await c.inspect();
  } catch (err) {
    if (err.statusCode === 404) return null;
    throw err;
  }
}

async function getContainer(id) {
  const c = docker.getContainer(containerName(id));
  const info = await inspectOrNull(c);
  return { container: info ? c : null, info };
}

async function imageExists(name) {
  return !!(await docker.getImage(name).inspect().catch(() => null));
}

/** The /24 Docker subnets of the pool, in order. Exported for tests. */
export function poolSubnets(pool = NETWORK_POOL) {
  const [ip, len] = pool.split("/");
  const base = ipNum(ip);
  const prefix = Number(len);
  if (base === null || !(prefix >= 8 && prefix <= 24)) throw new Error(`EC2_NETWORK_POOL must be an IPv4 CIDR from /8 to /24 (got ${pool})`);
  const count = 2 ** (24 - prefix);
  const start = base - (base % 2 ** (32 - prefix));
  return Array.from({ length: Math.min(count, 4096) }, (_, i) => {
    const n = start + i * 256;
    return `${[24, 16, 8].map((sh) => Math.floor(n / 2 ** sh) % 256).join(".")}.0/24`;
  });
}

let networkLock = Promise.resolve();
const networkCache = new Map(); // vpcId -> { env, at }

/**
 * The VPC's network (created on first use, with a /24 from the pool), with this agent attached
 * as "instance-data" (IMDS) and the account's RivanShell attached. Returns what the rules need.
 */
function ensureNetwork(accountId, vpcId) {
  const hit = networkCache.get(vpcId);
  if (hit && Date.now() - hit.at < 60_000) return Promise.resolve(hit.env);
  const run = networkLock.then(async () => {
    const name = networkName(vpcId);
    let info = await inspectOrNull(docker.getNetwork(name));
    if (!info) {
      const taken = new Set();
      for (const n of await docker.listNetworks()) for (const c of n.IPAM?.Config ?? []) if (c.Subnet) taken.add(c.Subnet);
      const subnet = poolSubnets().find((x) => !taken.has(x));
      if (!subnet) throw new Error(`no free /24 left in EC2_NETWORK_POOL (${NETWORK_POOL})`);
      const gateway = subnet.replace(/0\/24$/, "1");
      await docker.createNetwork({
        Name: name, Driver: "bridge", IPAM: { Config: [{ Subnet: subnet, Gateway: gateway }] },
        Labels: { "rivan.role": "ec2", "rivan.account": accountId, "rivan.vpc": vpcId },
      }).catch((err) => { if (err.statusCode !== 409) throw err; });
      info = await docker.getNetwork(name).inspect();
    }
    const net = docker.getNetwork(name);
    // A container's default hostname is its short ID; the network lists members by full ID.
    const self = os.hostname();
    if (!Object.keys(info.Containers ?? {}).some((cid) => cid.startsWith(self))) {
      await net.connect({ Container: self, EndpointConfig: { Aliases: ["instance-data"] } }).catch((err) => { if (!/already exists/.test(err.message)) throw err; });
      info = await net.inspect();
    }
    // The account's RivanShell joins too, so `ssh ubuntu@ip-10-0-1-25.…compute.internal` works.
    const shell = await inspectOrNull(docker.getContainer(`rivanshell-${accountId}`));
    if (shell && !info.Containers?.[shell.Id]) await net.connect({ Container: shell.Id }).catch(() => {});
    const me = Object.entries(info.Containers ?? {}).find(([cid]) => cid.startsWith(self))?.[1];
    const cfg = info.IPAM?.Config?.[0] ?? {};
    const env = { name, subnet: cfg.Subnet, gateway: cfg.Gateway, imdsIp: String(me?.IPv4Address ?? "").split("/")[0] };
    if (!isCidr(env.subnet) || !isIp(env.gateway) || !isIp(env.imdsIp)) throw new Error(`network ${name} has no usable IPv4 configuration`);
    networkCache.set(vpcId, { env, at: Date.now() });
    return env;
  });
  networkLock = run.catch(() => {});
  return run;
}

/** Containers that keep a VPC network alive: instances, databases on it, routers. */
const NETWORK_MEMBERS = ["ec2", "rds", "router"];

/** Remove a VPC network once nothing uses it (the agent and RivanShell are detached first). */
async function pruneNetwork(vpcId) {
  const net = docker.getNetwork(networkName(vpcId));
  const info = await inspectOrNull(net);
  if (!info) return;
  const members = await docker.listContainers({ all: true, filters: { network: [info.Name] } });
  if (members.some((c) => NETWORK_MEMBERS.includes(c.Labels?.["rivan.role"]))) return;
  for (const cid of Object.keys(info.Containers ?? {})) await net.disconnect({ Container: cid, Force: true }).catch(() => {});
  await net.remove().catch(() => {});
  networkCache.delete(vpcId);
}

/** routerId -> IP on this VPC's network, for routes through peering connections and transit gateways. */
let routerList = { at: 0, list: [] };
async function routerIps(vpcId) {
  if (Date.now() - routerList.at > 5000) {
    routerList = { at: Date.now(), list: await docker.listContainers({ filters: { label: ["rivan.role=router"] } }).catch(() => []) };
  }
  const out = {};
  for (const c of routerList.list) {
    const ip = c.NetworkSettings?.Networks?.[networkName(vpcId)]?.IPAddress;
    const id = c.Labels?.["rivan.router"];
    if (ip && ROUTER.test(id ?? "")) out[id] = ip;
  }
  return out;
}

const chain = (name) => `:${name} - [0:0]`;
const portMatch = (r) => ((r.proto === "tcp" || r.proto === "udp") && !(r.from === 0 && r.to === 65535) ? ` --dport ${r.from === r.to ? r.from : `${r.from}:${r.to}`}` : "");
/** iptables match for a rule; `dir` is "s" (inbound: the peer is the source) or "d" (outbound). */
const ruleMatch = (r, dir) => `${r.cidr === "0.0.0.0/0" ? "" : ` -${dir} ${r.cidr}`}${r.proto === "all" ? "" : ` -p ${r.proto}`}${portMatch(r)}`;
const addrMatch = (flag, a) => (a === null || a === "0.0.0.0/0" ? "" : a.startsWith("!") ? ` ! ${flag} ${a.slice(1)}` : ` ${flag} ${a}`);
const range = (r) => (r[0] === r[1] ? `${r[0]}` : `${r[0]}:${r[1]}`);
/** iptables match for a Network Firewall rule. */
const fwMatch = (r) =>
  `${addrMatch("-s", r.src)}${addrMatch("-d", r.dst)}${r.proto === "all" ? "" : ` -p ${r.proto}`}` +
  `${r.srcPorts && (r.proto === "tcp" || r.proto === "udp") ? ` --sport ${range(r.srcPorts)}` : ""}` +
  `${r.dstPorts && (r.proto === "tcp" || r.proto === "udp") ? ` --dport ${range(r.dstPorts)}` : ""}`;
const prefixOf = (cidr) => Number(cidr.split("/")[1]);
const isRouted = (via) => ROUTER.test(via ?? "");

/**
 * Routes as they take effect here: a route through a peering connection or transit gateway
 * only works once its router is on this VPC's network.
 */
function effectiveRoutes(n, routers) {
  return n.routes.map((r) => (isRouted(r.via) && !routers[r.via] ? { ...r, out: false, in: false } : r));
}

/**
 * The iptables rules (filter table) for an instance or a database. `env` is the Docker network:
 * { subnet, gateway, imdsIp }. `db`: rules for a database's VPC interface only (its other
 * network, the lab network, stays open to RivanShell and the published port).
 *
 * INPUT:  loopback, metadata replies → network ACL (stateless; same-subnet traffic skips it)
 *         → Network Firewall (on routes through a firewall endpoint) → route table (new
 *         connections from outside the VPC need a route back) → security groups (stateful).
 * OUTPUT: loopback, metadata → network ACL → route table (local, IGW/NAT/peering/transit
 *         gateway/firewall routes, AWS API endpoints) → Network Firewall → security groups.
 *         Everything else is dropped, as on AWS (timeouts).
 */
function filterRules(n, env, { db = false, routers = {} } = {}) {
  const L = [];
  const add = (x) => L.push(x);
  const routes = effectiveRoutes(n, routers);
  const fws = n.firewalls ?? [];
  add("*filter");
  add(":INPUT ACCEPT [0:0]");
  add(":FORWARD DROP [0:0]");
  add(":OUTPUT ACCEPT [0:0]");
  for (const c of ["RIVAN-NACL-IN", "RIVAN-NACL-OUT", "RIVAN-INGRESS", "RIVAN-RT-IN", "RIVAN-ROUTE", "RIVAN-RT-OUT", "RIVAN-SG-IN", "RIVAN-SG-OUT", "RIVAN-FW-IN", "RIVAN-FW-OUT", "RIVAN-FW-INX", "RIVAN-FW-OUTX"]) add(chain(c));
  fws.forEach((_, i) => [`RIVAN-FW${i + 1}`, `RIVAN-FW${i + 1}-S`, `RIVAN-FW${i + 1}-D`].forEach((c) => add(chain(c))));

  add("-A INPUT -i lo -j ACCEPT");
  if (db) {
    // The database's lab-network side (RivanShell, the VM port) and RivanShell on the VPC network.
    add("-A INPUT ! -i ${DEV} -j ACCEPT");
    add(`-A INPUT -s ${env.subnet} -j ACCEPT`);
  } else {
    add(`-A INPUT -s ${env.imdsIp}/32 -p tcp --sport ${IMDS_PORT} -j ACCEPT`);
  }
  add("-A INPUT -j RIVAN-NACL-IN");
  add("-A INPUT -j RIVAN-FW-IN");
  add("-A INPUT -j RIVAN-INGRESS");
  add("-A INPUT -j RIVAN-SG-IN");
  add("-A OUTPUT -o lo -j ACCEPT");
  if (db) {
    add("-A OUTPUT ! -o ${DEV} -j ACCEPT");
    add(`-A OUTPUT -d ${env.subnet} -j ACCEPT`);
  } else {
    add(`-A OUTPUT -d ${env.imdsIp}/32 -p tcp --dport ${IMDS_PORT} -j ACCEPT`);
    add(`-A OUTPUT -d ${env.imdsIp}/32 -j DROP`);
  }
  add("-A OUTPUT -j RIVAN-NACL-OUT");
  add("-A OUTPUT -j RIVAN-ROUTE");
  add("-A OUTPUT -j RIVAN-FW-OUT");
  add("-A OUTPUT -j RIVAN-SG-OUT");

  // Network ACL: evaluated only when traffic crosses the subnet boundary; no connection tracking.
  add(`-A RIVAN-NACL-IN -s ${n.subnetCidr} -j RETURN`);
  for (const r of n.naclIn) add(`-A RIVAN-NACL-IN${ruleMatch(r, "s")} -j ${r.allow ? "RETURN" : "DROP"}`);
  add("-A RIVAN-NACL-IN -j DROP");
  add(`-A RIVAN-NACL-OUT -d ${n.subnetCidr} -j RETURN`);
  for (const r of n.naclOut) add(`-A RIVAN-NACL-OUT${ruleMatch(r, "d")} -j ${r.allow ? "RETURN" : "DROP"}`);
  add("-A RIVAN-NACL-OUT -j DROP");

  // Route table, inbound: the VPC (local route) and the Docker network (RivanShell) always;
  // new connections from anywhere else need a route back (IGW, peering, transit gateway).
  // The Docker gateway is the VM itself (published ports), so it counts as outside the VPC.
  add("-A RIVAN-INGRESS -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN");
  add(`-A RIVAN-INGRESS -s ${env.gateway}/32 -g RIVAN-RT-IN`);
  add(`-A RIVAN-INGRESS -s ${env.subnet} -j RETURN`);
  for (const c of n.vpcCidrs) add(`-A RIVAN-INGRESS -s ${c} -j RETURN`);
  add("-A RIVAN-INGRESS -g RIVAN-RT-IN");
  for (const r of routes) add(`-A RIVAN-RT-IN -s ${r.cidr} -j ${r.in ? "RETURN" : "DROP"}`);
  add("-A RIVAN-RT-IN -j DROP");

  // Route table, outbound: longest prefix first; working routes leave the VPC, anything else
  // (no route, blackhole, unsupported target) is dropped. The Docker network's own addresses
  // (RivanShell, routers) only get replies: instances talk to each other on VPC addresses.
  add(`-A RIVAN-ROUTE -d ${env.gateway}/32 -g RIVAN-RT-OUT`);
  add(`-A RIVAN-ROUTE -d ${env.subnet} -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN`);
  add(`-A RIVAN-ROUTE -d ${env.subnet} -j DROP`);
  for (const c of n.vpcCidrs) add(`-A RIVAN-ROUTE -d ${c} -j RETURN`);
  add("-A RIVAN-ROUTE -g RIVAN-RT-OUT");
  add(`-A RIVAN-RT-OUT -d \${HGW}/32 -p tcp --dport 9000 -j ${n.awsApi ? "RETURN" : "DROP"}`);
  for (const r of routes) add(`-A RIVAN-RT-OUT -d ${r.cidr} -j ${r.out ? "RETURN" : "DROP"}`);
  add("-A RIVAN-RT-OUT -j DROP");

  // Network Firewall: traffic on routes through a firewall endpoint, both directions, every
  // packet (stateless rules), then new connections (stateful rules; replies are allowed).
  for (const c of n.vpcCidrs) {
    add(`-A RIVAN-FW-IN -s ${c} -j RETURN`);
    add(`-A RIVAN-FW-OUT -d ${c} -j RETURN`);
  }
  add(`-A RIVAN-FW-IN -s ${env.gateway}/32 -g RIVAN-FW-INX`);
  add(`-A RIVAN-FW-IN -s ${env.subnet} -j RETURN`);
  add("-A RIVAN-FW-IN -g RIVAN-FW-INX");
  add(`-A RIVAN-FW-OUT -d ${env.gateway}/32 -g RIVAN-FW-OUTX`);
  add(`-A RIVAN-FW-OUT -d ${env.subnet} -j RETURN`);
  add("-A RIVAN-FW-OUT -g RIVAN-FW-OUTX");
  // The route the packet uses (longest prefix) decides whether it goes through a firewall.
  const fwChain = new Map();
  fws.forEach((f, i) => f.cidrs.forEach((cidr) => fwChain.set(cidr, `RIVAN-FW${i + 1}`)));
  if (fwChain.size) {
    for (const r of [...routes].sort((a, b) => prefixOf(b.cidr) - prefixOf(a.cidr))) {
      const target = fwChain.has(r.cidr) ? `-g ${fwChain.get(r.cidr)}` : "-j RETURN";
      add(`-A RIVAN-FW-INX${r.cidr === "0.0.0.0/0" ? "" : ` -s ${r.cidr}`} ${target}`);
      add(`-A RIVAN-FW-OUTX${r.cidr === "0.0.0.0/0" ? "" : ` -d ${r.cidr}`} ${target}`);
    }
  }
  const verdict = { pass: "RETURN", drop: "DROP", reject: "REJECT" };
  fws.forEach((f, i) => {
    const c = `RIVAN-FW${i + 1}`;
    for (const r of f.stateless) add(`-A ${c}${fwMatch(r)} ${r.action === "forward" ? `-g ${c}-S` : `-j ${verdict[r.action]}`}`);
    add(`-A ${c} ${f.statelessDefault === "forward" ? `-g ${c}-S` : `-j ${verdict[f.statelessDefault]}`}`);
    if (f.domains.deny.length || f.domains.allow) add(`-A ${c}-S -j ${c}-D`);
    add(`-A ${c}-S -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN`);
    for (const r of f.stateful) add(`-A ${c}-S${fwMatch(r)} -j ${verdict[r.action]}`);
    add(`-A ${c}-S -j ${verdict[f.statefulDefault]}`);
  });

  // Security groups: stateful (replies are allowed), allow rules only.
  add("-A RIVAN-SG-IN -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN");
  for (const r of n.sgIn) add(`-A RIVAN-SG-IN${ruleMatch(r, "s")} -j RETURN`);
  add("-A RIVAN-SG-IN -j DROP");
  add("-A RIVAN-SG-OUT -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN");
  for (const r of n.sgOut) add(`-A RIVAN-SG-OUT${ruleMatch(r, "d")} -j RETURN`);
  add("-A RIVAN-SG-OUT -j DROP");
  add("COMMIT");
  return L;
}

/**
 * Domain list rule groups (HTTP Host header and TLS SNI): matched with the iptables string
 * module, loaded separately so a kernel without it only loses domain filtering.
 */
function domainRules(n) {
  const L = [];
  const web = "-p tcp -m multiport --dports 80,443";
  (n.firewalls ?? []).forEach((f, i) => {
    const c = `RIVAN-FW${i + 1}-D`;
    for (const d of f.domains.deny) L.push(`-A ${c} ${web} -m string --algo bm --string "${d}" -j DROP`);
    if (f.domains.allow) {
      L.push(`-A ${c} -m connmark --mark 0x1/0x1 -j RETURN`);
      for (const d of f.domains.allow) L.push(`-A ${c} ${web} -m string --algo bm --string "${d}" -j CONNMARK --set-xmark 0x1/0x1`);
      L.push(`-A ${c} -m connmark --mark 0x1/0x1 -j RETURN`);
      // The first data packet (HTTP request or TLS ClientHello) names the host: drop it otherwise.
      L.push(`-A ${c} ${web} -m conntrack --ctstate ESTABLISHED -m length --length 120:65535 -j DROP`);
    }
  });
  return L.length ? ["*filter", ...L, "COMMIT"] : [];
}

/** Kernel routes: the VPC on the Docker interface, peering and transit gateway routes via their router. */
function routeLines(n, routers) {
  return [
    "ip route flush proto 99 2>/dev/null || true",
    ...n.vpcCidrs.map((c) => `ip route replace ${c} dev "$DEV" src ${n.privateIp} proto 99`),
    ...effectiveRoutes(n, routers)
      .filter((r) => isRouted(r.via) && (r.out || r.in))
      .map((r) => `ip route replace ${r.cidr} via ${routers[r.via]} dev "$DEV" src ${n.privateIp} proto 99`),
  ];
}

function rulesTail(n, env, opts) {
  const domains = domainRules(n);
  return [
    "iptables-restore <<RULES",
    ...filterRules(n, env, opts),
    "RULES",
    ...(domains.length
      ? ["iptables-restore --noflush <<DOMAINS || echo 'rivan: domain list rules need the iptables string module; they are not in force' >&2", ...domains, "DOMAINS"]
      : []),
  ];
}

/**
 * The shell script that puts an instance's VPC address and rules in place (run as root with
 * `docker exec`). `env` is the Docker network: { subnet, gateway, imdsIp }; `routers` maps
 * peering connection and transit gateway IDs to their router's address on it. Exported for tests.
 */
export function networkScript(spec, env, routers = {}) {
  const n = spec.network;
  const hosts = n.peers.map((p) => `${p.ip}\t${p.names.join(" ")}\t# rivan-vpc`);
  hosts.unshift(`${n.privateIp}\t${spec.privateDns} ${spec.hostname}\t# rivan-vpc`);
  return [
    "set -e",
    "DEV=$(ip -4 route show default | awk '{print $5; exit}')",
    '[ -n "$DEV" ] || DEV=eth0',
    // The VPC address on the Docker interface: peers find each other by ARP on the shared bridge.
    `ip addr replace ${n.privateIp}/32 dev "$DEV"`,
    ...routeLines(n, routers),
    "HGW=$(getent hosts s3.rivan.internal | awk '{print $1; exit}')",
    '[ -n "$HGW" ] || HGW=255.255.255.255',
    // /etc/hosts: private DNS names resolve to VPC addresses (replaces Docker's line for this host).
    `awk -v h="${spec.hostname}" '/# rivan-vpc$/ {next} { for (i = 2; i <= NF; i++) if ($i == h) next; print }' /etc/hosts > /tmp/.rivan-hosts`,
    "cat >> /tmp/.rivan-hosts <<'HOSTS'",
    ...hosts,
    "HOSTS",
    "cat /tmp/.rivan-hosts > /etc/hosts && rm -f /tmp/.rivan-hosts",
    ...rulesTail(n, env, { routers }),
  ].join("\n");
}

/** The interface on a VPC network (found by its /24, since a database has two networks). */
const devFor = (env) => `DEV=$(ip -o -4 addr show | awk '$4 ~ /^${env.subnet.split(".").slice(0, 3).join("\\.")}\\./ {print $2; exit}')`;

/**
 * The script for a database on its VPC network, run in its network namespace from a helper
 * container (database images have no ip or iptables). Exported for tests.
 */
export function attachmentScript(a, env, routers = {}) {
  const n = a.network;
  return [
    "set -e",
    devFor(env),
    '[ -n "$DEV" ] || { echo "the database is not on its VPC network"; exit 3; }',
    `ip addr replace ${n.privateIp}/32 dev "$DEV"`,
    ...routeLines(n, routers),
    "HGW=255.255.255.255",
    ...rulesTail(n, env, { db: true, routers }),
  ].join("\n");
}

/** The script for a router: one interface per VPC, no default route, forwarding by its rules. Exported for tests. */
export function routerScript(r, envs) {
  const L = ["set -e", "ip route del default 2>/dev/null || true"];
  r.legs.forEach((leg, i) => {
    L.push(devFor(envs[i]).replace("DEV=", `DEV${i}=`), `[ -n "$DEV${i}" ] || { echo "not on ${leg.vpcId}"; exit 3; }`);
    for (const c of leg.cidrs) L.push(`ip route replace ${c} dev "$DEV${i}"`);
  });
  L.push("iptables-restore <<'RULES'", "*filter", ":INPUT ACCEPT [0:0]", ":FORWARD DROP [0:0]", ":OUTPUT ACCEPT [0:0]");
  for (const f of r.forward) L.push(`-A FORWARD -s ${f.src} -d ${f.dst} -j ${f.allow ? "ACCEPT" : "DROP"}`);
  L.push("COMMIT", "RULES");
  return L.join("\n");
}

/** Run a script as root in the container; resolves with { code, output }. */
async function execRoot(container, script) {
  const exec = await container.exec({ Cmd: ["/bin/sh", "-c", script], User: "root", AttachStdout: true, AttachStderr: true });
  const stream = await exec.start({});
  const chunks = [];
  const sink = { write: (c) => { chunks.push(Buffer.from(c)); return true; } };
  docker.modem.demuxStream(stream, sink, sink);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out applying network rules")), 20_000);
    stream.on("end", () => { clearTimeout(timer); resolve(); });
    stream.on("error", (err) => { clearTimeout(timer); reject(err); });
  });
  const { ExitCode } = await exec.inspect();
  return { code: ExitCode, output: Buffer.concat(chunks).toString().trim().slice(-400) };
}

/** id -> { key, ok, message } of the last rules applied (key: container start time + rules). */
const networkState = new Map();

/** Apply the VPC rules if the container restarted or the rules changed since the last time. */
async function applyNetwork(id, force = false) {
  const spec = loadSpec(id);
  if (!spec?.network) return;
  const { container, info } = await getContainer(id);
  if (!container || !info.State.Running) return;
  try {
    const env = await ensureNetwork(spec.accountId, spec.network.vpcId);
    const script = networkScript(spec, env, await routerIps(spec.network.vpcId));
    const key = `${info.State.StartedAt}|${crypto.createHash("sha256").update(script).digest("hex")}`;
    const last = networkState.get(id);
    if (!force && last?.ok && last.key === key) return;
    const r = await execRoot(container, script);
    networkState.set(id, { key, ok: r.code === 0, message: r.code === 0 ? null : `network rules failed (exit ${r.code}): ${r.output}` });
    if (r.code === 0) log("network rules applied", id);
    else log("network rules failed", id, r.output);
  } catch (err) {
    networkState.set(id, { key: "", ok: false, message: `network rules failed: ${err.message}` });
    log("network rules failed", id, err.message);
  }
}

// ---------------- Routers (peering connections, transit gateways) ----------------

const routerName = (id) => `rivanrtr-${id}`;
const routerFile = (id) => path.join(DATA_DIR, "routers", `${id}.json`);
const attachmentFile = (id) => path.join(DATA_DIR, "attachments", `${id}.json`);
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const listJson = (dir) => {
  try {
    return fs.readdirSync(path.join(DATA_DIR, dir)).filter((f) => f.endsWith(".json")).map((f) => readJson(path.join(DATA_DIR, dir, f))).filter(Boolean);
  } catch {
    return [];
  }
};
/** routerId / database id -> { key, ok, message } */
const dataPlaneState = new Map();

/** The router container on every VPC network it joins, with its forwarding rules. */
async function applyRouter(r) {
  try {
    const envs = [];
    for (const leg of r.legs) envs.push(await ensureNetwork(r.accountId, leg.vpcId));
    const c = docker.getContainer(routerName(r.id));
    let info = await inspectOrNull(c);
    if (!info) {
      const image = IMAGES["rivan-linux"];
      if (!(await imageExists(image))) throw new Error(`image ${image} isn't built on this VM`);
      await docker.createContainer({
        name: routerName(r.id),
        Image: image,
        Entrypoint: ["sleep", "infinity"],
        Cmd: [],
        Hostname: r.id,
        Labels: { "rivan.role": "router", "rivan.router": r.id, "rivan.account": r.accountId },
        HostConfig: {
          Init: true, Memory: 64 * 1048576, MemorySwap: 64 * 1048576, NanoCpus: 250_000_000, PidsLimit: 64,
          CapAdd: ["NET_ADMIN"], NetworkMode: envs[0].name, RestartPolicy: { Name: "unless-stopped" },
          Sysctls: { "net.ipv4.ip_forward": "1", "net.ipv4.conf.all.rp_filter": "0", "net.ipv4.conf.default.rp_filter": "0", "net.ipv4.conf.all.send_redirects": "0" },
        },
      });
      info = await c.inspect();
    }
    // Join the legs' networks; leave VPC networks it no longer serves.
    const wanted = new Set(envs.map((e) => e.name));
    for (const name of wanted) if (!info.NetworkSettings?.Networks?.[name]) await docker.getNetwork(name).connect({ Container: info.Id }).catch((err) => { if (!/already exists/.test(err.message)) throw err; });
    for (const name of Object.keys(info.NetworkSettings?.Networks ?? {})) if (!wanted.has(name)) await docker.getNetwork(name).disconnect({ Container: info.Id, Force: true }).catch(() => {});
    if (!info.State.Running) await c.start().catch((e) => { if (e.statusCode !== 304) throw e; });
    info = await c.inspect();
    routerList.at = 0;
    const script = routerScript(r, envs);
    const key = `${info.State.StartedAt}|${crypto.createHash("sha256").update(script).digest("hex")}`;
    const last = dataPlaneState.get(r.id);
    if (last?.ok && last.key === key) return;
    const res = await execRoot(c, script);
    dataPlaneState.set(r.id, { key, ok: res.code === 0, message: res.code === 0 ? null : `router rules failed (exit ${res.code}): ${res.output}` });
    log(res.code === 0 ? "router ready" : "router rules failed", r.id, res.code === 0 ? r.legs.map((l) => l.vpcId).join(" <-> ") : res.output);
  } catch (err) {
    dataPlaneState.set(r.id, { key: "", ok: false, message: `router failed: ${err.message}` });
    log("router failed", r.id, err.message);
  }
}

async function removeRouter(id) {
  const c = docker.getContainer(routerName(id));
  const info = await inspectOrNull(c);
  const vpcs = Object.keys(info?.NetworkSettings?.Networks ?? {}).filter((n) => n.startsWith(NETWORK_PREFIX)).map((n) => n.slice(NETWORK_PREFIX.length));
  if (info) await c.remove({ force: true }).catch(() => {});
  fs.rmSync(routerFile(id), { force: true });
  dataPlaneState.delete(id);
  routerList.at = 0;
  for (const v of vpcs) if (VPC.test(v)) await pruneNetwork(v).catch(() => {});
}

// ---------------- RDS databases on VPC networks ----------------

/** Collect a container's output (non-TTY logs are framed: 8-byte header per chunk). */
function demux(buf) {
  const out = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    const len = buf.readUInt32BE(i + 4);
    out.push(buf.subarray(i + 8, i + 8 + len));
    i += 8 + len;
  }
  return Buffer.concat(out).toString();
}

/** Run a script in another container's network namespace (the database images have no ip or iptables). */
async function runInNetns(target, script) {
  const helper = await docker.createContainer({
    Image: IMAGES["rivan-linux"], Entrypoint: ["/bin/sh", "-c"], Cmd: [script], User: "root",
    Labels: { "rivan.role": "netns-helper" },
    HostConfig: { NetworkMode: `container:${target}`, CapAdd: ["NET_ADMIN"], Memory: 64 * 1048576, PidsLimit: 64 },
  });
  try {
    await helper.start();
    const done = await Promise.race([helper.wait(), new Promise((_, reject) => setTimeout(() => reject(new Error("timed out applying network rules")), 20_000))]);
    const logs = await helper.logs({ stdout: true, stderr: true });
    return { code: done.StatusCode, output: demux(Buffer.isBuffer(logs) ? logs : Buffer.from(logs)).trim().slice(-400) };
  } finally {
    await helper.remove({ force: true }).catch(() => {});
  }
}

/** Put a database on its VPC network with its private IP and rules. */
async function applyAttachment(a) {
  const c = docker.getContainer(`rivandb-${a.id}`);
  const info = await inspectOrNull(c);
  if (!info || !info.State.Running) return;
  try {
    const env = await ensureNetwork(a.accountId, a.network.vpcId);
    for (const name of Object.keys(info.NetworkSettings?.Networks ?? {}))
      if (name.startsWith(NETWORK_PREFIX) && name !== env.name) await docker.getNetwork(name).disconnect({ Container: info.Id, Force: true }).catch(() => {});
    if (!info.NetworkSettings?.Networks?.[env.name]) await docker.getNetwork(env.name).connect({ Container: info.Id }).catch((err) => { if (!/already exists/.test(err.message)) throw err; });
    const script = attachmentScript(a, env, await routerIps(a.network.vpcId));
    const key = `${info.State.StartedAt}|${crypto.createHash("sha256").update(script).digest("hex")}`;
    const last = dataPlaneState.get(a.id);
    if (last?.ok && last.key === key) return;
    if (!(await imageExists(IMAGES["rivan-linux"]))) throw new Error(`image ${IMAGES["rivan-linux"]} isn't built on this VM`);
    const res = await runInNetns(info.Id, script);
    dataPlaneState.set(a.id, { key, ok: res.code === 0, message: res.code === 0 ? null : `network rules failed (exit ${res.code}): ${res.output}` });
    log(res.code === 0 ? "database on VPC network" : "database network rules failed", a.id, res.code === 0 ? `${a.network.privateIp} in ${a.network.vpcId}` : res.output);
  } catch (err) {
    dataPlaneState.set(a.id, { key: "", ok: false, message: `network rules failed: ${err.message}` });
    log("database network failed", a.id, err.message);
  }
}

async function removeAttachment(id) {
  const a = readJson(attachmentFile(id));
  const info = await inspectOrNull(docker.getContainer(`rivandb-${id}`));
  if (info) for (const name of Object.keys(info.NetworkSettings?.Networks ?? {})) if (name.startsWith(NETWORK_PREFIX)) await docker.getNetwork(name).disconnect({ Container: info.Id, Force: true }).catch(() => {});
  fs.rmSync(attachmentFile(id), { force: true });
  dataPlaneState.delete(id);
  if (a?.network?.vpcId) await pruneNetwork(a.network.vpcId).catch(() => {});
}

/**
 * Replace an account's routers or database attachments in one Region with the given list
 * (the console sends the full set after every VPC change).
 */
async function syncDataPlane(kind, accountId, region, items) {
  const file = kind === "routers" ? routerFile : attachmentFile;
  const current = listJson(kind).filter((x) => x.accountId === accountId && x.region === region);
  const keep = new Set(items.map((x) => x.id));
  for (const old of current) if (!keep.has(old.id)) await (kind === "routers" ? removeRouter(old.id) : removeAttachment(old.id));
  for (const x of items) {
    const saved = { ...x, accountId, region };
    fs.writeFileSync(file(x.id), JSON.stringify(saved), { mode: 0o600 });
    await (kind === "routers" ? applyRouter(saved) : applyAttachment(saved));
  }
}

/** Every few seconds: re-apply after restarts (Docker restart policy, VM reboot, agent restart). */
async function reconcileNetworks() {
  for (const r of listJson("routers")) await applyRouter(r);
  for (const a of listJson("attachments")) await applyAttachment(a);
  const list = await docker.listContainers({ filters: { label: ["rivan.role=ec2"] } }).catch(() => []);
  for (const c of list) {
    const id = c.Labels?.["rivan.instance"];
    if (ID.test(id ?? "") && !work.has(id)) await applyNetwork(id);
  }
}

async function usedPorts() {
  const list = await docker.listContainers({ all: true, filters: { label: ["rivan.role=ec2"] } });
  const ports = new Set();
  for (const c of list) {
    const inspect = await docker.getContainer(c.Id).inspect().catch(() => null);
    for (const b of Object.values(inspect?.HostConfig?.PortBindings ?? {})) for (const x of b ?? []) ports.add(Number(x.HostPort));
  }
  return ports;
}

/** Keep previous host ports for ports that are still open; pick free ones for the rest. */
async function assignPorts(ports, previous = {}) {
  const used = await usedPorts();
  for (const hp of Object.values(previous)) used.delete(hp);
  const out = {};
  for (const p of ports) {
    const keep = previous[p];
    if (keep && !used.has(keep)) {
      out[p] = keep;
      used.add(keep);
      continue;
    }
    let found = 0;
    for (let hp = PORT_MIN; hp <= PORT_MAX; hp++) if (!used.has(hp)) { found = hp; break; }
    if (!found) throw new Error("no free public ports left in the EC2 range");
    out[p] = found;
    used.add(found);
  }
  return out;
}

function hostPortsOf(info) {
  const out = {};
  for (const [key, b] of Object.entries(info?.HostConfig?.PortBindings ?? {})) {
    const hp = Number(b?.[0]?.HostPort);
    if (hp) out[Number(key.split("/")[0])] = hp;
  }
  return out;
}

async function createContainer(s, image, hostPorts) {
  const { cpus, memMb } = limits(s);
  const exposed = Object.fromEntries(Object.keys(hostPorts).map((p) => [`${p}/tcp`, {}]));
  const bindings = Object.fromEntries(Object.entries(hostPorts).map(([p, hp]) => [`${p}/tcp`, [{ HostPort: String(hp) }]]));
  const { name: network } = await ensureNetwork(s.accountId, s.network.vpcId);
  const container = await docker.createContainer({
    name: containerName(s.id),
    Image: image,
    Hostname: s.hostname,
    Env: [
      `RIVAN_USER=${s.user}`,
      `RIVAN_PUBKEY=${s.publicKey ?? ""}`,
      `RIVAN_USERDATA=${s.userData}`,
      "RIVAN_IMDS_HOST=instance-data",
      `RIVAN_IMDS_PORT=${IMDS_PORT}`,
      `RIVAN_AWS_ENV=${[...AWS_ENV, `AWS_DEFAULT_REGION=${s.metadata.region ?? "ap-southeast-1"}`].join("\n")}`,
    ],
    Labels: { "rivan.role": "ec2", "rivan.instance": s.id, "rivan.account": s.accountId, "rivan.vpc": s.network.vpcId },
    ExposedPorts: exposed,
    HostConfig: {
      Init: true,
      Memory: memMb * 1024 * 1024,
      MemorySwap: memMb * 1024 * 1024,
      NanoCpus: Math.round(cpus * 1e9),
      PidsLimit: 512,
      // NET_ADMIN is for the boot-time IMDS NAT rule and the agent's `docker exec` that applies
      // the VPC rules; the entrypoint drops it (and NET_RAW) from the bounding set of everything
      // the instance itself runs.
      CapAdd: ["NET_ADMIN"],
      Privileged: false,
      NetworkMode: network,
      PortBindings: bindings,
      RestartPolicy: { Name: "unless-stopped" },
      ExtraHosts: AWS_HOSTS.map((h) => `${h}:host-gateway`),
      Sysctls: { "net.ipv4.ping_group_range": "0 2147483647" },
    },
    NetworkingConfig: { EndpointsConfig: { [network]: { Aliases: [s.privateDns, s.hostname, s.id] } } },
  });
  if ((s.desiredState ?? "running") === "running") {
    await container.start();
    saveSpec(s);
    await applyNetwork(s.id, true);
  }
  return container;
}

/** Image for a (re)created instance: its committed root disk, a kept volume, or the AMI. */
async function imageFor(s) {
  if (await imageExists(rootImage(s.id))) return rootImage(s.id);
  if (s.fromVolume && VOLUME.test(s.fromVolume) && (await imageExists(volumeImage(s.fromVolume)))) return volumeImage(s.fromVolume);
  const base = IMAGES[s.image];
  if (!(await imageExists(base))) throw new Error(`image ${base} isn't built on this VM: run "docker compose build" (see INSTALL.md)`);
  return base;
}

async function provision(s) {
  work.set(s.id, { phase: "creating" });
  try {
    const running = await docker.listContainers({ filters: { label: ["rivan.role=ec2"] } });
    if (running.length >= MAX_INSTANCES) throw new Error(`this VM already runs ${running.length} instances (EC2_MAX_INSTANCES_TOTAL)`);
    const hostPorts = await assignPorts(publicPorts(s));
    await createContainer(s, await imageFor(s), hostPorts);
    saveSpec(s);
    work.delete(s.id);
    log("instance created", s.id);
  } catch (err) {
    log("provision failed", s.id, err.message);
    work.set(s.id, { phase: "failed", message: err.message });
    await docker.getContainer(containerName(s.id)).remove({ force: true }).catch(() => {});
  }
}

/**
 * Apply a new spec. Metadata changes are instant; CPU/memory use docker update; new public
 * ports need a new container, so the root disk is committed first (like an EBS root volume,
 * it survives) and the container is recreated from it.
 */
async function update(s) {
  const old = loadSpec(s.id);
  const { container, info } = await getContainer(s.id);
  if (!container) {
    if (!work.has(s.id)) provision(s);
    return;
  }
  const oldPorts = hostPortsOf(info);
  const wanted = publicPorts(s);
  const portsChanged = wanted.join(",") !== Object.keys(oldPorts).map(Number).sort((a, b) => a - b).join(",");
  const keyChanged = old && old.publicKey !== s.publicKey;
  saveSpec(s);
  if (!portsChanged && !keyChanged) {
    const { cpus, memMb } = limits(s);
    await container.update({ Memory: memMb * 1048576, MemorySwap: memMb * 1048576, NanoCpus: Math.round(cpus * 1e9) }).catch((err) => log("update limits failed", s.id, err.message));
    await applyNetwork(s.id);
    return;
  }
  work.set(s.id, { phase: "modifying" });
  (async () => {
    try {
      await container.stop({ t: 10 }).catch((e) => { if (e.statusCode !== 304) throw e; });
      await container.commit({ repo: "rivan/ec2-root", tag: s.id, pause: false });
      await container.remove({ force: true });
      await createContainer(s, rootImage(s.id), await assignPorts(wanted, oldPorts));
      work.delete(s.id);
      log("instance recreated", s.id, wanted.join(","));
    } catch (err) {
      log("recreate failed", s.id, err.message);
      work.set(s.id, { phase: "failed", message: err.message });
    }
  })();
}

async function remove(id, keepVolume) {
  const { container, info } = await getContainer(id);
  const vpcId = info?.Config?.Labels?.["rivan.vpc"] ?? loadSpec(id)?.network?.vpcId;
  if (container) {
    if (keepVolume && VOLUME.test(keepVolume)) {
      await container.stop({ t: 5 }).catch(() => {});
      await container.commit({ repo: "rivan/ec2-volume", tag: keepVolume, pause: false }).catch((err) => log("keep volume failed", id, err.message));
    }
    await container.remove({ force: true }).catch(() => {});
  }
  await docker.getImage(rootImage(id)).remove({ force: true }).catch(() => {});
  fs.rmSync(specFile(id), { force: true });
  work.delete(id);
  credentialCache.delete(id);
  networkState.delete(id);
  if (vpcId && VPC.test(vpcId)) await pruneNetwork(vpcId).catch((err) => log("prune network failed", vpcId, err.message));
}

async function status(id) {
  const w = work.get(id);
  const { info } = await getContainer(id);
  const ports = Object.entries(hostPortsOf(info)).map(([port, hostPort]) => ({ port: Number(port), hostPort }));
  if (w && w.phase !== "failed") return { state: w.phase, ports };
  if (!info) return w ? { state: "failed", message: w.message, ports } : { state: "deleted", ports };
  const net = networkState.get(id);
  return {
    state: info.State.Running ? "running" : "stopped", ports, startedAt: info.State.StartedAt, exitCode: info.State.ExitCode,
    ...(info.State.Running && net && !net.ok ? { message: net.message } : {}),
    network: info.State.Running ? (net ? (net.ok ? "applied" : "failed") : "pending") : "stopped",
  };
}

// ---------------- Instance metadata service ----------------

/** container IP -> { id, at } */
const ipCache = new Map();
/** instance id -> { roleName, creds, expires } */
const credentialCache = new Map();

async function instanceForIp(ip) {
  const hit = ipCache.get(ip);
  if (hit && Date.now() - hit.at < 30_000) return hit.id;
  const list = await docker.listContainers({ filters: { label: ["rivan.role=ec2"] } });
  for (const c of list) {
    const nets = c.NetworkSettings?.Networks ?? {};
    for (const [name, n] of Object.entries(nets))
      if (name.startsWith(NETWORK_PREFIX) && n.IPAddress) ipCache.set(n.IPAddress, { id: c.Labels["rivan.instance"], at: Date.now() });
  }
  return ipCache.get(ip)?.id ?? null;
}

const imdsToken = (id, ttl) => {
  const exp = Math.floor(Date.now() / 1000) + ttl;
  const mac = crypto.createHmac("sha256", secret).update(`imds:${id}:${exp}`).digest("base64url");
  return `${exp}.${mac}`;
};
const imdsTokenValid = (id, token) => {
  const [exp, mac] = String(token).split(".");
  if (!exp || !mac || Number(exp) < Date.now() / 1000) return false;
  const want = crypto.createHmac("sha256", secret).update(`imds:${id}:${exp}`).digest("base64url");
  return want.length === mac.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(mac));
};

async function roleCredentials(spec) {
  const cached = credentialCache.get(spec.id);
  if (cached && cached.expires - Date.now() > 5 * 60_000) return cached;
  const token = await new SignJWT({ instanceId: spec.id, accountId: spec.accountId })
    .setProtectedHeader({ alg: "HS256" }).setIssuer("rivan-ec2-agent").setSubject("rivan-ec2-agent").setAudience("ec2-imds")
    .setIssuedAt().setExpirationTime("60s").sign(secret);
  const res = await fetch(`${WEB_URL}/api/internal/ec2/credentials`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`credentials request failed (${res.status})`);
  const data = await res.json();
  const entry = { roleName: data.roleName, profileArn: data.instanceProfileArn, profileId: data.instanceProfileId, creds: data, expires: Date.parse(data.Expiration) };
  credentialCache.set(spec.id, entry);
  return entry;
}

function metadataTree(spec) {
  const m = spec.metadata;
  return {
    "ami-id": m.amiId, "ami-launch-index": "0", "ami-manifest-path": "(unknown)", hostname: spec.privateDns, "instance-action": "none",
    "instance-id": spec.id, "instance-life-cycle": "on-demand", "instance-type": m.instanceType, "local-hostname": spec.privateDns,
    "local-ipv4": m.privateIp, mac: m.mac, "placement/availability-zone": m.az, "placement/region": m.region,
    "public-hostname": m.publicDns ?? undefined, "public-ipv4": m.publicIp ?? undefined, "reservation-id": m.reservationId,
    "security-groups": m.securityGroups, "services/domain": "amazonaws.com", "services/partition": "aws",
    "public-keys/0/openssh-key": spec.publicKey ?? undefined,
  };
}

async function imds(req, res) {
  const text = (code, body, type = "text/plain") => res.writeHead(code, { "Content-Type": type, Server: "EC2ws" }).end(body);
  const ip = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  const id = await instanceForIp(ip);
  const spec = id ? loadSpec(id) : null;
  if (!spec) return text(404, "Not Found");
  const url = new URL(req.url, "http://169.254.169.254");
  const p = url.pathname.replace(/\/+$/, "") || "/";
  if (p === "/latest/api/token") {
    if (req.method !== "PUT") return text(405, "Method Not Allowed");
    const ttl = Number(req.headers["x-aws-ec2-metadata-token-ttl-seconds"]);
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 21600) return text(400, "Bad Request");
    return text(200, imdsToken(id, ttl));
  }
  if (req.method !== "GET") return text(405, "Method Not Allowed");
  // IMDSv1 and v2 are both accepted ("optional", the AWS default for older AMIs); a bad v2 token is rejected.
  const token = req.headers["x-aws-ec2-metadata-token"];
  if (token !== undefined && !imdsTokenValid(id, token)) return text(401, "Unauthorized");
  if (p === "/" || p === "/latest") return text(200, "dynamic\nmeta-data\nuser-data");
  if (p === "/latest/user-data") return spec.userData ? text(200, Buffer.from(spec.userData, "base64")) : text(404, "Not Found");
  if (p === "/latest/dynamic/instance-identity/document") {
    const m = spec.metadata;
    return text(200, JSON.stringify({
      accountId: spec.accountId, architecture: "x86_64", availabilityZone: m.az, imageId: m.amiId, instanceId: spec.id, instanceType: m.instanceType,
      pendingTime: m.launchTime, privateIp: m.privateIp, region: m.region, version: "2017-09-30",
    }, null, 2), "application/json");
  }
  if (p === "/latest/dynamic") return text(200, "instance-identity/");
  if (p === "/latest/dynamic/instance-identity") return text(200, "document");
  if (!p.startsWith("/latest/meta-data")) return text(404, "Not Found");
  const sub = p.slice("/latest/meta-data".length).replace(/^\//, "");
  if (sub === "iam" || sub.startsWith("iam/")) {
    const creds = spec.metadata.roleName ? await roleCredentials(spec).catch((err) => { log("imds credentials", id, err.message); return null; }) : null;
    if (!creds) return text(404, "Not Found");
    if (sub === "iam") return text(200, "info\nsecurity-credentials/");
    if (sub === "iam/info")
      return text(200, JSON.stringify({ Code: "Success", LastUpdated: new Date().toISOString(), InstanceProfileArn: creds.profileArn, InstanceProfileId: creds.profileId }, null, 2));
    if (sub === "iam/security-credentials") return text(200, creds.roleName);
    if (sub === `iam/security-credentials/${creds.roleName}`) {
      const c = creds.creds;
      return text(200, JSON.stringify({ Code: "Success", LastUpdated: new Date().toISOString(), Type: "AWS-HMAC", AccessKeyId: c.AccessKeyId, SecretAccessKey: c.SecretAccessKey, Token: c.Token, Expiration: c.Expiration }, null, 2));
    }
    return text(404, "Not Found");
  }
  const tree = metadataTree(spec);
  if (spec.metadata.roleName) tree["iam/"] = "";
  if (tree[sub] !== undefined) return text(200, String(tree[sub]));
  // Directory listing.
  const prefix = sub ? `${sub}/` : "";
  const children = new Set();
  for (const [k, v] of Object.entries(tree)) {
    if (v === undefined || !k.startsWith(prefix)) continue;
    const rest = k.slice(prefix.length);
    children.add(rest.includes("/") ? `${rest.split("/")[0]}/` : rest);
  }
  return children.size ? text(200, [...children].sort().join("\n")) : text(404, "Not Found");
}

// ---------------- HTTP API ----------------

async function body(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) throw new BadRequest("request too large");
    chunks.push(c);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
}

const send = (res, code, data) => res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(data));

async function route(req, res) {
  const url = new URL(req.url, "http://agent");
  if (url.pathname === "/healthz") {
    await docker.ping();
    const images = Object.fromEntries(await Promise.all(Object.entries(IMAGES).map(async ([k, v]) => [k, await imageExists(v)])));
    return send(res, 200, { ok: true, images });
  }
  const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
  try {
    await jwtVerify(token, secret, { audience: "ec2-agent", issuer: "rivan-console" });
  } catch {
    return send(res, 401, { error: "unauthorized" });
  }
  const [root, id, sub] = url.pathname.split("/").filter(Boolean);
  const m = req.method;
  if (root === "volumes" && id && m === "DELETE") {
    if (!VOLUME.test(id)) throw new BadRequest("bad volume id");
    await docker.getImage(volumeImage(id)).remove({ force: true }).catch(() => {});
    return send(res, 200, { ok: true });
  }
  if ((root === "routers" || root === "attachments") && id === "sync" && m === "POST") {
    const b = await body(req);
    if (!ACCOUNT.test(b.accountId ?? "") || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(b.region ?? "") || !Array.isArray(b.items) || b.items.length > 100) throw new BadRequest("bad sync");
    for (const x of b.items) {
      if (root === "routers") checkRouter({ ...x, accountId: b.accountId });
      else checkAttachment({ ...x, accountId: b.accountId });
    }
    await syncDataPlane(root, b.accountId, b.region, b.items);
    return send(res, 200, { ok: true });
  }
  if ((root === "routers" || root === "attachments") && id && m === "GET") {
    if (!(root === "routers" ? ROUTER : DB).test(id)) throw new BadRequest("bad id");
    const st = dataPlaneState.get(id);
    return send(res, 200, { network: st ? (st.ok ? "applied" : "failed") : "pending", ...(st && !st.ok ? { message: st.message } : {}) });
  }
  if (root !== "instances") return send(res, 404, { error: "not found" });
  if (!id && m === "POST") {
    const s = await body(req);
    checkSpec(s);
    if ((await getContainer(s.id)).info || work.has(s.id)) throw new BadRequest("instance already exists");
    provision(s);
    return send(res, 202, { state: "creating" });
  }
  if (!ID.test(id ?? "")) throw new BadRequest("bad instance id");
  if (!sub && m === "GET") return send(res, 200, await status(id));
  if (!sub && m === "PUT") {
    const s = await body(req);
    checkSpec(s);
    if (s.id !== id) throw new BadRequest("id mismatch");
    await update(s);
    return send(res, 202, await status(id));
  }
  if (!sub && m === "DELETE") {
    await remove(id, url.searchParams.get("keepVolume"));
    return send(res, 200, { ok: true });
  }
  if (m === "POST" && ["start", "stop", "reboot"].includes(sub)) {
    const { container } = await getContainer(id);
    if (!container) throw new BadRequest("instance not found");
    const spec = loadSpec(id);
    if (spec) saveSpec({ ...spec, desiredState: sub === "stop" ? "stopped" : "running" });
    if (sub === "start") await container.start().catch((e) => { if (e.statusCode !== 304) throw e; });
    if (sub === "stop") await container.stop({ t: 10 }).catch((e) => { if (e.statusCode !== 304) throw e; });
    if (sub === "reboot") await container.restart({ t: 10 });
    // A (re)started container has a fresh network namespace: put the VPC rules back.
    if (sub !== "stop") await applyNetwork(id, true);
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: "not found" });
}

const handle = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    if (res.headersSent) return res.destroy(err);
    if (err instanceof BadRequest || err instanceof SyntaxError) return send(res, 400, { error: err.message });
    log("error", req.method, req.url, err.message);
    send(res, 500, { error: err.message });
  });

if (process.env.NODE_ENV !== "test") {
  if (!secretValue || secretValue.length < 16) {
    console.error("SESSION_SECRET must be set (same value as the web service).");
    process.exit(1);
  }
  for (const dir of ["instances", "routers", "attachments"]) fs.mkdirSync(path.join(DATA_DIR, dir), { recursive: true });
  http.createServer(handle(route)).listen(PORT, () => log(`Rivan EC2 agent listening on :${PORT}`));
  http.createServer(handle(imds)).listen(IMDS_PORT, () => log(`Instance metadata service listening on :${IMDS_PORT}`));
  let reconciling = false;
  setInterval(() => {
    if (reconciling) return;
    reconciling = true;
    reconcileNetworks().catch((err) => log("reconcile failed", err.message)).finally(() => { reconciling = false; });
  }, 10_000);
}
