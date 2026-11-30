// Rivan EKS agent
//
// Rivan Console â”€â”€HTTP + 60-second JWTâ”€â”€> this service â”€â”€Docker APIâ”€â”€> k3s containers
//
// Every EKS cluster is a k3s *server* container (rivaneks-<id>) that runs only the control
// plane (--disable-agent), so `kubectl get nodes` shows just the node-group nodes, like EKS.
// Every node-group node is a k3s *agent* container (rivaneks-<id>-<ng>-<n>). Everything joins
// the RivanShell network, so a cluster is reachable at https://rivaneks-<id>:6443 from there.
//
// Security notes:
//  â€¢ This service mounts /var/run/docker.sock (root-equivalent on the VM). It is internal
//    only: Nginx never routes to it, and every request needs a token signed with
//    SESSION_SECRET for audience "eks-agent".
//  â€¢ Containers run under the Sysbox runtime, never --privileged. Only when Sysbox is absent
//    AND EKS_ALLOW_PRIVILEGED=1 does the agent fall back to --privileged (trusted lab only).
//    With neither, it refuses to create anything.
//  â€¢ Pod Security Admission "baseline" is enforced cluster-wide (kube-system exempt).
//  â€¢ Images, flags and limits are fixed here. User input is limited to validated identifiers
//    and numbers; nothing user-supplied reaches a shell unquoted.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { PassThrough } from "node:stream";
import Docker from "dockerode";
import { jwtVerify, SignJWT } from "jose";

const PORT = Number(process.env.PORT || 4200);
const DATA_DIR = process.env.DATA_DIR || "/data";
const NETWORK = process.env.EKS_NETWORK || "rivanshell-net";
const [PORT_MIN, PORT_MAX] = (process.env.EKS_PUBLIC_PORTS || "21000-21099").split("-").map(Number);
const PUBLIC_HOST = (process.env.EKS_PUBLIC_HOST || "").trim();
const ALLOW_PRIVILEGED = process.env.EKS_ALLOW_PRIVILEGED === "1";
const NODE_MAX_MB = Number(process.env.EKS_NODE_MAX_MB || 1024);
const METRIC_POINTS = 24 * 60; // one sample a minute for 24 hours
const MAX_NODES_PER_GROUP = 10;
const NODE_MAX_CPUS = Number(process.env.EKS_NODE_MAX_CPUS || 2);
const reservedPorts = new Set();
let recovering = true;

const secretValue = process.env.SESSION_SECRET;
if (!secretValue || secretValue.length < 16) {
  console.error("SESSION_SECRET must be set (same value as the web service).");
  process.exit(1);
}
const secret = new TextEncoder().encode(secretValue);
const docker = new Docker({ socketPath: "/var/run/docker.sock" });
fs.mkdirSync(path.join(DATA_DIR, "clusters"), { recursive: true });

const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------------- Fixed catalog ----------------

/** One pinned k3s image per Kubernetes minor offered by the console. */
const VERSIONS = {
  "1.31": "rancher/k3s:v1.31.13-k3s1",
  "1.32": "rancher/k3s:v1.32.9-k3s1",
  "1.33": "rancher/k3s:v1.33.5-k3s1",
};

/** Add-ons that map to a k3s-bundled Deployment. kube-proxy is built into k3s (metadata only). */
const ADDON_DEPLOYMENTS = { coredns: "coredns", "metrics-server": "metrics-server" };

// ---------------- Validation ----------------

const ID = /^[a-z][a-z0-9]{3,30}$/; // cluster id, e.g. c3fa91c0b2d1
const NG = /^[a-z][a-z0-9]{3,30}$/; // node-group id, e.g. n3fa91c0
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const CTX = /^[A-Za-z0-9:/_.@=+-]{1,256}$/;

class BadRequest extends Error {}
class Conflict extends Error {}

function checkId(id, re = ID, what = "cluster id") {
  if (!re.test(id ?? "")) throw new BadRequest(`bad ${what}`);
  return id;
}
function checkVersion(v) {
  if (!VERSIONS[v]) throw new BadRequest("unsupported Kubernetes version");
  return v;
}
function checkNumber(n, min, max, what) {
  const x = Number(n);
  if (!Number.isFinite(x) || x < min || x > max) throw new BadRequest(`bad ${what}`);
  return x;
}

// ---------------- Names and paths ----------------

const serverName = (id) => `rivaneks-${id}`;
const nodeName = (id, ng, n) => `rivaneks-${id}-${ng}-${n}`;
const volumeFor = (containerName) => containerName;
const specFile = (id) => path.join(DATA_DIR, "clusters", `${id}.json`);

/** id -> { phase: "creating" | "updating" | "failed", message? }; "id/ng" -> same for node groups */
const work = new Map();
/** container name -> [{ t, cpu, memMb, memPct }] */
const metrics = new Map();

// ---------------- Runtime detection ----------------

let runtimeCache = { at: 0, value: null };
async function runtimeInfo() {
  if (runtimeCache.value && Date.now() - runtimeCache.at < 30_000) return runtimeCache.value;
  const info = await docker.info();
  const sysbox = Object.keys(info.Runtimes ?? {}).includes("sysbox-runc");
  const value = {
    sysbox,
    allowPrivileged: ALLOW_PRIVILEGED,
    runtime: sysbox ? "sysbox" : ALLOW_PRIVILEGED ? "privileged" : "none",
  };
  runtimeCache = { at: Date.now(), value };
  return value;
}

