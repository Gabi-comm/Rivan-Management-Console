// Rivan EKS agent
//
// Rivan Console ──HTTP + 60-second JWT──> this service ──Docker API──> k3s containers
//
// Every EKS cluster is a k3s *server* container (rivaneks-<id>) that runs only the control
// plane (--disable-agent), so `kubectl get nodes` shows just the node-group nodes, like EKS.
// Every node-group node is a k3s *agent* container (rivaneks-<id>-<ng>-<n>). Everything joins
// the RivanShell network, so a cluster is reachable at https://rivaneks-<id>:6443 from there.
//
// Security notes:
//  • This service mounts /var/run/docker.sock (root-equivalent on the VM). It is internal
//    only: Nginx never routes to it, and every request needs a token signed with
//    SESSION_SECRET for audience "eks-agent".
//  • Containers run under the Sysbox runtime, never --privileged. Only when Sysbox is absent
//    AND EKS_ALLOW_PRIVILEGED=1 does the agent fall back to --privileged (trusted lab only).
//    With neither, it refuses to create anything.
//  • Pod Security Admission "baseline" is enforced cluster-wide (kube-system exempt).
//  • Images, flags and limits are fixed here. User input is limited to validated identifiers
//    and numbers; nothing user-supplied reaches a shell unquoted.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { PassThrough } from "node:stream";
import Docker from "dockerode";
import { jwtVerify } from "jose";

const PORT = Number(process.env.PORT || 4200);
const DATA_DIR = process.env.DATA_DIR || "/data";
const NETWORK = process.env.EKS_NETWORK || "rivanshell-net";
const [PORT_MIN, PORT_MAX] = (process.env.EKS_PUBLIC_PORTS || "21000-21099").split("-").map(Number);
const PUBLIC_HOST = (process.env.EKS_PUBLIC_HOST || "").trim();
const ALLOW_PRIVILEGED = process.env.EKS_ALLOW_PRIVILEGED === "1";
const NODE_MAX_MB = Number(process.env.EKS_NODE_MAX_MB || 1024);
const METRIC_POINTS = 24 * 60; // one sample a minute for 24 hours
const MAX_NODES_PER_GROUP = 10;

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
  const list = await docker.listContainers({ all: true, filters: { label: ["rivan.role=eks"] } });
  const ports = new Set();
  for (const c of list) {
    const inspect = await docker.getContainer(c.Id).inspect().catch(() => null);
    for (const b of Object.values(inspect?.HostConfig?.PortBindings ?? {})) for (const x of b ?? []) ports.add(Number(x.HostPort));
  }
  return ports;
}

