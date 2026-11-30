import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { addNotification } from "./console-data";
import { db } from "./db";
import {
  EKS_ADDONS, EKS_DEFAULT_VERSION, MAX_NODE_GROUP_SIZE, addonVersion, clusterRate, eksLimitConfig, findNodeType,
  findVersion, labMemoryMb, nextVersion, nodeTypeInfo, versionInfo,
} from "./eks-catalog";
import { EKS_SIMULATED, EksAgentError, eksAgent } from "./eks-agent";
import { EKS_ACCESS_POLICIES } from "./eks-types";
import type { EksAccessEntry, EksCreateAccessEntryInput, EksAccessScope } from "./eks-types";
import type {
  EksAddon, EksAddonName, EksAvailability, EksCatalog, EksCluster, EksClusterStatus, EksCreateClusterInput,
  EksCreateNodeGroupInput, EksEndpointAccess, EksLimits, EksMetrics, EksNode, EksNodeGroup, EksNodegroupStatus,
  EksResources, EksScaling, EksSupportType, EksTag, EksUpdate, EksUpdateClusterInput, EksUpdateNodeGroupInput, EksUpdateType,
} from "./eks-types";
import { hourlyRate } from "./pricing";
import type { VpcType } from "./vpc-catalog";
import { getResource, listResources, type VpcResource } from "./vpc-store";

/**
 * Rivan EKS metadata. Clusters, node groups and update records are rows in vpc_resources
 * (types eks-cluster, eks-nodegroup, eks-update); the Kubernetes clusters themselves run in the
 * eks-agent. Status settles lazily whenever a page or API route loads (see syncAccount).
 */

type Account = { id: string; accountId: string };
const T = (t: string) => t as VpcType;
const hex = (n: number) => randomBytes(Math.ceil(n / 2)).toString("hex").slice(0, n);
const list = (accountUuid: string, region: string, type: string) => listResources(accountUuid, region, T(type));

/** Simulation clock: how long a transitional state lasts when no agent runs the containers. */
export const SIM_MS = 8000;
const SIM_DELETE_MS = 4000;

// Serialize mutations across route bundles in the web process. In particular, a quota
// check and its agent call/row insert must not overlap another create or scale request.
const mutationState = globalThis as typeof globalThis & { eksMutationQueue?: Promise<unknown> };
function serialized<T extends unknown[], R>(fn: (...args: T) => Promise<R>): (...args: T) => Promise<R> {
  return (...args) => {
    const result = (mutationState.eksMutationQueue ?? Promise.resolve()).then(() => fn(...args));
    mutationState.eksMutationQueue = result.catch(() => {});
    return result;
  };
}

// ---------------- Errors ----------------

export type EksErrorCode =
  | "InvalidParameterException" | "ResourceNotFoundException" | "ResourceInUseException"
  | "ResourceLimitExceededException" | "ResourceUnavailableException" | "InvalidRequestException";

const STATUS: Record<EksErrorCode, number> = {
  InvalidParameterException: 400, InvalidRequestException: 400, ResourceNotFoundException: 404,
  ResourceInUseException: 409, ResourceLimitExceededException: 403, ResourceUnavailableException: 503,
};

/** An AWS-shaped EKS error. Routes turn it into { error, errors?, code } with the matching HTTP status. */
export class EksError extends Error {
  status: number;
  constructor(public code: EksErrorCode, message: string, public errors?: Record<string, string>) {
    super(message);
    this.status = STATUS[code];
  }
}
const invalid = (errors: Record<string, string>) => new EksError("InvalidParameterException", Object.values(errors)[0], errors);

// ---------------- Rows and meters ----------------