async function requireRuntime() {
  const r = await runtimeInfo();
  if (r.runtime === "none") {
    throw new Conflict("EKS is unavailable: the Sysbox runtime isn't installed (or set EKS_ALLOW_PRIVILEGED=1 for a trusted lab).");
  }
  return r;
}

// ---------------- Docker helpers ----------------

async function ensureNetwork() {
  const nets = await docker.listNetworks({ filters: { name: [NETWORK] } });
  if (!nets.some((n) => n.Name === NETWORK)) await docker.createNetwork({ Name: NETWORK, Driver: "bridge" });
  if (process.env.HOSTNAME) {
    const network = docker.getNetwork(NETWORK);
    const self = await docker.getContainer(process.env.HOSTNAME).inspect();
    if (!self.NetworkSettings.Networks[NETWORK]) await network.connect({ Container: self.Id, EndpointConfig: { Aliases: ["eks-auth"] } });
  }
}

async function ensureImage(image) {
  try {
    await docker.getImage(image).inspect();
  } catch {
    log("pulling", image);
    const stream = await docker.pull(image);
    await new Promise((resolve, reject) => docker.modem.followProgress(stream, (err) => (err ? reject(err) : resolve())));
  }
}

async function inspectOrNull(name) {
  try {
    return await docker.getContainer(name).inspect();
  } catch (err) {
    if (err.statusCode === 404) return null;
    throw err;
  }
}

async function usedPorts() {
  const list = await docker.listContainers({ all: true });
  const ports = new Set();
  for (const c of list) {
    const inspect = await docker.getContainer(c.Id).inspect().catch(() => null);
    for (const b of Object.values(inspect?.HostConfig?.PortBindings ?? {})) for (const x of b ?? []) ports.add(Number(x.HostPort));
  }
  return ports;
}

async function pickPort(preferred) {
  const used = await usedPorts();
  const candidates = [...(preferred ? [preferred] : []), ...Array.from({ length: PORT_MAX - PORT_MIN + 1 }, (_, i) => PORT_MIN + i)];
  for (const p of candidates) {
    if (p >= PORT_MIN && p <= PORT_MAX && !used.has(p) && !reservedPorts.has(p)) {
      reservedPorts.add(p); // reserve before yielding to another create/modify
      return p;
    }
  }
  throw new Conflict("no free public ports left");
}

function hostPortOf(info) {
  for (const b of Object.values(info?.HostConfig?.PortBindings ?? {})) for (const x of b ?? []) if (x.HostPort) return Number(x.HostPort);
  return null;
}

/** Run a command (argv, no shell) in a container. Returns { exitCode, stdout, stderr }. */
async function run(container, cmd, timeoutMs = 30_000) {
  const exec = await container.exec({ Cmd: cmd, AttachStdout: true, AttachStderr: true });
  const stream = await exec.start({ hijack: true, stdin: false });
  const out = [];
  const err = [];
  const o = new PassThrough();
  const e = new PassThrough();
  o.on("data", (c) => out.push(c));
  e.on("data", (c) => err.push(c));
  docker.modem.demuxStream(stream, o, e);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { stream.destroy(); reject(new Error("command timed out")); }, timeoutMs);
    stream.on("end", () => { clearTimeout(timer); resolve(); });
    stream.on("close", () => { clearTimeout(timer); resolve(); });
    stream.on("error", (x) => { clearTimeout(timer); reject(x); });
  });
  const { ExitCode } = await exec.inspect();
  return { exitCode: ExitCode, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() };
}

const KUBECTL = ["kubectl", "--kubeconfig", "/etc/rancher/k3s/k3s.yaml"];
const kubectl = (container, args, timeoutMs) => run(container, [...KUBECTL, ...args], timeoutMs);

// ---------------- Spec files ----------------

function saveSpec(spec) {
  const target = specFile(spec.id);
  fs.writeFileSync(`${target}.tmp`, JSON.stringify(spec), { mode: 0o600 });
  fs.renameSync(`${target}.tmp`, target);
}
function loadSpec(id) {
  try {
    return JSON.parse(fs.readFileSync(specFile(id), "utf8"));
  } catch {
    throw new BadRequest("cluster not found");
  }
}

// ---------------- Pod Security Admission ----------------

const PSA_FILE = `apiVersion: apiserver.config.k8s.io/v1
kind: AdmissionConfiguration
plugins:
  - name: PodSecurity
    configuration:
      apiVersion: pod-security.admission.config.k8s.io/v1
      kind: PodSecurityConfiguration
      defaults:
        enforce: baseline
        enforce-version: latest
        audit: baseline
        audit-version: latest
        warn: baseline
        warn-version: latest
      exemptions:
        usernames: []
        runtimeClasses: []
        namespaces: [kube-system]
`;

/**
 * A tar archive holding one file plus its parent directories, so the PSA config can be
 * placed in the container before it starts (putArchive does not create missing parents).
 */