async function pickPort(preferred) {
  const used = await usedPorts();
  if (preferred && !used.has(preferred)) return preferred;
  for (let p = PORT_MIN; p <= PORT_MAX; p++) if (!used.has(p)) return p;
  throw new Error("no free public ports left");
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
  fs.writeFileSync(specFile(spec.id), JSON.stringify(spec), { mode: 0o600 });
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

async function removeContainerAndVolume(name) {
  await docker.getContainer(name).remove({ force: true, v: true }).catch(() => {});
  await docker.getVolume(volumeFor(name)).remove({ force: true }).catch(() => {});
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
  work.set(spec.id, { phase: "creating" });
  try {
    const rt = await requireRuntime();
    await ensureNetwork();
    await ensureImage(VERSIONS[spec.version]);
    const hostPort = spec.public ? await pickPort() : null;
    await createServer(spec, rt.runtime, hostPort);
    await waitServerReady(spec);
    await applyAddons(spec);
    work.delete(spec.id);
    log("cluster ready", spec.id);
  } catch (err) {
    log("cluster create failed", spec.id, err.message);
    work.set(spec.id, { phase: "failed", message: err.message });
    await removeContainerAndVolume(serverName(spec.id));
  }
}

async function applyAddons(spec) {
  const container = docker.getContainer(serverName(spec.id));
  for (const [addon, deployment] of Object.entries(ADDON_DEPLOYMENTS)) {
    const want = spec.addons?.[addon] !== false;
    await kubectl(container, ["-n", "kube-system", "scale", `deployment/${deployment}`, `--replicas=${want ? 1 : 0}`], 20_000).catch(() => {});
  }
}

/** Recreate the control plane (and the nodes) for a version upgrade or a public-port change. */
async function modifyCluster(id, changes) {
  const spec = { ...loadSpec(id), ...changes };
  work.set(id, { phase: "updating" });
  try {
    const rt = await requireRuntime();
    const upgrading = changes.version && changes.version !== loadSpec(id).version;
    const name = serverName(id);
    const old = await inspectOrNull(name);
    const keepPort = hostPortOf(old);
    await ensureImage(VERSIONS[spec.version]);
    await docker.getContainer(name).remove({ force: true, v: false }).catch(() => {});
    const hostPort = spec.public ? await pickPort(keepPort ?? undefined) : null;
    await createServer(spec, rt.runtime, hostPort);
    await waitServerReady(spec);
    if (upgrading) {
      // Rolling replace of every node onto the new image; each keeps its volume.
      for (const n of await nodeContainers(id)) {
        await docker.getContainer(n.name).remove({ force: true, v: false }).catch(() => {});
        await createNode(spec, n.ng, n.index, rt.runtime, { memMb: n.memMb, cpus: n.cpus }, spec.version);
      }
    }
    saveSpec(spec);
    work.delete(id);
  } catch (err) {
    log("cluster modify failed", id, err.message);
    work.set(id, { phase: "failed", message: err.message });
  }
}

async function deleteCluster(id) {
  for (const n of await nodeContainers(id)) await removeContainerAndVolume(n.name);
  await removeContainerAndVolume(serverName(id));
  fs.rmSync(specFile(id), { force: true });
  for (const key of [...work.keys()]) if (key === id || key.startsWith(`${id}/`)) work.delete(key);
  for (const key of [...metrics.keys()]) if (key.startsWith(`rivaneks-${id}`)) metrics.delete(key);
}

async function clusterStatus(id) {
  const w = work.get(id);
  const info = await inspectOrNull(serverName(id));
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
  const memMb = Math.round(checkNumber(body.memMb, 256, NODE_MAX_MB, "node memory"));
  const cpus = checkNumber(body.cpus, 0.25, 8, "node CPUs");
  const version = checkVersion(body.version ?? spec.version);
  const key = `${id}/${ng}`;
  if (work.get(key)?.phase === "scaling") throw new Conflict("that node group is still changing");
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
          await removeContainerAndVolume(n.name);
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
  if (w?.phase === "failed") return { state: "failed", message: w.message, nodes: list };
  if (w?.phase === "scaling") return { state: "scaling", desired: w.desired, nodes: list };
  const down = list.some((n) => !n.ready);
  return { state: down ? "degraded" : "active", nodes: list };
}

async function deleteNodeGroup(id, ng) {
  const server = docker.getContainer(serverName(id));
  for (const n of await nodeContainers(id, ng)) {
    await kubectl(server, ["delete", "node", n.name, "--wait=false"], 15_000).catch(() => {});
    await removeContainerAndVolume(n.name);
  }
  work.delete(`${id}/${ng}`);
}

// ---------------- Kubeconfig ----------------

async function kubeconfig(id, server, contextName) {
  const spec = loadSpec(id);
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
  const url = new URL(server);
  // Only a host named in the certificate can be verified; anything else skips verification.
  const known = url.hostname === serverName(id) || spec.sans.includes(url.hostname);
  const clusterTls = known
    ? `    certificate-authority-data: ${Buffer.from(ca.stdout).toString("base64")}`
    : "    insecure-skip-tls-verify: true";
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
      const st = await docker.getContainer(c.Id).stats({ stream: false });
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
  if (url.pathname === "/healthz") {
    await docker.ping();
    return send(res, 200, { ok: true });
  }
  const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
  try {
    await jwtVerify(token, secret, { audience: "eks-agent", issuer: "rivan-console" });
  } catch {
    return send(res, 401, { error: "unauthorized" });
  }

  const parts = url.pathname.split("/").filter(Boolean); // ["clusters", id, "nodegroups", ng]
  const [root, id, sub, arg] = parts;
  const m = req.method;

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
    saveSpec(spec);
    await applyAddons(spec);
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

http
  .createServer((req, res) => {
    route(req, res).catch((err) => {
      if (res.headersSent || res.destroyed) { res.destroy(err); return; }
      if (err instanceof BadRequest || err instanceof SyntaxError) return send(res, 400, { error: err.message });
      if (err instanceof Conflict) return send(res, 409, { error: err.message });
      log("error", req.method, req.url, err.message);
      send(res, 500, { error: err.message });
    });
  })
  .listen(PORT, () => log(`Rivan EKS agent listening on :${PORT}`));
