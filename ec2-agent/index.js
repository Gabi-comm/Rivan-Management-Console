// Rivan EC2 agent
//
// Rivan Console ──HTTP + 60-second JWT──> this service ──Docker API──> rivanec2-<id> containers
//
// Every Linux EC2 instance is a container with sshd, running the AMI's image (see images/).
// Instances of one account share the Docker network rivan-ec2-<account>, where they and the
// account's RivanShell resolve each other by private DNS name (ip-10-0-1-25.<region>.compute.internal)
// and instance ID. Instances with a public IPv4 address also get a VM port in 22000-23999 for
// each inbound TCP port their security groups allow.
//
// The agent also serves the instance metadata service (IMDS) on :4301 of every account network.
// Containers reach it at http://169.254.169.254 (NAT set up at boot). Callers are identified by
// their source address, which instances can't spoof: NET_ADMIN and NET_RAW are dropped from
// their capability bounding set after boot. Role credentials come from the web app.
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
const networkName = (accountId) => `${NETWORK_PREFIX}${accountId}`;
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

/** The account network, with this agent attached as "instance-data" (IMDS). */
async function ensureNetwork(accountId) {
  const name = networkName(accountId);
  const nets = await docker.listNetworks({ filters: { name: [name] } });
  if (!nets.some((n) => n.Name === name))
    await docker.createNetwork({ Name: name, Driver: "bridge", Labels: { "rivan.role": "ec2", "rivan.account": accountId } });
  const net = docker.getNetwork(name);
  const info = await net.inspect();
  // A container's default hostname is its short ID; the network lists members by full ID.
  const self = os.hostname();
  const attached = Object.keys(info.Containers ?? {}).some((cid) => cid.startsWith(self));
  if (!attached) await net.connect({ Container: self, EndpointConfig: { Aliases: ["instance-data"] } }).catch((err) => { if (!/already exists/.test(err.message)) throw err; });
  // The account's RivanShell joins too, so `ssh ubuntu@ip-10-0-1-25.…compute.internal` works.
  const shell = docker.getContainer(`rivanshell-${accountId}`);
  if (await inspectOrNull(shell)) await net.connect({ Container: shell.id }).catch(() => {});
  return name;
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
  const network = await ensureNetwork(s.accountId);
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
    Labels: { "rivan.role": "ec2", "rivan.instance": s.id, "rivan.account": s.accountId },
    ExposedPorts: exposed,
    HostConfig: {
      Init: true,
      Memory: memMb * 1024 * 1024,
      MemorySwap: memMb * 1024 * 1024,
      NanoCpus: Math.round(cpus * 1e9),
      PidsLimit: 512,
      // NET_ADMIN is only for the boot-time IMDS NAT rule; the entrypoint drops it (and NET_RAW)
      // from the bounding set before anything else runs.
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
  if ((s.desiredState ?? "running") === "running") await container.start();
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
  const { container } = await getContainer(id);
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
}

async function status(id) {
  const w = work.get(id);
  const { info } = await getContainer(id);
  const ports = Object.entries(hostPortsOf(info)).map(([port, hostPort]) => ({ port: Number(port), hostPort }));
  if (w && w.phase !== "failed") return { state: w.phase, ports };
  if (!info) return w ? { state: "failed", message: w.message, ports } : { state: "deleted", ports };
  return { state: info.State.Running ? "running" : "stopped", ports, startedAt: info.State.StartedAt, exitCode: info.State.ExitCode };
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
  fs.mkdirSync(path.join(DATA_DIR, "instances"), { recursive: true });
  http.createServer(handle(route)).listen(PORT, () => log(`Rivan EC2 agent listening on :${PORT}`));
  http.createServer(handle(imds)).listen(IMDS_PORT, () => log(`Instance metadata service listening on :${IMDS_PORT}`));
}