function tarOfFile(path, content, mode = 0o444) {
  const parts = path.split("/");
  const blocks = [];
  for (let i = 1; i < parts.length; i++) blocks.push(tarHeader(parts.slice(0, i).join("/") + "/", 0, 0o755, "5"));
  const body = Buffer.from(content);
  blocks.push(tarHeader(path, body.length, mode, "0"), body, Buffer.alloc((512 - (body.length % 512)) % 512));
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

function tarHeader(name, size, mode, type) {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write(mode.toString(8).padStart(7, "0") + " ", 100);
  header.write("0000000 ", 108);
  header.write("0000000 ", 116);
  header.write(size.toString(8).padStart(11, "0") + " ", 124);
  header.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0") + " ", 136);
  header.write("        ", 148);
  header.write(type, 156);
  header.write("ustar " + "00", 257);
  let sum = 0;
  for (const b of header) sum += b;
  header.write(sum.toString(8).padStart(6, "0") + "  ", 148);
  return header;
}

// ---------------- Containers ----------------

function baseHostConfig(runtime) {
  return {
    NetworkMode: NETWORK,
    PidsLimit: 4096,
    RestartPolicy: { Name: "unless-stopped" },
    Tmpfs: { "/run": "", "/var/run": "" },
    ...(runtime === "sysbox" ? { Runtime: "sysbox-runc" } : { Privileged: true }),
  };
}

const labels = (spec, extra = {}) => ({ "rivan.role": "eks", "rivan.eks.cluster": spec.id, ...extra });

async function createServer(spec, runtime, hostPort) {
  const name = serverName(spec.id);
  const sans = ["--tls-san", name, ...spec.sans.flatMap((s) => ["--tls-san", s])];
  const container = await docker.createContainer({
    name,
    Image: VERSIONS[spec.version],
    Cmd: [
      "server",
      "--disable-agent",
      "--disable=traefik",
      "--disable=servicelb",
      "--write-kubeconfig-mode=600",
      "--kube-apiserver-arg=admission-control-config-file=/etc/rancher/k3s/psa.yaml",
      "--kube-apiserver-arg=authentication-token-webhook-config-file=/etc/rancher/k3s/token-webhook.yaml",
      "--kube-apiserver-arg=authentication-token-webhook-cache-ttl=0s",
      "--kube-apiserver-arg=authentication-token-webhook-version=v1beta1",
      ...sans,
    ],
    Env: [`K3S_TOKEN=${spec.token}`],
    Labels: labels(spec, { "rivan.eks.kind": "server" }),
    ExposedPorts: { "6443/tcp": {} },
    HostConfig: {
      ...baseHostConfig(runtime),
      Binds: [`${volumeFor(name)}:/var/lib/rancher/k3s`],
      PortBindings: hostPort ? { "6443/tcp": [{ HostPort: String(hostPort) }] } : {},
    },
  });
  // The PSA config goes in read-only (mode 0444) before the server starts.
  await container.putArchive(tarOfFile("etc/rancher/k3s/psa.yaml", PSA_FILE), { path: "/" });
  await container.putArchive(tarOfFile("etc/rancher/k3s/token-webhook.yaml", webhookConfig(spec.id), 0o600), { path: "/" });
  await container.start();
  return container;
}

async function createNode(spec, ng, index, runtime, size, version) {
  const name = nodeName(spec.id, ng, index);
  const memBytes = Math.round(size.memMb * 1024 * 1024);
  const container = await docker.createContainer({
    name,
    Image: VERSIONS[version],
    Cmd: ["agent"],
    Env: [`K3S_URL=https://${serverName(spec.id)}:6443`, `K3S_TOKEN=${spec.token}`, `K3S_NODE_NAME=${name}`],
    Labels: labels(spec, {
      "rivan.eks.kind": "node",
      "rivan.eks.ng": ng,
      "rivan.eks.mem": String(size.memMb),
      "rivan.eks.cpus": String(size.cpus),
      "rivan.eks.index": String(index),
    }),
    HostConfig: {
      ...baseHostConfig(runtime),
      Memory: memBytes,
      MemorySwap: memBytes,
      NanoCpus: Math.round(size.cpus * 1e9),
      Binds: [`${volumeFor(name)}:/var/lib/rancher/k3s`],
    },
  });
  await container.start();
  return container;
}

async function waitServerReady(spec, timeoutMs = 5 * 60_000) {
  const container = docker.getContainer(serverName(spec.id));
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const info = await container.inspect();
    if (!info.State.Running) throw new Error(`the control plane stopped while starting (exit code ${info.State.ExitCode})`);
    const r = await kubectl(container, ["get", "--raw=/readyz"], 10_000).catch(() => null);
    if (r && r.exitCode === 0) return;
    await new Promise((r2) => setTimeout(r2, 3000));
  }
  throw new Error("the control plane didn't become ready in time");
}