function insert(accountUuid: string, region: string, r: { id: string; type: string; name: string; vpcId: string | null; state: string; data: object }) {
  db.prepare(
    "INSERT INTO vpc_resources (id, account_id, region, type, name, vpc_id, state, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(r.id, accountUuid, region, r.type, r.name, r.vpcId, r.state, JSON.stringify(r.data), Date.now());
}
function save(accountUuid: string, r: VpcResource) {
  db.prepare("UPDATE vpc_resources SET name = ?, vpc_id = ?, state = ?, data = ? WHERE id = ? AND account_id = ?").run(
    r.name, r.vpcId, r.state, JSON.stringify(r.data), r.id, accountUuid,
  );
}
function patch(accountUuid: string, r: VpcResource, state: string | null, data: Record<string, unknown> = {}) {
  const next = { ...r, state: state ?? r.state, data: { ...r.data, ...data } };
  save(accountUuid, next);
  return next;
}
const remove = (accountUuid: string, id: string) => db.prepare("DELETE FROM vpc_resources WHERE account_id = ? AND id = ?").run(accountUuid, id);

function meter(accountUuid: string, id: string, service: string, type: string, name: string, region: string, rate: number) {
  db.prepare(
    `INSERT INTO resources (id, account_id, service, type, name, region, status, hourly_rate, started_at)
     VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
  ).run(id, accountUuid, service, type, name, region, rate, Date.now());
}
function stopMeters(accountUuid: string, prefix: string) {
  db.prepare("UPDATE resources SET stopped_at = ?, status = 'stopped' WHERE account_id = ? AND stopped_at IS NULL AND (id = ? OR id LIKE ?)").run(
    Date.now(), accountUuid, prefix, `${prefix}@%`,
  );
}
const startClusterMeter = (accountUuid: string, id: string, name: string, region: string, support: EksSupportType) =>
  meter(accountUuid, `${id}@${Date.now()}-${hex(8)}`, "Elastic Kubernetes Service", "EKS cluster", name, region, clusterRate(support, region));

/** Nodes are billed as EC2 instances of their type, one meter per node: <ng>:node:<n>. */
function syncNodeMeters(accountUuid: string, ng: VpcResource, desired: number) {
  const live = db.prepare("SELECT id FROM resources WHERE account_id = ? AND stopped_at IS NULL AND id LIKE ?").all(accountUuid, `${ng.id}:node:%`) as { id: string }[];
  const have = new Set(live.map((r) => Number(r.id.split(":node:")[1].split("@")[0])));
  const label = `${String(ng.data.clusterName)}/${ng.name}`;
  for (let i = 0; i < desired; i++) {
    if (!have.has(i)) meter(accountUuid, `${ng.id}:node:${i}@${Date.now()}-${hex(8)}`, "EC2 - Compute", "EKS node", `${label} node ${i + 1}`, ng.region, Number(ng.data.nodeHourlyRate));
  }
  for (const i of have) if (i >= desired) stopMeters(accountUuid, `${ng.id}:node:${i}`);
}
function stopNodeMetersFor(accountUuid: string, ngId: string) {
  db.prepare("UPDATE resources SET stopped_at = ?, status = 'stopped' WHERE account_id = ? AND stopped_at IS NULL AND id LIKE ?").run(Date.now(), accountUuid, `${ngId}:node:%`);
}

// ---------------- Availability and limits ----------------

let availabilityCache: { at: number; value: EksAvailability } | null = null;
export const resetEksAvailabilityCache = () => { availabilityCache = null; };

export async function getAvailability(): Promise<EksAvailability> {
  if (availabilityCache && Date.now() - availabilityCache.at < 10_000) return availabilityCache.value;
  const value = await computeAvailability();
  availabilityCache = { at: Date.now(), value };
  return value;
}

async function computeAvailability(): Promise<EksAvailability> {
  if (process.env.EKS_ENABLED === "0" || process.env.EKS_ENABLED === "false") {
    return { enabled: false, reason: "disabled", message: "EKS is turned off on this server (EKS_ENABLED=0).", runtime: "none", simulated: EKS_SIMULATED };
  }
  if (EKS_SIMULATED) {
    return { enabled: true, message: "EKS is running in simulation mode: clusters are recorded and billed, but no Kubernetes containers start.", runtime: "none", simulated: true };
  }
  if (!(await eksAgent.health())) {
    return { enabled: false, reason: "agent-unreachable", message: "EKS unavailable: the EKS agent isn't reachable. Check that the eks-agent service is running.", runtime: "none", simulated: false };
  }
  try {
    const info = await eksAgent.info();
    if (info.runtime === "none") {
      return {
        enabled: false, reason: "no-sysbox", runtime: "none", simulated: false,
        message: "EKS unavailable: install Sysbox on the server (see INSTALL.md), or set EKS_ALLOW_PRIVILEGED=1 for a trusted single-user lab.",
      };
    }
    return { enabled: true, message: info.runtime === "sysbox" ? "EKS is ready (Sysbox runtime)." : "EKS is ready (privileged fallback; trusted lab only).", runtime: info.runtime, simulated: false };
  } catch {
    return { enabled: false, reason: "agent-unreachable", message: "EKS unavailable: the EKS agent didn't answer.", runtime: "none", simulated: false };
  }
}

async function requireAvailable() {
  const a = await getAvailability();
  if (!a.enabled) throw new EksError("ResourceUnavailableException", a.message);
}

const count = (sql: string, ...args: (string | number)[]) => (db.prepare(sql).get(...args) as { n: number }).n;

/** Desired nodes summed over node groups (JSON scaling.desiredSize). */
function nodeTotal(accountUuid?: string) {
  const sql = `SELECT COALESCE(SUM(json_extract(data, '$.scaling.desiredSize')), 0) AS n FROM vpc_resources WHERE type = 'eks-nodegroup'${accountUuid ? " AND account_id = ?" : ""}`;
  return accountUuid ? count(sql, accountUuid) : count(sql);
}

export function getLimits(accountUuid: string): EksLimits {
  const cfg = eksLimitConfig();
  return {
    ...cfg,
    usage: {
      clusters: count("SELECT COUNT(*) AS n FROM vpc_resources WHERE account_id = ? AND type = 'eks-cluster'", accountUuid),
      nodes: nodeTotal(accountUuid),
      nodesTotal: nodeTotal(),
    },
  };
}

function checkNodeLimits(accountUuid: string, addNodes: number) {
  if (addNodes <= 0) return;
  const l = getLimits(accountUuid);
  if (l.usage.nodes + addNodes > l.nodesPerAccount) {
    throw new EksError("ResourceLimitExceededException", `You've reached the limit of ${l.nodesPerAccount} EKS nodes per account (${l.usage.nodes} in use).`);
  }
  if (l.usage.nodesTotal + addNodes > l.nodesTotal) {
    throw new EksError("ResourceLimitExceededException", `This lab server has reached its limit of ${l.nodesTotal} EKS nodes in total. Try again after others free some up.`);
  }
}

export async function getCatalog(account: Account, region: string): Promise<EksCatalog & { availability: EksAvailability }> {
  return {
    versions: versionInfo(region),
    addons: EKS_ADDONS,
    instanceTypes: nodeTypeInfo(region),
    endpointAccess: ["private", "public", "public-and-private"],
    maxNodeGroupSize: MAX_NODE_GROUP_SIZE,
    limits: getLimits(account.id),
    availability: await getAvailability(),
  };
}

// ---------------- Validation helpers ----------------

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const ROLE_ARN = /^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/;
const ACCESS: EksEndpointAccess[] = ["private", "public", "public-and-private"];

export function cleanEksTags(input: unknown): EksTag[] {
  if (input !== undefined && !Array.isArray(input)) throw invalid({ tags: "Tags must be a list." });
  const raw = Array.isArray(input) ? input : [];
  if (raw.length > 50) throw invalid({ tags: "You can add up to 50 tags." });
  const seen = new Set<string>();
  return raw.map((t: Partial<EksTag>, i) => {
    const key = String(t?.key ?? "").trim();
    const value = String(t?.value ?? "").trim();
    if (!key) throw invalid({ [`tag${i}`]: "Tag key is required." });
    if (key.length > 128) throw invalid({ [`tag${i}`]: "Keys can be up to 128 characters." });
    if (key.toLowerCase().startsWith("aws:")) throw invalid({ [`tag${i}`]: "Keys can't start with aws:." });
    if (value.length > 256) throw invalid({ [`tag${i}`]: "Values can be up to 256 characters." });
    if (seen.has(key)) throw invalid({ [`tag${i}`]: "Keys must be unique." });
    seen.add(key);
    return { key, value };
  });
}

function cleanScaling(raw: Partial<EksScaling> | undefined): EksScaling {
  const min = Number(raw?.minSize ?? 1);
  const max = Number(raw?.maxSize ?? 2);
  const desired = Number(raw?.desiredSize ?? min);
  const errors: Record<string, string> = {};
  if (![min, max, desired].every(Number.isInteger)) errors.scaling = "Minimum, maximum and desired size must be whole numbers.";
  else if (min < 0) errors.minSize = "Minimum size can't be negative.";
  else if (max < 1) errors.maxSize = "Maximum size must be at least 1.";
  else if (max > MAX_NODE_GROUP_SIZE) errors.maxSize = `Maximum size can be at most ${MAX_NODE_GROUP_SIZE}.`;
  else if (min > max) errors.minSize = "Minimum size can't be larger than maximum size.";
  else if (desired < min || desired > max) errors.desiredSize = "Desired size must be between the minimum and maximum size.";
  if (Object.keys(errors).length) throw invalid(errors);
  return { minSize: min, maxSize: max, desiredSize: desired };
}

const clusterRows = (accountUuid: string, region: string) => list(accountUuid, region, "eks-cluster");
const groupRows = (accountUuid: string, clusterId: string) =>
  (db.prepare("SELECT id FROM vpc_resources WHERE account_id = ? AND type = 'eks-nodegroup' AND json_extract(data, '$.clusterId') = ? ORDER BY created_at").all(accountUuid, clusterId) as { id: string }[])
    .map((r) => getResource(accountUuid, r.id)!)
    .filter(Boolean);

function clusterByName(accountUuid: string, region: string, name: string): VpcResource {
  const c = clusterRows(accountUuid, region).find((r) => r.name === name);
  if (!c) throw new EksError("ResourceNotFoundException", `No cluster found for name: ${name}.`);
  return c;
}
function groupByName(accountUuid: string, cluster: VpcResource, name: string): VpcResource {
  const g = groupRows(accountUuid, cluster.id).find((r) => r.name === name);
  if (!g) throw new EksError("ResourceNotFoundException", `No node group found for name: ${name}.`);
  return g;
}

function recordUpdate(account: Account, region: string, cluster: VpcResource, type: EksUpdateType, description: string, nodegroupName?: string) {
  const id = `eks-upd-${hex(17)}`;
  insert(account.id, region, {
    id, type: "eks-update", name: cluster.name, vpcId: null, state: "InProgress",
    data: { clusterId: cluster.id, clusterName: cluster.name, type, description, nodegroupName: nodegroupName ?? null },
  });
  return id;
}
function finishUpdates(accountUuid: string, region: string, clusterId: string, nodegroupName: string | null, ok: boolean, message?: string) {
  for (const u of list(accountUuid, region, "eks-update")) {
    if (u.data.clusterId !== clusterId || u.state !== "InProgress") continue;
    if ((u.data.nodegroupName ?? null) !== nodegroupName) continue;
    patch(accountUuid, u, ok ? "Successful" : "Failed", ok ? {} : { errorMessage: message ?? "The update failed." });
  }
}

// ---------------- Views ----------------

export type ViewContext = { publicHost: string };

const arnOf = (account: Account, region: string, name: string) => `arn:aws:eks:${region}:${account.accountId}:cluster/${name}`;
const privateEndpoint = (id: string) => `https://rivaneks-${id}:6443`;

function toGroup(account: Account, g: VpcResource, nodes: EksNode[]): EksNodeGroup {
  const d = g.data;
  return {
    name: g.name,
    id: g.id,
    arn: `arn:aws:eks:${g.region}:${account.accountId}:nodegroup/${String(d.clusterName)}/${g.name}/${g.id}`,
    clusterName: String(d.clusterName),
    status: g.state as EksNodegroupStatus,
    version: String(d.version),
    instanceType: String(d.instanceType),
    subnetIds: (d.subnetIds as string[]) ?? [],
    nodeRole: String(d.nodeRole),
    scaling: d.scaling as EksScaling,
    nodes,
    tags: (d.tags as EksTag[]) ?? [],
    createdAt: g.createdAt,
    failureMessage: (d.failure as string | null) ?? null,
    nodeHourlyRate: Number(d.nodeHourlyRate),
  };
}

function simNodes(clusterId: string, g: VpcResource): EksNode[] {
  const want = (g.data.scaling as EksScaling).desiredSize;
  return Array.from({ length: g.state === "DELETING" || g.state === "CREATE_FAILED" ? 0 : want }, (_, i) => ({
    name: `rivaneks-${clusterId}-${g.id}-${i}`, ready: g.state === "ACTIVE" || g.state === "UPDATING", cpuPercent: null, memMb: null, memPercent: null,
  }));
}

async function liveNodes(clusterId: string, g: VpcResource): Promise<EksNode[]> {
  if (EKS_SIMULATED || g.data.simulated) return simNodes(clusterId, g);
  try {
    const s = await eksAgent.nodeGroupStatus(clusterId, g.id);
    return s.nodes.map((n) => ({ name: n.name, ready: n.ready, cpuPercent: null, memMb: null, memPercent: null }));
  } catch {
    return [];
  }
}

function toCluster(account: Account, c: VpcResource, ctx: ViewContext, groups: VpcResource[]): EksCluster {
  const d = c.data;
  const access = d.endpointAccess as EksEndpointAccess;
  const active = c.state === "ACTIVE" || c.state === "UPDATING";
  const publicPort = (d.hostPort as number | null) ?? null;
  const publicUrl = d.simulated
    ? `https://${c.id}.gr7.${c.region}.eks.rivan.internal`
    : publicPort ? `https://${String(d.publicHost || ctx.publicHost)}:${publicPort}` : null;
  const wantsPublic = access !== "private";
  return {
    name: c.name,
    id: c.id,
    arn: arnOf(account, c.region, c.name),
    region: c.region,
    status: c.state as EksClusterStatus,
    version: String(d.version),
    supportType: d.supportType as EksSupportType,
    platformVersion: "eks.1",
    roleArn: String(d.roleArn),
    vpcId: c.vpcId ?? "",
    subnetIds: (d.subnetIds as string[]) ?? [],
    securityGroupIds: (d.securityGroupIds as string[]) ?? [],
    endpointAccess: access,
    endpoint: active ? (wantsPublic && publicUrl ? publicUrl : privateEndpoint(c.id)) : null,
    privateEndpoint: privateEndpoint(c.id),
    publicPort: wantsPublic ? publicPort : null,
    certificateAuthority: active ? ((d.ca as string | null) ?? null) : null,
    addons: (d.addons as EksAddon[]) ?? [],
    tags: (d.tags as EksTag[]) ?? [],
    nodeGroupCount: groups.length,
    nodeCount: groups.reduce((s, g) => s + (g.state === "DELETING" ? 0 : (g.data.scaling as EksScaling).desiredSize), 0),
    createdAt: c.createdAt,
    failureMessage: (d.failure as string | null) ?? null,
    hourlyRate: clusterRate(d.supportType as EksSupportType, c.region),
    simulated: !!d.simulated,
    accessConfig: accessConfig(c),
  };
}

const toUpdate = (u: VpcResource): EksUpdate => ({
  id: u.id,
  type: u.data.type as EksUpdateType,
  status: u.state as EksUpdate["status"],
  description: String(u.data.description ?? ""),
  createdAt: u.createdAt,
  ...(u.data.nodegroupName ? { nodegroupName: String(u.data.nodegroupName) } : {}),
  ...(u.data.errorMessage ? { errorMessage: String(u.data.errorMessage) } : {}),
});

// ---------------- Status sync ----------------

const inflight = new Set<string>(); // background agent deletes in progress

/** Bring transitional clusters and node groups up to date with the agent (or the simulation clock). */
async function syncAccountImpl(account: Account, region: string): Promise<void> {
  for (const c of clusterRows(account.id, region)) {
    await syncCluster(account, region, c).catch(() => {});
  }
}

async function syncCluster(account: Account, region: string, c: VpcResource) {
  const groups = groupRows(account.id, c.id);
  for (const g of groups) await syncGroup(account, region, c, g).catch(() => {});
  if (!["CREATING", "UPDATING", "DELETING", "ACTIVE"].includes(c.state)) return;
  const since = Number(c.data.stateSince ?? c.createdAt);
  if (c.data.simulated || EKS_SIMULATED) {
    if (c.state === "DELETING") {
      if (Date.now() - since > SIM_DELETE_MS) finalizeClusterDelete(account, region, c);
    } else if (Date.now() - since > SIM_MS) {
      settleClusterActive(account, region, c, null, null);
      if (c.state === "CREATING") addNotification(account.id, "eks", `EKS cluster ${c.name} is active.`);
    }
    return;
  }
  if (c.state === "DELETING") {
    if (inflight.has(c.id)) return;
    const s = await eksAgent.clusterStatus(c.id);
    if (s.state === "deleted") finalizeClusterDelete(account, region, c);
    else startAgentDelete(account, region, c);
    return;
  }
  const s = await eksAgent.clusterStatus(c.id);
  if (s.state === "active" && c.state !== "ACTIVE") {
    settleClusterActive(account, region, c, s.ca ?? null, s.hostPort ?? null);
    if (c.state === "CREATING") addNotification(account.id, "eks", `EKS cluster ${c.name} is active.`);
  } else if (s.state === "failed" || s.state === "deleted") {
    const message = s.message ?? "The cluster control plane was lost.";
    patch(account.id, c, "FAILED", { failure: message });
    stopMeters(account.id, c.id);
    finishUpdates(account.id, region, c.id, null, false, message);
    addNotification(account.id, "eks", `EKS cluster ${c.name} failed: ${message}`);
  }
}

function settleClusterActive(account: Account, region: string, c: VpcResource, ca: string | null, hostPort: number | null) {
  const simulated = !!c.data.simulated || EKS_SIMULATED;
  const wantsPublic = c.data.endpointAccess !== "private";
  patch(account.id, c, "ACTIVE", {
    ca: simulated ? (c.data.ca ?? Buffer.from(`-----BEGIN CERTIFICATE-----\nsimulated-${c.id}\n-----END CERTIFICATE-----\n`).toString("base64")) : ca,
    hostPort: wantsPublic ? hostPort : null,
    failure: null,
  });
  finishUpdates(account.id, region, c.id, null, true);
}

async function syncGroup(account: Account, region: string, c: VpcResource, g: VpcResource) {
  const since = Number(g.data.stateSince ?? g.createdAt);
  const sim = !!g.data.simulated || EKS_SIMULATED;
  if (sim) {
    if (g.state === "DELETING" && Date.now() - since > SIM_DELETE_MS) {
      stopNodeMetersFor(account.id, g.id);
      remove(account.id, g.id);
    }
    else if ((g.state === "CREATING" || g.state === "UPDATING") && Date.now() - since > SIM_MS) {
      patch(account.id, g, "ACTIVE", { failure: null });
      finishUpdates(account.id, region, c.id, g.name, true);
    }
    return;
  }
  if (g.state === "DELETING") {
    if (inflight.has(g.id)) return;
    startAgentGroupDelete(account, c, g);
    return;
  }
  if (!["CREATING", "UPDATING", "ACTIVE", "DEGRADED"].includes(g.state)) return;
  if (c.state !== "ACTIVE" && c.state !== "UPDATING") return;
  const s = await eksAgent.nodeGroupStatus(c.id, g.id);
  const was = g.state;
  if (s.state === "scaling") return;
  // Once an operation ends, bill the containers that actually exist, including a
  // partial scale failure, rather than continuing to charge for missing nodes.
  if (s.desired !== undefined) syncNodeMeters(account.id, g, s.nodes.length);
  if (s.state === "failed") {
    const message = s.message ?? "Nodes failed to start.";
    if (was === "CREATING") {
      patch(account.id, g, "CREATE_FAILED", { failure: message });
      if (s.desired === undefined) stopNodeMetersFor(account.id, g.id);
    } else patch(account.id, g, "DEGRADED", { failure: message });
    finishUpdates(account.id, region, c.id, g.name, false, message);
    return;
  }
  const desired = (g.data.scaling as EksScaling).desiredSize;
  if (s.state === "active" && s.desired !== undefined && s.nodes.length !== desired) {
    patch(account.id, g, "DEGRADED", { failure: "Node count differs from the desired size. Apply the scaling configuration again." });
    return;
  }
  if (s.state === "active" && was !== "ACTIVE") {
    patch(account.id, g, "ACTIVE", { failure: null });
    finishUpdates(account.id, region, c.id, g.name, true);
    if (was === "CREATING") addNotification(account.id, "eks", `EKS node group ${g.name} is active.`);
  } else if (s.state === "degraded" && was === "ACTIVE") {
    patch(account.id, g, "DEGRADED", { failure: "One or more nodes aren't Ready." });
  } else if (s.state === "degraded" && was === "CREATING") {
    // Still joining: keep waiting.
  }
}

function finalizeClusterDelete(account: Account, region: string, c: VpcResource) {
  stopMeters(account.id, c.id);
  remove(account.id, c.id);
  for (const u of list(account.id, region, "eks-update").filter((x) => x.data.clusterId === c.id)) remove(account.id, u.id);
  addNotification(account.id, "eks", `Deleted EKS cluster ${c.name}.`);
}

function startAgentDelete(account: Account, region: string, c: VpcResource) {
  if (inflight.has(c.id)) return;
  inflight.add(c.id);
  eksAgent.deleteCluster(c.id)
    .then(() => finalizeClusterDelete(account, region, c))
    .catch((err: unknown) => {
      const row = getResource(account.id, c.id);
      if (row) patch(account.id, row, "FAILED", { failure: err instanceof Error ? err.message : "Deleting the cluster failed." });
    })
    .finally(() => inflight.delete(c.id));
}

function startAgentGroupDelete(account: Account, c: VpcResource, g: VpcResource) {
  if (inflight.has(g.id)) return;
  inflight.add(g.id);
  eksAgent.deleteNodeGroup(c.id, g.id)
    .then(() => { stopNodeMetersFor(account.id, g.id); remove(account.id, g.id); })
    .catch((err: unknown) => {
      const row = getResource(account.id, g.id);
      if (row) patch(account.id, row, "DELETE_FAILED", { failure: err instanceof Error ? err.message : "Deleting the node group failed." });
    })
    .finally(() => inflight.delete(g.id));
}

// ---------------- Reads ----------------

export async function listClusters(account: Account, region: string, ctx: ViewContext): Promise<EksCluster[]> {
  await syncAccount(account, region);
  return clusterRows(account.id, region).map((c) => toCluster(account, c, ctx, groupRows(account.id, c.id)));
}

export async function describeCluster(account: Account, region: string, name: string, ctx: ViewContext) {
  await syncAccount(account, region);
  const c = clusterByName(account.id, region, name);
  const groups = groupRows(account.id, c.id);
  const updates = list(account.id, region, "eks-update").filter((u) => u.data.clusterId === c.id).map(toUpdate);
  return {
    cluster: toCluster(account, c, ctx, groups),
    nodeGroups: await Promise.all(groups.map(async (g) => toGroup(account, g, await liveNodes(c.id, g)))),
    updates,
  };
}

export async function listNodeGroups(account: Account, region: string, name: string): Promise<EksNodeGroup[]> {
  await syncAccount(account, region);
  const c = clusterByName(account.id, region, name);
  return Promise.all(groupRows(account.id, c.id).map(async (g) => toGroup(account, g, await liveNodes(c.id, g))));
}

export async function describeNodeGroup(account: Account, region: string, name: string, ng: string): Promise<EksNodeGroup> {
  await syncAccount(account, region);
  const c = clusterByName(account.id, region, name);
  const g = groupByName(account.id, c, ng);
  return toGroup(account, g, await liveNodes(c.id, g));
}

// ---------------- Create cluster ----------------

async function createClusterImpl(account: Account, region: string, input: EksCreateClusterInput, ctx: ViewContext): Promise<EksCluster> {
  const errors: Record<string, string> = {};
  const name = String(input.name ?? "").trim();
  if (!NAME.test(name)) errors.name = "Use 1 to 100 letters, numbers, hyphens and underscores, starting with a letter or number.";
  const version = input.version ?? EKS_DEFAULT_VERSION;
  const vInfo = findVersion(version);
  if (!vInfo) errors.version = "Choose a Kubernetes version.";
  const roleArn = String(input.roleArn ?? "").trim() || `arn:aws:iam::${account.accountId}:role/rivan-eks-cluster-role`;
  if (!ROLE_ARN.test(roleArn)) errors.roleArn = "Enter an IAM role ARN like arn:aws:iam::123456789012:role/eks-cluster-role.";
  const access = input.endpointAccess ?? "public-and-private";
  if (!ACCESS.includes(access)) errors.endpointAccess = "Choose private, public, or public and private.";
  const addonsIn = input.addons ?? EKS_ADDONS.filter((a) => a.default).map((a) => a.name);
  if (!Array.isArray(addonsIn) || addonsIn.some((a) => !EKS_ADDONS.some((x) => x.name === a))) errors.addons = "Choose add-ons from the list.";
  if (Object.keys(errors).length) throw invalid(errors);
  const tags = cleanEksTags(input.tags);

  if (clusterRows(account.id, region).some((c) => c.name === name)) {
    throw invalid({ name: `A cluster named ${name} already exists in this Region.` });
  }

  const vpc = getResource(account.id, String(input.vpcId ?? ""));
  if (!vpc || vpc.type !== "vpc" || vpc.region !== region) throw invalid({ vpcId: "Choose a VPC." });
  const subnetIds = [...new Set(Array.isArray(input.subnetIds) ? input.subnetIds.map(String) : [])];
  const subnets = subnetIds.map((id) => getResource(account.id, id));
  if (subnets.some((s) => !s || s.type !== "subnet" || s.vpcId !== vpc.id)) throw invalid({ subnetIds: "Choose subnets in the selected VPC." });
  if (new Set(subnets.map((s) => String(s!.data.az))).size < 2) {
    throw invalid({ subnetIds: "Choose at least two subnets in different Availability Zones." });
  }
  const sgIn = Array.isArray(input.securityGroupIds) ? input.securityGroupIds.map(String) : [];
  const securityGroupIds = sgIn.length ? sgIn : vpc.data.defaultSecurityGroupId ? [String(vpc.data.defaultSecurityGroupId)] : [];
  for (const sg of securityGroupIds) {
    const g = getResource(account.id, sg);
    if (!g || g.type !== "sg" || g.vpcId !== vpc.id) throw invalid({ securityGroupIds: "Choose security groups in the selected VPC." });
  }

  const limits = getLimits(account.id);
  if (limits.usage.clusters >= limits.clustersPerAccount) {
    throw new EksError("ResourceLimitExceededException", `You've reached the limit of ${limits.clustersPerAccount} EKS cluster${limits.clustersPerAccount === 1 ? "" : "s"} per account.`);
  }
  await requireAvailable();

  if (input.accessConfig && (input.accessConfig.authenticationMode && !["API", "API_AND_CONFIG_MAP"].includes(input.accessConfig.authenticationMode) || input.accessConfig.bootstrapClusterCreatorAdminPermissions !== undefined && typeof input.accessConfig.bootstrapClusterCreatorAdminPermissions !== "boolean")) throw invalid({ accessConfig: "Invalid authentication mode or bootstrap permission." });
  const id = `c${hex(11)}`;
  const selected = new Set<EksAddonName>(["vpc-cni", ...(addonsIn as EksAddonName[])]);
  const now = Date.now();
  const addons: EksAddon[] = EKS_ADDONS.filter((a) => selected.has(a.name)).map((a) => ({
    name: a.name, version: addonVersion(a.name, version), status: "ACTIVE", fixed: a.fixed, createdAt: now,
  }));
  const simulated = EKS_SIMULATED;
  if (!simulated) {
    await eksAgent.createCluster({
      id, version, public: access !== "private", sans: ctx.publicHost ? [ctx.publicHost] : [],
      addons: { coredns: selected.has("coredns"), "metrics-server": selected.has("metrics-server") },
    });
  }
  insert(account.id, region, {
    id, type: "eks-cluster", name, vpcId: vpc.id, state: "CREATING",
    data: {
      version, supportType: vInfo!.supportType, roleArn, subnetIds, securityGroupIds, endpointAccess: access, addons, tags, publicHost: ctx.publicHost,
      accessConfig: { authenticationMode: input.accessConfig?.authenticationMode ?? "API_AND_CONFIG_MAP", bootstrapClusterCreatorAdminPermissions: input.accessConfig?.bootstrapClusterCreatorAdminPermissions !== false },
      accessEntries: input.accessConfig?.bootstrapClusterCreatorAdminPermissions === false ? [] : [creatorEntry(account, name, region)],
      ca: null, hostPort: null, failure: null, simulated, stateSince: now, ownerId: account.accountId,
    },
  });
  startClusterMeter(account.id, id, name, region, vInfo!.supportType);
  addNotification(account.id, "eks", `Creating EKS cluster ${name} (Kubernetes ${version}).`);
  const row = getResource(account.id, id)!;
  return toCluster(account, row, ctx, []);
}

// ---------------- Update / delete cluster ----------------

async function updateClusterImpl(account: Account, region: string, name: string, input: EksUpdateClusterInput, ctx: ViewContext) {
  await syncAccountImpl(account, region);
  const c = clusterByName(account.id, region, name);
  if (input.tags !== undefined) patch(account.id, c, null, { tags: cleanEksTags(input.tags) });
  const row = getResource(account.id, c.id)!;
  let updateId: string | null = null;
  const changesState = (input.version !== undefined && input.version !== row.data.version) ||
    (input.endpointAccess !== undefined && input.endpointAccess !== row.data.endpointAccess);
  if (changesState && row.state !== "ACTIVE") {
    throw new EksError("ResourceInUseException", `The cluster is ${row.state}. Wait until it is ACTIVE to update it.`);
  }
  const live = !EKS_SIMULATED && !row.data.simulated;
  const agentChanges: { version?: string; public?: boolean } = {};
  const data: Record<string, unknown> = { stateSince: Date.now() };
  const descriptions: [EksUpdateType, string][] = [];
  if (input.version !== undefined && input.version !== row.data.version) {
    const target = findVersion(String(input.version));
    if (!target) throw invalid({ version: "Choose a supported Kubernetes version." });
    if (nextVersion(String(row.data.version)) !== target.version) {
      throw invalid({ version: `You can only upgrade one minor version at a time (from ${String(row.data.version)} to ${nextVersion(String(row.data.version)) ?? "none: this is the newest version"}).` });
    }
    agentChanges.version = target.version;
    data.version = target.version;
    data.supportType = target.supportType;
    descriptions.push(["VersionUpdate", `Upgrade Kubernetes from ${String(row.data.version)} to ${target.version}.`]);
  }
  if (input.endpointAccess !== undefined && input.endpointAccess !== row.data.endpointAccess) {
    if (!ACCESS.includes(input.endpointAccess)) throw invalid({ endpointAccess: "Choose private, public, or public and private." });
    const wasPublic = row.data.endpointAccess !== "private";
    data.endpointAccess = input.endpointAccess;
    if ((input.endpointAccess !== "private") !== wasPublic) agentChanges.public = input.endpointAccess !== "private";
    descriptions.push(["EndpointAccessUpdate", `Change endpoint access to ${input.endpointAccess}.`]);
  }
  if (!descriptions.length) {
    return { cluster: toCluster(account, getResource(account.id, c.id)!, ctx, groupRows(account.id, c.id)), update: null };
  }
  if (live && Object.keys(agentChanges).length) await eksAgent.modifyCluster(c.id, agentChanges);
  const next = patch(account.id, row, "UPDATING", data);
  for (const [type, text] of descriptions) updateId = recordUpdate(account, region, next, type, text);
  if (data.version) {
    for (const g of groupRows(account.id, c.id)) patch(account.id, g, null, { version: data.version });
    stopMeters(account.id, c.id);
    startClusterMeter(account.id, c.id, c.name, region, data.supportType as EksSupportType);
    addNotification(account.id, "eks", `Upgrading EKS cluster ${c.name} to Kubernetes ${String(data.version)}.`);
  }
  return {
    cluster: toCluster(account, getResource(account.id, c.id)!, ctx, groupRows(account.id, c.id)),
    update: toUpdate(getResource(account.id, updateId!)!),
  };
}

async function deleteClusterImpl(account: Account, region: string, name: string) {
  await syncAccountImpl(account, region);
  const c = clusterByName(account.id, region, name);
  if (groupRows(account.id, c.id).length) {
    throw new EksError("ResourceInUseException", "Cluster has nodegroups attached. Delete the node groups first.");
  }
  if (!["ACTIVE", "FAILED"].includes(c.state)) {
    throw new EksError("ResourceInUseException", `The cluster is ${c.state}. Wait until it is ACTIVE (or FAILED) to delete it.`);
  }
  const next = patch(account.id, c, "DELETING", { stateSince: Date.now() });
  if (!EKS_SIMULATED && !c.data.simulated) startAgentDelete(account, region, next);
}

// ---------------- Node groups ----------------

async function createNodeGroupImpl(account: Account, region: string, clusterName: string, input: EksCreateNodeGroupInput) {
  await syncAccountImpl(account, region);
  const c = clusterByName(account.id, region, clusterName);
  const errors: Record<string, string> = {};
  const name = String(input.name ?? "").trim();
  if (!NAME.test(name) || name.length > 63) errors.name = "Use 1 to 63 letters, numbers, hyphens and underscores, starting with a letter or number.";
  const type = findNodeType(String(input.instanceType ?? ""));
  if (!type) errors.instanceType = "Choose an instance type.";
  const nodeRole = String(input.nodeRole ?? "").trim() || `arn:aws:iam::${account.accountId}:role/rivan-eks-node-role`;
  if (!ROLE_ARN.test(nodeRole)) errors.nodeRole = "Enter an IAM role ARN like arn:aws:iam::123456789012:role/eks-node-role.";
  if (Object.keys(errors).length) throw invalid(errors);
  const scaling = cleanScaling(input.scaling);
  const tags = cleanEksTags(input.tags);
  if (c.state !== "ACTIVE") throw new EksError("ResourceInUseException", `The cluster is ${c.state}. Wait until it is ACTIVE to add node groups.`);
  if (groupRows(account.id, c.id).some((g) => g.name === name)) throw invalid({ name: `A node group named ${name} already exists in this cluster.` });
  const clusterSubnets = (c.data.subnetIds as string[]) ?? [];
  if (input.subnetIds !== undefined && !Array.isArray(input.subnetIds)) throw invalid({ subnetIds: "Subnets must be a list." });
  const subnetIds = [...new Set(input.subnetIds?.length ? input.subnetIds.map(String) : clusterSubnets)];
  if (!subnetIds.length || subnetIds.some((s) => !clusterSubnets.includes(s))) throw invalid({ subnetIds: "Choose subnets that belong to the cluster." });
  checkNodeLimits(account.id, scaling.desiredSize);
  await requireAvailable();

  const id = `n${hex(7)}`;
  const nodeRate = hourlyRate(`ec2:${type!.name}`, region);
  const simulated = EKS_SIMULATED || !!c.data.simulated;
  if (!simulated) {
    await eksAgent.setNodeGroup(c.id, id, {
      count: scaling.desiredSize, memMb: labMemoryMb(type!.memoryGiB), cpus: Math.min(type!.vcpu, nodeMaxCpus()), version: String(c.data.version),
    });
  }
  insert(account.id, region, {
    id, type: "eks-nodegroup", name, vpcId: c.vpcId, state: "CREATING",
    data: {
      clusterId: c.id, clusterName: c.name, instanceType: type!.name, subnetIds, nodeRole, scaling, version: c.data.version, tags,
      nodeHourlyRate: nodeRate, failure: null, simulated, stateSince: Date.now(),
    },
  });
  const row = getResource(account.id, id)!;
  syncNodeMeters(account.id, row, scaling.desiredSize);
  addNotification(account.id, "eks", `Creating node group ${name} in cluster ${c.name} (${scaling.desiredSize} × ${type!.name}).`);
  return { nodeGroup: toGroup(account, row, simNodes(c.id, row)) };
}

const nodeMaxCpus = () => Math.max(1, Number(process.env.EKS_NODE_MAX_CPUS) || 2);

async function updateNodeGroupImpl(account: Account, region: string, clusterName: string, ngName: string, input: EksUpdateNodeGroupInput) {
  await syncAccountImpl(account, region);
  const c = clusterByName(account.id, region, clusterName);
  const g = groupByName(account.id, c, ngName);
  if (input.tags !== undefined) patch(account.id, g, null, { tags: cleanEksTags(input.tags) });
  let row = getResource(account.id, g.id)!;
  let updateId: string | null = null;
  if (input.scaling !== undefined) {
    if (!["ACTIVE", "DEGRADED"].includes(row.state)) {
      throw new EksError("ResourceInUseException", `The node group is ${row.state}. Wait until it is ACTIVE to change its scaling.`);
    }
    if (c.state !== "ACTIVE") throw new EksError("ResourceInUseException", `The cluster is ${c.state}. Wait until it is ACTIVE.`);
    const scaling = cleanScaling(input.scaling);
    const old = row.data.scaling as EksScaling;
    const reconcile = row.state === "DEGRADED";
    if (reconcile || scaling.desiredSize !== old.desiredSize || scaling.minSize !== old.minSize || scaling.maxSize !== old.maxSize) {
      checkNodeLimits(account.id, scaling.desiredSize - old.desiredSize);
      const type = findNodeType(String(row.data.instanceType))!;
      if (!EKS_SIMULATED && !row.data.simulated && (reconcile || scaling.desiredSize !== old.desiredSize)) {
        await requireAvailable();
        await eksAgent.setNodeGroup(c.id, g.id, {
          count: scaling.desiredSize, memMb: labMemoryMb(type.memoryGiB), cpus: Math.min(type.vcpu, nodeMaxCpus()), version: String(row.data.version),
        });
      }
      row = patch(account.id, row, reconcile || scaling.desiredSize !== old.desiredSize ? "UPDATING" : row.state, { scaling, stateSince: Date.now() });
      syncNodeMeters(account.id, row, scaling.desiredSize);
      updateId = recordUpdate(account, region, c, "ScalingConfigUpdate",
        `Change scaling of ${ngName} to min ${scaling.minSize}, max ${scaling.maxSize}, desired ${scaling.desiredSize}.`, ngName);
      if (row.state !== "UPDATING") finishUpdates(account.id, region, c.id, ngName, true);
    }
  }
  const out = getResource(account.id, g.id)!;
  return {
    nodeGroup: toGroup(account, out, await liveNodes(c.id, out)),
    updates: updateId ? [toUpdate(getResource(account.id, updateId)!)] : [],
  };
}

async function deleteNodeGroupImpl(account: Account, region: string, clusterName: string, ngName: string) {
  await syncAccountImpl(account, region);
  const c = clusterByName(account.id, region, clusterName);
  const g = groupByName(account.id, c, ngName);
  if (["CREATING", "UPDATING", "DELETING"].includes(g.state)) {
    throw new EksError("ResourceInUseException", `The node group is ${g.state}. Wait until it finishes to delete it.`);
  }
  const next = patch(account.id, g, "DELETING", { stateSince: Date.now() });
  if (!EKS_SIMULATED && !g.data.simulated) startAgentGroupDelete(account, c, next);
  addNotification(account.id, "eks", `Deleting node group ${ngName} in cluster ${clusterName}.`);
}

// ---------------- Add-ons ----------------

export async function listAddons(account: Account, region: string, name: string) {
  await syncAccount(account, region);
  const c = clusterByName(account.id, region, name);
  return { addons: (c.data.addons as EksAddon[]) ?? [], catalog: EKS_ADDONS };
}

async function installAddonImpl(account: Account, region: string, name: string, addon: string) {
  await syncAccountImpl(account, region);
  const c = clusterByName(account.id, region, name);
  const item = EKS_ADDONS.find((a) => a.name === addon);
  if (!item) throw invalid({ name: "Choose an add-on from the list." });
  if (c.state !== "ACTIVE") throw new EksError("ResourceInUseException", `The cluster is ${c.state}. Wait until it is ACTIVE to change add-ons.`);
  const addons = (c.data.addons as EksAddon[]) ?? [];
  if (addons.some((a) => a.name === item.name)) throw new EksError("ResourceInUseException", `Add-on ${item.name} is already installed.`);
  if (!EKS_SIMULATED && !c.data.simulated && (item.name === "coredns" || item.name === "metrics-server")) {
    await eksAgent.setAddon(c.id, item.name, true);
  }
  patch(account.id, c, null, { addons: [...addons, { name: item.name, version: addonVersion(item.name, String(c.data.version)), status: "ACTIVE", fixed: item.fixed, createdAt: Date.now() }] });
  recordUpdate(account, region, c, "AddonUpdate", `Install add-on ${item.name}.`);
  finishUpdates(account.id, region, c.id, null, true);
  return { addons: (getResource(account.id, c.id)!.data.addons as EksAddon[]) ?? [], catalog: EKS_ADDONS };
}

async function removeAddonImpl(account: Account, region: string, name: string, addon: string) {
  await syncAccountImpl(account, region);
  const c = clusterByName(account.id, region, name);
  const item = EKS_ADDONS.find((a) => a.name === addon);
  if (!item) throw new EksError("ResourceNotFoundException", `No add-on found for name: ${addon}.`);
  if (item.fixed) throw invalid({ name: `${item.name} is required and can't be removed.` });
  if (c.state !== "ACTIVE") throw new EksError("ResourceInUseException", `The cluster is ${c.state}. Wait until it is ACTIVE to change add-ons.`);
  const addons = (c.data.addons as EksAddon[]) ?? [];
  if (!addons.some((a) => a.name === item.name)) throw new EksError("ResourceNotFoundException", `Add-on ${item.name} isn't installed.`);
  if (!EKS_SIMULATED && !c.data.simulated && (item.name === "coredns" || item.name === "metrics-server")) {
    await eksAgent.setAddon(c.id, item.name, false);
  }
  patch(account.id, c, null, { addons: addons.filter((a) => a.name !== item.name) });
  recordUpdate(account, region, c, "AddonUpdate", `Remove add-on ${item.name}.`);
  finishUpdates(account.id, region, c.id, null, true);
  return { addons: (getResource(account.id, c.id)!.data.addons as EksAddon[]) ?? [], catalog: EKS_ADDONS };
}

// ---------------- Kubeconfig, resources, metrics ----------------

export async function getKubeconfig(account: Account, region: string, name: string, ctx: ViewContext): Promise<string> {
  await syncAccount(account, region);
  const c = clusterByName(account.id, region, name);
  if (!["ACTIVE", "UPDATING"].includes(c.state)) {
    throw new EksError("ResourceUnavailableException", `The cluster is ${c.state}. The kubeconfig is available once it is ACTIVE.`);
  }
  const cluster = toCluster(account, c, ctx, []);
  const context = cluster.arn;
  if (EKS_SIMULATED || c.data.simulated) {
    return [
      "# Simulated cluster: there is no real API server behind this file.",
      "apiVersion: v1", "kind: Config", "clusters:", `- name: ${context}`, "  cluster:", `    server: ${cluster.endpoint}`, "    insecure-skip-tls-verify: true",
      "users:", `- name: ${context}`, "  user:", "    token: simulated", "contexts:", `- name: ${context}`, "  context:", `    cluster: ${context}`, `    user: ${context}`,
      `current-context: ${context}`, "",
    ].join("\n");
  }
  try {
    return await eksAgent.kubeconfig(c.id, cluster.endpoint ?? cluster.privateEndpoint, context);
  } catch (err) {
    throw agentToEks(err);
  }
}

export async function getResources(account: Account, region: string, name: string): Promise<EksResources> {
  const empty = (message: string): EksResources => ({ live: false, message, nodes: [], namespaces: [], pods: [], deployments: [], services: [] });
  await syncAccount(account, region);
  const c = clusterByName(account.id, region, name);
  if (EKS_SIMULATED || c.data.simulated) return empty("Simulation mode: no Kubernetes containers are running, so there are no live resources.");
  if (!["ACTIVE", "UPDATING"].includes(c.state)) return empty(`The cluster is ${c.state}.`);
  try {
    return await eksAgent.resources(c.id);
  } catch (err) {
    return empty(err instanceof Error ? err.message : "Couldn't read the cluster resources.");
  }
}

export async function getMetrics(account: Account, region: string, name: string, minutes: number): Promise<EksMetrics> {
  const c = clusterByName(account.id, region, name);
  if (EKS_SIMULATED || c.data.simulated || !["ACTIVE", "UPDATING"].includes(c.state)) return {};
  try {
    return await eksAgent.metrics(c.id, Math.min(1440, Math.max(5, minutes || 180)));
  } catch {
    return {};
  }
}

/** Turn an agent failure into an EksError so routes return a clean message. */
export function agentToEks(err: unknown): EksError | unknown {
  if (err instanceof EksAgentError) {
    return new EksError(err.status === 409 ? "ResourceInUseException" : err.status === 400 ? "InvalidRequestException" : "ResourceUnavailableException", err.message);
  }
  return err;
}

export const syncAccount = serialized(syncAccountImpl);

export const createCluster = serialized(createClusterImpl);

export const updateCluster = serialized(updateClusterImpl);

export const deleteCluster = serialized(deleteClusterImpl);

export const createNodeGroup = serialized(createNodeGroupImpl);

export const updateNodeGroup = serialized(updateNodeGroupImpl);

export const deleteNodeGroup = serialized(deleteNodeGroupImpl);

export const installAddon = serialized(installAddonImpl);

export const removeAddon = serialized(removeAddonImpl);


function accessConfig(c: VpcResource) {
  return (c.data.accessConfig ?? { authenticationMode: "API_AND_CONFIG_MAP", bootstrapClusterCreatorAdminPermissions: true }) as NonNullable<EksCluster["accessConfig"]>;
}
function newEntry(account: Account, name: string, region: string, input: EksCreateAccessEntryInput): EksAccessEntry {
  const now = Date.now();
  return { principalArn: input.principalArn, accessEntryArn: `arn:aws:eks:${region}:${account.accountId}:access-entry/${name}/${hex(24)}`,
    clusterName: name, username: input.username ?? input.principalArn, kubernetesGroups: input.kubernetesGroups ?? [],
    type: "STANDARD", tags: input.tags ?? {}, createdAt: now, modifiedAt: now, associatedAccessPolicies: [] };
}
function creatorEntry(account: Account, name: string, region: string) {
  const entry = newEntry(account, name, region, { principalArn: `arn:aws:iam::${account.accountId}:root` });
  entry.associatedAccessPolicies.push({ policyArn: EKS_ACCESS_POLICIES[0].arn, accessScope: { type: "cluster" }, associatedAt: entry.createdAt, modifiedAt: entry.createdAt });
  return entry;
}
function entriesOf(account: Account, c: VpcResource): EksAccessEntry[] {
  if (Array.isArray(c.data.accessEntries)) return c.data.accessEntries as EksAccessEntry[];
  // Durable one-time migration for Wave 1 clusters. Never re-bootstrap a deleted creator entry.
  const entries = accessConfig(c).bootstrapClusterCreatorAdminPermissions ? [creatorEntry(account, c.name, c.region)] : [];
  patch(account.id, c, null, { accessEntries: entries });
  c.data.accessEntries = entries;
  return entries;
}
export function listAccessEntries(account: Account, region: string, name: string) {
  return entriesOf(account, clusterByName(account.id, region, name));
}
export function describeAccessEntry(account: Account, region: string, name: string, principal: string) {
  const entry = listAccessEntries(account, region, name).find((e) => e.principalArn === principal);
  if (!entry) throw new EksError("ResourceNotFoundException", "Access entry not found.");
  return entry;
}
export const createAccessEntry = serialized(async (account: Account, region: string, name: string, input: EksCreateAccessEntryInput) => {
  const c = clusterByName(account.id, region, name);
  const entries = entriesOf(account, c);
  if (!new RegExp(`^arn:aws:iam::${account.accountId}:(root|user/[^\\s]+|role/[^\\s]+)$`).test(input.principalArn ?? "")) throw invalid({ principalArn: "Use an IAM principal ARN belonging to this account." });
  if (input.type && input.type !== "STANDARD") throw invalid({ type: "Only STANDARD access entries are supported." });
  if (input.username !== undefined && (typeof input.username !== "string" || !input.username || /^(system:|eks:|aws:|amazon:|iam:)/.test(input.username))) throw invalid({ username: "Invalid Kubernetes username." });
  if (input.kubernetesGroups !== undefined && (!Array.isArray(input.kubernetesGroups) || input.kubernetesGroups.some((g) => typeof g !== "string" || !g || g.startsWith("system:") || g.startsWith("rivan:")))) throw invalid({ kubernetesGroups: "Invalid Kubernetes groups." });
  const tags = Object.fromEntries(cleanEksTags(Object.entries(input.tags ?? {}).map(([key, value]) => ({ key, value })) ).map((t) => [t.key, t.value]));
  if (entries.some((e) => e.principalArn === input.principalArn)) throw new EksError("ResourceInUseException", "Access entry already exists.");
  const entry = newEntry(account, name, region, { ...input, tags });
  patch(account.id, c, null, { accessEntries: [...entries, entry] });
  return entry;
});
export const deleteAccessEntry = serialized(async (account: Account, region: string, name: string, principal: string) => {
  describeAccessEntry(account, region, name, principal);
  const c = clusterByName(account.id, region, name);
  patch(account.id, c, null, { accessEntries: entriesOf(account, c).filter((e) => e.principalArn !== principal) });
});
export const associateAccessPolicy = serialized(async (account: Account, region: string, name: string, principal: string, policyArn: string, scope: EksAccessScope | null) => {
  const c = clusterByName(account.id, region, name);
  const entries = entriesOf(account, c);
  const entry = describeAccessEntry(account, region, name, principal);
  if (!EKS_ACCESS_POLICIES.some((p) => p.arn === policyArn)) throw invalid({ policyArn: "Unknown EKS access policy." });
  if (scope && (scope.type !== "cluster" && scope.type !== "namespace" || scope.type === "namespace" && (!Array.isArray(scope.namespaces) || !scope.namespaces.length || scope.namespaces.some((n) => typeof n !== "string" || !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(n) || n.length > 63)))) throw invalid({ accessScope: "Choose cluster scope or explicit Kubernetes namespace names." });
  const old = entry.associatedAccessPolicies.find((p) => p.policyArn === policyArn);
  if (!scope && !old) throw new EksError("ResourceNotFoundException", "Associated access policy not found.");
  const now = Date.now();
  const updated = { ...entry, modifiedAt: now, associatedAccessPolicies: [...entry.associatedAccessPolicies.filter((p) => p.policyArn !== policyArn), ...(scope ? [{ policyArn, accessScope: scope.type === "cluster" ? { type: "cluster" as const } : scope, associatedAt: old?.associatedAt ?? now, modifiedAt: now }] : [])] };
  patch(account.id, c, null, { accessEntries: entries.map((e) => e.principalArn === principal ? updated : e) });
  return updated.associatedAccessPolicies.find((p) => p.policyArn === policyArn);
});
/** Groups include the immutable entry ID and full grant: old bindings cannot grant revoked access. */
export function accessBindings(entry: EksAccessEntry) {
  const roles: Record<string, string> = { AmazonEKSClusterAdminPolicy: "cluster-admin", AmazonEKSAdminPolicy: "admin", AmazonEKSEditPolicy: "edit", AmazonEKSViewPolicy: "view" };
  return entry.associatedAccessPolicies.flatMap((p) => {
    const role = roles[p.policyArn.split("/").at(-1)!];
    const group = `rivan:eks:${createHash("sha256").update(JSON.stringify([entry.accessEntryArn, p.policyArn, p.accessScope])).digest("hex").slice(0, 32)}`;
    return (p.accessScope.type === "cluster" ? [undefined] : p.accessScope.namespaces ?? []).map((namespace) => ({ group, role, namespace }));
  });
}


/** Shared ARN tagging for AWS API cluster, node group, add-on and access-entry resources. */
export function resourceTags(account: Account, region: string, arn: string, update?: { add?: Record<string, string>; remove?: string[] }) {
  for (const c of list(account.id, region, "eks-cluster")) {
    const groups = groupRows(account.id, c.id);
    const clusterArn = arnOf(account, region, c.name);
    const group = groups.find((g) => toGroup(account, g, []).arn === arn);
    const addon = ((c.data.addons ?? []) as EksAddon[]).find((a) => `${clusterArn.replace(":cluster/", ":addon/")}/${a.name}/${c.id}` === arn);
    const entry = entriesOf(account, c).find((e) => e.accessEntryArn === arn);
    if (arn !== clusterArn && !group && !addon && !entry) continue;
    const current = entry ? entry.tags : Object.fromEntries(((group ? group.data.tags ?? [] : addon ? addon.tags ?? [] : c.data.tags ?? []) as EksTag[]).map((t) => [t.key, t.value]));
    if (!update) return current;
    const next = { ...current, ...update.add };
    for (const key of update.remove ?? []) delete next[key];
    const cleaned = cleanEksTags(Object.entries(next).map(([key, value]) => ({ key, value })));
    if (entry) patch(account.id, c, null, { accessEntries: entriesOf(account, c).map((e) => e.accessEntryArn === arn ? { ...e, tags: Object.fromEntries(cleaned.map((t) => [t.key, t.value])) } : e) });
    else if (addon) patch(account.id, c, null, { addons: (c.data.addons as EksAddon[]).map((a) => a.name === addon.name ? { ...a, tags: cleaned } : a) });
    else patch(account.id, group ?? c, null, { tags: cleaned });
    return next;
  }
  throw new EksError("ResourceNotFoundException", "Resource not found.");
}

export const tagResource = serialized(async (account: Account, region: string, arn: string, update: { add?: Record<string, string>; remove?: string[] }) => resourceTags(account, region, arn, update));