async function nodeContainers(id, ng) {
  const filters = { label: ["rivan.role=eks", `rivan.eks.cluster=${id}`, "rivan.eks.kind=node", ...(ng ? [`rivan.eks.ng=${ng}`] : [])] };
  const list = await docker.listContainers({ all: true, filters });
  return list.map((c) => ({
    name: c.Names[0].replace(/^\//, ""),
    id: c.Id,
    ng: c.Labels["rivan.eks.ng"],
    index: Number(c.Labels["rivan.eks.index"]),
    running: c.State === "running",
    memMb: Number(c.Labels["rivan.eks.mem"]),
    cpus: Number(c.Labels["rivan.eks.cpus"]),
    version: Object.entries(VERSIONS).find(([, img]) => img === c.Image)?.[0],
  }));
}

async function ignoreMissing(promise) {
  return promise.catch((err) => { if (err.statusCode !== 404) throw err; });
}
async function removeContainerAndVolume(name) {
  await ignoreMissing(docker.getContainer(name).remove({ force: true, v: true }));
  await ignoreMissing(docker.getVolume(volumeFor(name)).remove({ force: true }));
}

// Keep the name until both removals succeed: after a container is gone Docker can no
// longer discover its named volume from container labels on the next retry/restart.
async function removeManaged(id, name) {
  const spec = loadSpec(id);
  saveSpec({ ...spec, cleanup: [...new Set([...(spec.cleanup ?? []), name])] });
  await removeContainerAndVolume(name);
  const current = loadSpec(id);
  saveSpec({ ...current, cleanup: (current.cleanup ?? []).filter((n) => n !== name) });
}

/** Which nodes does Kubernetes report as Ready? name -> boolean */
async function readyNodes(id) {
  const container = docker.getContainer(serverName(id));
  const r = await kubectl(container, ["get", "nodes", "-o", "json"], 15_000).catch(() => null);
  const out = new Map();
  if (!r || r.exitCode !== 0) return out;
  for (const n of JSON.parse(r.stdout).items ?? []) {
    out.set(n.metadata.name, (n.status?.conditions ?? []).some((c) => c.type === "Ready" && c.status === "True"));
  }
  return out;
}

// ---------------- Cluster operations ----------------

async function provisionCluster(spec) {
  let hostPort;
  work.set(spec.id, { phase: "creating" });
  try {
    const rt = await requireRuntime();
    await ensureNetwork();
    await ensureImage(VERSIONS[spec.version]);
    const existing = await inspectOrNull(serverName(spec.id));
    hostPort = existing ? hostPortOf(existing) : spec.public ? await pickPort() : null;
    if (!existing) await createServer(spec, rt.runtime, hostPort);
    await waitServerReady(spec);
    await applyAddons(spec);
    saveSpec({ ...loadSpec(spec.id), operation: null, failure: null });
    work.delete(spec.id);
    log("cluster ready", spec.id);
  } catch (err) {
    log("cluster create failed", spec.id, err.message);
    work.set(spec.id, { phase: "failed", message: err.message });
    saveSpec({ ...loadSpec(spec.id), operation: "failed", failure: err.message });
    await removeManaged(spec.id, serverName(spec.id)).catch((cleanup) => log("cleanup failed", spec.id, cleanup.message));
  } finally {
    reservedPorts.delete(hostPort);
  }
}

async function applyAddons(spec) {
  const container = docker.getContainer(serverName(spec.id));
  for (const [addon, deployment] of Object.entries(ADDON_DEPLOYMENTS)) {
    const want = spec.addons?.[addon] !== false;
    let result;
    // /readyz can succeed before the bundled deployments have been installed.
    for (let attempt = 0; attempt < 40; attempt++) {
      result = await kubectl(container, ["-n", "kube-system", "scale", `deployment/${deployment}`, `--replicas=${want ? 1 : 0}`], 20_000);
      if (result.exitCode === 0) break;
      // kubectl reports either "NotFound" or 'deployments.apps "coredns" not found'.
      if (!/not ?found/i.test(result.stderr)) break;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `couldn't configure ${addon}`);
  }
}

/** Recreate the control plane (and the nodes) for a version upgrade or a public-port change. */
async function modifyCluster(id, changes) {
  const previous = loadSpec(id);
  const spec = { ...previous, ...changes, operation: "updating",
    upgradeNodes: previous.upgradeNodes || !!(changes.version && changes.version !== previous.version) };
  if (spec.upgradeNodes) spec.groups = Object.fromEntries(Object.entries(spec.groups ?? {}).map(([ng, group]) => [ng, { ...group, version: spec.version }]));
  saveSpec(spec); // durable intent, before replacing any containers
  let hostPort;
  work.set(id, { phase: "updating" });
  try {
    const rt = await requireRuntime();
    const upgrading = spec.upgradeNodes;
    const name = serverName(id);
    const old = await inspectOrNull(name);
    const keepPort = hostPortOf(old);
    await ensureImage(VERSIONS[spec.version]);
    await ignoreMissing(docker.getContainer(name).remove({ force: true, v: false }));
    hostPort = spec.public ? await pickPort(keepPort ?? undefined) : null;
    await createServer(spec, rt.runtime, hostPort);
    await waitServerReady(spec);
    if (upgrading) {
      // Rolling replace of every node onto the new image; each keeps its volume.
      for (const n of await nodeContainers(id)) {
        // Re-registration uses a new /etc/rancher/node password after recreation.
        // Delete the old Node and its k3s password secret first.
        const removed = await kubectl(docker.getContainer(name), ["delete", "node", n.name, "--ignore-not-found=true"], 30_000);
        if (removed.exitCode !== 0) throw new Error(removed.stderr || "couldn't remove old node registration");
        const password = await kubectl(docker.getContainer(name), ["-n", "kube-system", "delete", "secret", `${n.name}.node-password.k3s`, "--ignore-not-found=true"], 30_000);
        if (password.exitCode !== 0) throw new Error(password.stderr || "couldn't remove old node password");
        await ignoreMissing(docker.getContainer(n.name).remove({ force: true, v: false }));
        await createNode(spec, n.ng, n.index, rt.runtime, { memMb: n.memMb, cpus: n.cpus }, spec.version);
      }
    }
    await applyAddons(spec);
    saveSpec({ ...loadSpec(id), operation: null, upgradeNodes: false, failure: null });
    work.delete(id);
  } catch (err) {
    log("cluster modify failed", id, err.message);
    work.set(id, { phase: "failed", message: err.message });
    saveSpec({ ...spec, operation: "failed", failure: err.message });
  } finally {
    reservedPorts.delete(hostPort);
  }
}

async function deleteCluster(id) {
  saveSpec({ ...(fs.existsSync(specFile(id)) ? loadSpec(id) : { id, groups: {} }), operation: "deleting" });
  for (const name of loadSpec(id).cleanup ?? []) await removeManaged(id, name);
  for (const n of await nodeContainers(id)) await removeManaged(id, n.name);
  await removeManaged(id, serverName(id));
  fs.rmSync(specFile(id), { force: true });
  for (const key of [...work.keys()]) if (key === id || key.startsWith(`${id}/`)) work.delete(key);
  for (const key of [...metrics.keys()]) if (key.startsWith(`rivaneks-${id}`)) metrics.delete(key);
}

async function clusterStatus(id) {
  const w = work.get(id);
  const info = await inspectOrNull(serverName(id));
  const spec = fs.existsSync(specFile(id)) ? loadSpec(id) : null;
  if (w?.phase === "failed" || spec?.operation === "failed") return { state: "failed", message: w?.message ?? spec.failure, hostPort: hostPortOf(info) };
  if (w && w.phase !== "failed") return { state: w.phase, hostPort: hostPortOf(info) };
  if (!info) return w ? { state: "failed", message: w.message } : { state: "deleted" };
  if (!info.State.Running) return { state: "failed", message: "the control plane container isn't running", hostPort: hostPortOf(info) };
  const container = docker.getContainer(serverName(id));
  const ready = await kubectl(container, ["get", "--raw=/readyz"], 8_000).catch(() => null);
  if (!ready || ready.exitCode !== 0) return { state: "creating", hostPort: hostPortOf(info) };
  const ca = await run(container, ["cat", "/var/lib/rancher/k3s/server/tls/server-ca.crt"]).catch(() => null);
  return {
    state: "active",
    hostPort: hostPortOf(info),
    ca: ca?.exitCode === 0 ? Buffer.from(ca.stdout).toString("base64") : null,
    startedAt: info.State.StartedAt,
  };
}

// ---------------- Node groups ----------------

async function setNodeGroup(id, ng, body) {
  const spec = loadSpec(id);
  const desired = checkNumber(body.count, 0, MAX_NODES_PER_GROUP, "node count");
  if (!Number.isInteger(desired)) throw new BadRequest("node count must be an integer");
  const memMb = Math.round(checkNumber(body.memMb, 256, NODE_MAX_MB, "node memory"));
  const cpus = checkNumber(body.cpus, 0.25, NODE_MAX_CPUS, "node CPUs");
  const version = checkVersion(body.version ?? spec.version);
  const key = `${id}/${ng}`;
  if (work.get(key)?.phase === "scaling") throw new Conflict("that node group is still changing");
  saveSpec({ ...spec, groups: { ...spec.groups, [ng]: { count: desired, memMb, cpus, version } } });
  work.set(key, { phase: "scaling", desired });
  (async () => {
    try {
      const rt = await requireRuntime();
      await ensureNetwork();
      await ensureImage(VERSIONS[version]);
      const existing = (await nodeContainers(id, ng)).sort((a, b) => a.index - b.index);
      if (existing.length > desired) {
        // Drain from the highest index down.
        for (const n of existing.slice(desired).reverse()) {
          const server = docker.getContainer(serverName(id));
          await kubectl(server, ["delete", "node", n.name, "--wait=false"], 15_000).catch(() => {});
          await removeManaged(id, n.name);
        }
      } else {
        const used = new Set(existing.map((n) => n.index));
        for (let i = existing.length, idx = 0; i < desired; i++) {
          while (used.has(idx)) idx++;
          used.add(idx);
          await createNode(spec, ng, idx, rt.runtime, { memMb, cpus }, version);
        }
      }
      work.delete(key);
    } catch (err) {
      log("node group scale failed", key, err.message);
      work.set(key, { phase: "failed", message: err.message });
    }
  })();
}

async function nodeGroupStatus(id, ng) {
  const key = `${id}/${ng}`;
  const w = work.get(key);
  const nodes = await nodeContainers(id, ng);
  const ready = await readyNodes(id);
  const list = nodes.map((n) => ({ name: n.name, ready: n.running && ready.get(n.name) === true }));
  if (w?.phase === "failed") return { state: "failed", desired: loadSpec(id).groups?.[ng]?.count, message: w.message, nodes: list };
  if (w?.phase === "scaling") return { state: "scaling", desired: w.desired, nodes: list };
  const desired = loadSpec(id).groups?.[ng]?.count;
  const down = (desired !== undefined && list.length !== desired) || list.some((n) => !n.ready);
  return { state: down ? "degraded" : "active", desired, nodes: list };
}

async function deleteNodeGroup(id, ng) {
  const current = loadSpec(id);
  if (current.groups?.[ng]) saveSpec({ ...current, groups: { ...current.groups, [ng]: { ...current.groups[ng], count: 0 } } });
  const server = docker.getContainer(serverName(id));
  for (const name of loadSpec(id).cleanup ?? []) if (name.startsWith(`rivaneks-${id}-${ng}-`)) await removeManaged(id, name);
  for (const n of await nodeContainers(id, ng)) {
    await kubectl(server, ["delete", "node", n.name, "--wait=false"], 15_000).catch(() => {});
    await removeManaged(id, n.name);
  }
  const spec = loadSpec(id);
  const groups = { ...spec.groups };
  delete groups[ng];
  saveSpec({ ...spec, groups });
  work.delete(`${id}/${ng}`);
}

// ---------------- Kubeconfig ----------------

async function kubeconfig(id, server, contextName) {
  loadSpec(id);
  const container = docker.getContainer(serverName(id));
  const [cfg, ca] = await Promise.all([
    run(container, ["cat", "/etc/rancher/k3s/k3s.yaml"]),
    run(container, ["cat", "/var/lib/rancher/k3s/server/tls/server-ca.crt"]),
  ]);
  if (cfg.exitCode !== 0 || ca.exitCode !== 0) throw new Conflict("the cluster isn't ready yet");
  const grab = (key) => cfg.stdout.match(new RegExp(`${key}:\\s*(\\S+)`))?.[1];
  const cert = grab("client-certificate-data");
  const key = grab("client-key-data");
  if (!cert || !key) throw new Error("couldn't read the cluster credentials");
  // Keep verification enabled even when an operator changes the public hostname.
  // A missing SAN should fail closed rather than expose cluster-admin credentials.
  const clusterTls = `    certificate-authority-data: ${Buffer.from(ca.stdout).toString("base64")}`;
  return `apiVersion: v1
kind: Config
clusters:
- name: ${contextName}
  cluster:
    server: ${server}
${clusterTls}
users:
- name: ${contextName}
  user:
    client-certificate-data: ${cert}
    client-key-data: ${key}
contexts:
- name: ${contextName}
  context:
    cluster: ${contextName}
    user: ${contextName}
current-context: ${contextName}
preferences: {}
`;
}

// ---------------- Resources (read-only) ----------------

function age(ts) {
  if (!ts) return "";
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(ts)) / 1000));
  if (s < 120) return `${s}s`;
  if (s < 7200) return `${Math.floor(s / 60)}m`;
  if (s < 172800) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

async function resources(id) {
  const container = docker.getContainer(serverName(id));
  const get = async (kind) => {
    const r = await kubectl(container, ["get", kind, "-A", "-o", "json"], 20_000);
    if (r.exitCode !== 0) throw new Error(r.stderr.trim().slice(0, 200) || `kubectl get ${kind} failed`);
    return JSON.parse(r.stdout).items ?? [];
  };
  const [nodes, namespaces, pods, deployments, services] = await Promise.all(
    ["nodes", "namespaces", "pods", "deployments", "services"].map(get),
  );
  return {
    live: true,
    nodes: nodes.map((n) => ({
      name: n.metadata.name,
      status: (n.status?.conditions ?? []).some((c) => c.type === "Ready" && c.status === "True") ? "Ready" : "NotReady",
      roles: Object.keys(n.metadata.labels ?? {}).filter((l) => l.startsWith("node-role.kubernetes.io/")).map((l) => l.split("/")[1]).join(",") || "<none>",
      version: n.status?.nodeInfo?.kubeletVersion ?? "",
      age: age(n.metadata.creationTimestamp),
      cpu: n.status?.capacity?.cpu,
      memory: n.status?.capacity?.memory,
    })),
    namespaces: namespaces.map((n) => ({ name: n.metadata.name, status: n.status?.phase ?? "", age: age(n.metadata.creationTimestamp) })),
    pods: pods.map((p) => {
      const cs = p.status?.containerStatuses ?? [];
      return {
        namespace: p.metadata.namespace,
        name: p.metadata.name,
        ready: `${cs.filter((c) => c.ready).length}/${p.spec?.containers?.length ?? cs.length}`,
        status: p.metadata.deletionTimestamp ? "Terminating" : cs.find((c) => c.state?.waiting)?.state.waiting.reason ?? p.status?.phase ?? "",
        restarts: cs.reduce((s, c) => s + (c.restartCount ?? 0), 0),
        node: p.spec?.nodeName ?? "",
        age: age(p.metadata.creationTimestamp),
      };
    }),
    deployments: deployments.map((d) => ({
      namespace: d.metadata.namespace,
      name: d.metadata.name,
      ready: `${d.status?.readyReplicas ?? 0}/${d.spec?.replicas ?? 0}`,
      upToDate: d.status?.updatedReplicas ?? 0,
      available: d.status?.availableReplicas ?? 0,
      age: age(d.metadata.creationTimestamp),
    })),
    services: services.map((s) => ({
      namespace: s.metadata.namespace,
      name: s.metadata.name,
      type: s.spec?.type ?? "ClusterIP",
      clusterIp: s.spec?.clusterIP ?? "",
      ports: (s.spec?.ports ?? []).map((p) => `${p.port}/${p.protocol}`).join(","),
      age: age(s.metadata.creationTimestamp),
    })),
  };
}

// ---------------- Metrics ----------------

async function sampleMetrics() {
  try {
    const list = await docker.listContainers({ filters: { label: ["rivan.role=eks", "rivan.eks.kind=node"] } });
    for (const c of list) {
      const name = c.Names[0].replace(/^\//, "");
      const st = await docker.getContainer(c.Id).stats({ stream: false }).catch(() => null);
      // A node that is stopping or being removed reports stats without CPU data; skip it this round.
      if (!st?.cpu_stats?.cpu_usage) continue;
      const cpuDelta = st.cpu_stats.cpu_usage.total_usage - (st.precpu_stats.cpu_usage?.total_usage ?? 0);
      const sysDelta = (st.cpu_stats.system_cpu_usage ?? 0) - (st.precpu_stats.system_cpu_usage ?? 0);
      const cpus = st.cpu_stats.online_cpus || 1;
      const limitCpus = Number(c.Labels["rivan.eks.cpus"]) || cpus;
      const cpu = sysDelta > 0 ? Math.min(100, ((cpuDelta / sysDelta) * cpus * 100) / limitCpus) : 0;
      const memBytes = (st.memory_stats.usage ?? 0) - (st.memory_stats.stats?.inactive_file ?? 0);
      const limit = st.memory_stats.limit || 1;
      const series = metrics.get(name) ?? [];
      series.push({ t: Date.now(), cpu: +cpu.toFixed(2), memMb: +(memBytes / 1048576).toFixed(1), memPct: +((memBytes / limit) * 100).toFixed(1) });
      if (series.length > METRIC_POINTS) series.splice(0, series.length - METRIC_POINTS);
      metrics.set(name, series);
    }
  } catch (err) {
    log("metrics error", err.message);
  }
}
setInterval(sampleMetrics, 60_000);
setTimeout(sampleMetrics, 5_000);

// Auth transport: per-cluster HMAC bearer (never the session secret) inside the k3s
// kubeconfig, then a short-lived cluster-bound JWT from agent to web on Compose network.
const webhookBearer = (id) => crypto.createHmac("sha256", secretValue).update(`eks-token-review:${id}`).digest("base64url");
// The secret also goes in the URL path: Kubernetes' client won't send the bearer token over plain HTTP.
function webhookConfig(id) {
  return JSON.stringify({ apiVersion: "v1", kind: "Config", clusters: [{ name: "rivan", cluster: { server: `http://eks-auth:4200/token-review/${id}/${webhookBearer(id)}` } }],
    users: [{ name: "rivan", user: { token: webhookBearer(id) } }], contexts: [{ name: "rivan", context: { cluster: "rivan", user: "rivan" } }], "current-context": "rivan" });
}
const sameSecret = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
async function tokenReview(req, res, id, pathSecret) {
  checkId(id);
  const expected = webhookBearer(id);
  const header = String(req.headers.authorization ?? "");
  if (!sameSecret(header, `Bearer ${expected}`) && !(pathSecret && sameSecret(pathSecret, expected))) {
    log("token-review rejected", id, `header=${header ? "present" : "none"} path=${pathSecret ? "present" : "none"}`);
    return send(res, 401, { error: "unauthorized" });
  }
  const review = await body(req);
  const jwt = await new SignJWT({ clusterId: id }).setProtectedHeader({ alg: "HS256" }).setIssuer("rivan-eks-agent").setSubject("rivan-eks-agent").setAudience("eks-token-review").setIssuedAt().setExpirationTime("60s").sign(secret);
  const response = await fetch(`${process.env.EKS_WEB_URL || "http://web:3000"}/api/eks/token-review`, {
    method: "POST", headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body: JSON.stringify(review), signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("token verification unavailable");
  const result = await response.json();
  if (result.review?.status?.authenticated && result.bindings?.length) {
    const container = docker.getContainer(serverName(id));
    // Content-addressed grant groups make old bindings inert after revocation. Never delete
    // and recreate all bindings during authentication: concurrent requests would race.
    const items = result.bindings.map((b) => ({ apiVersion: "rbac.authorization.k8s.io/v1", kind: b.namespace ? "RoleBinding" : "ClusterRoleBinding",
      metadata: { name: `rivan-${b.group.split(":").at(-1)}`, ...(b.namespace ? { namespace: b.namespace } : {}), labels: { "rivan.eks.access": "true" } },
      roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "ClusterRole", name: b.role }, subjects: [{ kind: "Group", apiGroup: "rbac.authorization.k8s.io", name: b.group }] }));
    // A per-request file avoids overlapping putArchive writes across authentications.
    // Extract straight into the existing /tmp (no "tmp/" entry that would reset its permissions).
    // Under Sysbox, archive files appear owned by an unmapped user, so the file must be world-readable
    // for kubectl (container root) to open it. It holds only RBAC bindings, no secrets.
    const name = `eks-access-${crypto.randomUUID()}.json`, file = `tmp/${name}`;
    await container.putArchive(tarOfFile(name, JSON.stringify({ apiVersion: "v1", kind: "List", items }), 0o644), { path: "/tmp" });
    try {
      const applied = await kubectl(container, ["apply", "-f", `/${file}`]);
      if (applied.exitCode !== 0) throw new Error(`access bindings unavailable: ${(applied.stderr || applied.stdout || "").trim().slice(0, 300)}`);
    } finally { await run(container, ["rm", "-f", `/${file}`]).catch(() => {}); }
  }
  return send(res, 200, result.review);
}

// ---------------- HTTP ----------------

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
  const webhook = /^\/token-review\/([a-z][a-z0-9]{3,30})(?:\/([A-Za-z0-9_-]{20,100}))?$/.exec(url.pathname);
  if (webhook && req.method === "POST") return tokenReview(req, res, webhook[1], webhook[2]);
  if (url.pathname === "/healthz") {
    await docker.ping();
    return send(res, 200, { ok: true });
  }
  const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
  try {
    await jwtVerify(token, secret, { audience: "eks-agent", issuer: "rivan-console", subject: "rivan-console", algorithms: ["HS256"] });
  } catch {
    return send(res, 401, { error: "unauthorized" });
  }

  const parts = url.pathname.split("/").filter(Boolean); // ["clusters", id, "nodegroups", ng]
  const [root, id, sub, arg] = parts;
  const m = req.method;
  if (recovering && m !== "GET") throw new Conflict("the agent is recovering cluster operations");

  if (root === "info" && m === "GET") return send(res, 200, { ...(await runtimeInfo()), publicHost: PUBLIC_HOST || null });
  if (root !== "clusters") return send(res, 404, { error: "not found" });

  if (!id && m === "POST") {
    const b = await body(req);
    checkId(b.id);
    checkVersion(b.version);
    const sans = [...new Set([...(Array.isArray(b.sans) ? b.sans : []), ...(PUBLIC_HOST ? [PUBLIC_HOST] : [])])];
    for (const s of sans) if (!HOST.test(String(s))) throw new BadRequest("bad host name");
    if ((await inspectOrNull(serverName(b.id))) || work.has(b.id)) throw new BadRequest("cluster already exists");
    await requireRuntime();
    const spec = {
      id: b.id,
      operation: "creating",
      groups: {},
      version: b.version,
      public: !!b.public,
      sans,
      addons: { coredns: b.addons?.coredns !== false, "metrics-server": b.addons?.["metrics-server"] !== false },
      token: crypto.randomBytes(24).toString("base64url"),
    };
    saveSpec(spec);
    provisionCluster(spec);
    return send(res, 202, { state: "creating" });
  }
  checkId(id);
  // All cluster operations share one lifecycle lock, including node-group work.
  const busy = [...work.entries()].some(([key, value]) => (key === id || key.startsWith(`${id}/`)) && value.phase !== "failed");
  if (m !== "GET" && busy) throw new Conflict("the cluster or a node group is still changing");

  if (!sub && m === "GET") return send(res, 200, await clusterStatus(id));
  if (!sub && m === "DELETE") {
    await deleteCluster(id);
    return send(res, 200, { ok: true });
  }
  if (sub === "kubeconfig" && m === "GET") {
    const server = url.searchParams.get("server") ?? "";
    const name = url.searchParams.get("name") ?? id;
    if (!CTX.test(name)) throw new BadRequest("bad context name");
    let parsed;
    try { parsed = new URL(server); } catch { throw new BadRequest("bad server URL"); }
    if (parsed.protocol !== "https:" || !HOST.test(parsed.hostname)) throw new BadRequest("bad server URL");
    const yaml = await kubeconfig(id, `https://${parsed.host}`, name);
    return res.writeHead(200, { "Content-Type": "application/yaml" }).end(yaml);
  }
  if (sub === "modify" && m === "POST") {
    const b = await body(req);
    const changes = {};
    if (b.version !== undefined) changes.version = checkVersion(b.version);
    if (b.public !== undefined) changes.public = !!b.public;
    if (work.get(id)?.phase === "updating" || work.get(id)?.phase === "creating") throw new Conflict("the cluster is still changing");
    modifyCluster(id, changes);
    return send(res, 202, { state: "updating" });
  }
  if (sub === "resources" && m === "GET") return send(res, 200, await resources(id));
  if (sub === "metrics" && m === "GET") {
    const minutes = Math.min(1440, Math.max(5, Number(url.searchParams.get("minutes")) || 180));
    const since = Date.now() - minutes * 60_000;
    const out = {};
    for (const [name, series] of metrics) {
      if (name.startsWith(`rivaneks-${id}-`)) out[name] = series.filter((p) => p.t >= since);
    }
    return send(res, 200, out);
  }
  if (sub === "addons" && arg && m === "POST") {
    if (!ADDON_DEPLOYMENTS[arg]) throw new BadRequest("unsupported add-on");
    const b = await body(req);
    const spec = loadSpec(id);
    spec.addons = { ...spec.addons, [arg]: !!b.enabled };
    await applyAddons(spec);
    saveSpec(spec);
    return send(res, 200, { ok: true });
  }
  if (sub === "nodegroups" && arg) {
    checkId(arg, NG, "node group id");
    if (m === "PUT") {
      await setNodeGroup(id, arg, await body(req));
      return send(res, 202, { state: "scaling" });
    }
    if (m === "GET") return send(res, 200, await nodeGroupStatus(id, arg));
    if (m === "DELETE") {
      await deleteNodeGroup(id, arg);
      return send(res, 200, { ok: true });
    }
  }
  return send(res, 404, { error: "not found" });
}

// Resume durable intents after an agent restart. Existing containers are adopted.
async function recover() {
  await ensureNetwork();
  for (const file of fs.readdirSync(path.join(DATA_DIR, "clusters"))) {
    if (!file.endsWith(".json")) continue;
    const id = file.slice(0, -5);
    try {
      const spec = loadSpec(checkId(id));
      if (spec.operation === "deleting") { await deleteCluster(id); continue; }
      for (const name of spec.cleanup ?? []) await removeManaged(id, name);
      if (spec.operation === "failed") continue;
      if (spec.operation === "creating") await provisionCluster(spec);
      else if (spec.operation === "updating") await modifyCluster(id, {});
      else if (await inspectOrNull(serverName(id))) await applyAddons(spec);
      if (work.get(id)?.phase === "failed") continue;
      for (const [ng, group] of Object.entries(loadSpec(id).groups ?? {})) {
        await setNodeGroup(id, ng, group);
      }
    } catch (err) { log("recovery failed", id, err.message); }
  }
}

http
  .createServer((req, res) => {
    route(req, res).catch((err) => {
      if (res.headersSent || res.destroyed) { res.destroy(err); return; }
      if (err instanceof BadRequest || err instanceof SyntaxError) return send(res, 400, { error: err.message });
      if (err instanceof Conflict) return send(res, 409, { error: err.message });
      log("error", req.method, String(req.url).replace(/^(\/token-review\/[^/]+)\/.*/, "$1/<redacted>"), err.message);
      send(res, 500, { error: err.message });
    });
  })
  .listen(PORT, () => {
    log(`Rivan EKS agent listening on :${PORT}`);
    recover().catch((err) => log("recovery failed", err.message)).finally(() => { recovering = false; });
  });
