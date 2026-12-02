import "server-only";
import { EC2_SIMULATED, ec2Agent, type Ec2AgentAttachment, type Ec2AgentSpec, type Ec2AgentStatus } from "./ec2-agent";
import { findInstanceType, type InstanceState } from "./ec2-catalog";
import { getInstanceView, listInstanceViews, listKeyPairViews } from "./ec2-store";
import { buildNetPolicy, buildRouters, sshBlockers, type NetFind, type NetInstance, type NetPolicy } from "./ec2-netpolicy";
import type { InstanceStateAction, InstanceView } from "./ec2-types";
import { RDS_SIMULATED } from "./rds-agent";
import type { VpcType } from "./vpc-catalog";
import { getResource, listResources, type VpcResource } from "./vpc-store";

/**
 * Keeps ec2-agent containers in step with the EC2 store. The store stays the source of truth
 * (state, IPs, billing); these calls run after a store change succeeds and never throw:
 * an agent problem shows on the instance's Connect page instead of failing the console action.
 */

type Account = { id: string; accountId: string };

const IMAGE_BY_AMI: Record<string, Ec2AgentSpec["image"]> = {
  "ami-0b5e7c1f2a3d40001": "rivan-linux",
  "ami-0c2f9e8d7b6a50002": "ubuntu-24.04",
  "ami-0d4a1b2c3e5f60003": "ubuntu-22.04",
  "ami-0e6b3c4d5f7a80004": "debian-12",
  "ami-0f8d5e6a7b9c00005": "rhel-9",
};

/** Real container (Linux AMI and an agent configured) or simulated (Windows, or no Docker). */
export const runsInContainer = (v: Pick<InstanceView, "amiId" | "platform">) => !EC2_SIMULATED && v.platform !== "Windows" && !!IMAGE_BY_AMI[v.amiId];

/** Ports published for "All traffic" / all-TCP rules, where mapping 65,535 ports isn't possible. */
const COMMON_PORTS = [22, 80, 443, 8080];

/** Inbound TCP ports the instance's security groups allow (at most 10, for VM port mapping). */
export function inboundTcpPorts(rules: { protocol?: unknown; port?: unknown }[]): number[] {
  const ports = new Set<number>();
  for (const r of rules) {
    const protocol = String(r.protocol ?? "").toUpperCase();
    if (!["TCP", "ALL", "-1"].includes(protocol)) continue;
    const port = String(r.port ?? "").trim();
    if (!port || /^all$/i.test(port) || port === "0-65535" || port === "1-65535") COMMON_PORTS.forEach((p) => ports.add(p));
    else if (/^\d+$/.test(port)) ports.add(Number(port));
    else {
      const m = /^(\d+)\s*-\s*(\d+)$/.exec(port);
      if (m) for (let p = Number(m[1]); p <= Math.min(Number(m[2]), Number(m[1]) + 9); p++) ports.add(p);
    }
  }
  return [...ports].filter((p) => p >= 1 && p <= 65535).sort((a, b) => a - b).slice(0, 10);
}

/** Region resources by type, read once per call. */
function regionFinder(account: Account, region: string): NetFind {
  const cache = new Map<string, VpcResource[]>();
  return (type) => {
    if (!cache.has(type)) cache.set(type, listResources(account.id, region, type as VpcType));
    return cache.get(type)!;
  };
}

/** Host name instances use for a database inside its VPC (like an RDS endpoint). */
export const rdsVpcHost = (r: { id: string; name: string; region: string }) => `${r.name}.${r.id.slice(3, 15)}.${r.region}.rds.rivan.internal`;

const DB_LIVE = ["available", "modifying", "rebooting", "backing-up", "starting", "configuring-enhanced-monitoring"];

/** The Region's databases with a private IP, as members of their VPC (security groups, /etc/hosts). */
function databaseMembers(find: NetFind): (NetInstance & { simulated: boolean })[] {
  return find("rds-instance")
    .filter((r) => r.vpcId && typeof r.data.privateIp === "string" && typeof r.data.subnetId === "string")
    .map((r) => {
      const v = r as VpcResource;
      return {
        id: r.id,
        state: DB_LIVE.includes(r.state) ? "running" : "stopped",
        vpcId: r.vpcId!,
        subnetId: String(r.data.subnetId),
        privateIp: String(r.data.privateIp),
        privateDns: rdsVpcHost({ id: r.id, name: v.name, region: v.region }),
        publicIp: null,
        securityGroups: ((r.data.securityGroupIds as string[]) ?? []).map((id) => ({ id })),
        names: [rdsVpcHost({ id: r.id, name: v.name, region: v.region }), `rivandb-${r.id}`],
        simulated: !!r.data.simulated || RDS_SIMULATED,
      };
    });
}

/** The instance's VPC rules (null when its VPC or subnet no longer exists). */
export function netPolicyFor(account: Account, v: InstanceView, all?: InstanceView[], find?: NetFind): NetPolicy | null {
  const views = all ?? listInstanceViews(account, v.region);
  const f = find ?? regionFinder(account, v.region);
  return buildNetPolicy(v, [...views, ...databaseMembers(f)], (id) => getResource(account.id, id), f);
}

const RESOURCE_ID = /^[a-z]{2,5}-[0-9a-f]{8,17}$/;

/** The policy as the agent takes it (no console-only fields, route targets it can validate). */
function agentNetwork(policy: NetPolicy): Ec2AgentSpec["network"] {
  const { routeTableId, networkAclId, ...network } = policy;
  void routeTableId;
  void networkAclId;
  network.routes = network.routes.map((r) => ({ ...r, via: RESOURCE_ID.test(r.via) ? r.via : "" }));
  return network;
}

export function specFor(account: Account, v: InstanceView, fromVolume?: string, all?: InstanceView[], find?: NetFind): Ec2AgentSpec | null {
  const policy = netPolicyFor(account, v, all, find);
  if (!policy) return null;
  const network = agentNetwork(policy);
  const type = findInstanceType(v.instanceType);
  const key = v.keyName ? listKeyPairViews(account, v.region).find((k) => k.name === v.keyName) : null;
  const rules = v.securityGroups.flatMap((g) => {
    const sg = getResource(account.id, g.id);
    return Array.isArray(sg?.data.inbound) ? (sg.data.inbound as { protocol?: unknown; port?: unknown }[]) : [];
  });
  const stoppedStates: InstanceState[] = ["stopping", "stopped"];
  return {
    id: v.id,
    accountId: account.accountId,
    image: IMAGE_BY_AMI[v.amiId],
    user: v.defaultUser,
    publicKey: key?.publicKey.trim() ?? null,
    userData: Buffer.from(v.userData ?? "", "utf8").toString("base64"),
    cpus: type?.vcpu ?? 1,
    memMb: Math.round((type?.memoryGiB ?? 1) * 1024),
    hostname: v.privateDns.split(".")[0],
    privateDns: v.privateDns,
    ports: inboundTcpPorts(rules),
    public: !!v.publicIp,
    desiredState: stoppedStates.includes(v.state) ? "stopped" : "running",
    ...(fromVolume ? { fromVolume } : {}),
    metadata: {
      region: v.region,
      az: v.az,
      amiId: v.amiId,
      instanceType: v.instanceType,
      privateIp: v.privateIp,
      publicIp: v.publicIp,
      publicDns: v.publicDns,
      securityGroups: v.securityGroups.map((g) => g.name).join("\n"),
      roleName: v.iamRole,
      mac: `0a:${v.id.slice(2, 12).match(/../g)!.join(":")}`,
      reservationId: `r-${v.id.slice(2)}`,
      launchTime: new Date(v.launchTime).toISOString(),
    },
    network,
  };
}

const warn = (what: string, id: string, err: unknown) => console.error(`[ec2-runtime] ${what} ${id}:`, err instanceof Error ? err.message : err);

export async function runtimeLaunch(account: Account, ids: string[]) {
  const regions = new Set<string>();
  for (const id of ids) {
    const v = getInstanceView(account, id);
    if (!v || !runsInContainer(v)) continue;
    const spec = specFor(account, v);
    if (spec) await ec2Agent.create(spec).catch((e) => warn("launch", id, e));
    regions.add(v.region);
  }
  // Peers learn the new private IPs (/etc/hosts, security group references).
  for (const region of regions) await runtimeRefreshRegion(account, region, ids);
}

/**
 * Mirror a state action. `before` are the views read before the store change (terminate
 * detaches the root volume, so whether to keep it must be known up front).
 */
export async function runtimeState(account: Account, before: InstanceView[], action: InstanceStateAction) {
  for (const old of before) {
    if (!runsInContainer(old)) continue;
    try {
      if (action === "terminate") {
        const keep = old.rootVolume && !old.rootVolume.deleteOnTermination ? old.rootVolume.id : undefined;
        await ec2Agent.remove(old.id, keep);
        continue;
      }
      const v = getInstanceView(account, old.id);
      if (!v) continue;
      // A start can bring a new public IP (new metadata, maybe new published ports).
      const spec = action === "start" ? specFor(account, { ...v, state: "running" }) : null;
      if (spec) await ec2Agent.update(spec);
      if (action === "start") await ec2Agent.start(v.id);
      if (action === "stop") await ec2Agent.stop(v.id);
      if (action === "reboot") await ec2Agent.reboot(v.id);
    } catch (e) {
      warn(action, old.id, e);
    }
  }
  // Instances that came or went change their peers' rules (security group references, /etc/hosts).
  if (action !== "reboot")
    for (const region of new Set(before.map((v) => v.region))) await runtimeRefreshRegion(account, region, before.map((v) => v.id));
}

/** After a settings change (type, security groups, IAM role, Elastic IP, SG rules). */
export async function runtimeRefresh(account: Account, ids: string[]) {
  for (const id of ids) {
    const v = getInstanceView(account, id);
    if (!v || !runsInContainer(v) || ["shutting-down", "terminated"].includes(v.state)) continue;
    const spec = specFor(account, v);
    if (spec) await ec2Agent.update(spec).catch((e) => warn("refresh", id, e));
  }
  // Security group membership changes the rules of peers that reference those groups.
  const regions = new Set(ids.map((id) => getInstanceView(account, id)?.region).filter((r): r is string => !!r));
  for (const region of regions) await runtimeRefreshRegion(account, region, ids);
}

/**
 * Push current rules to every live instance in a region: after VPC changes (route tables,
 * network ACLs, security groups, gateways, Elastic IPs) and when instances come and go.
 * `skip` are instances already refreshed by the caller.
 */
export async function runtimeRefreshRegion(account: Account, region: string, skip: string[] = []) {
  if (EC2_SIMULATED) return;
  const all = listInstanceViews(account, region);
  const find = regionFinder(account, region);
  for (const v of all) {
    if (skip.includes(v.id) || !runsInContainer(v) || ["shutting-down", "terminated"].includes(v.state)) continue;
    const spec = specFor(account, v, undefined, all, find);
    if (spec) await ec2Agent.update(spec).catch((e) => warn("refresh", v.id, e));
  }
  await syncDataPlane(account, region, all, find);
}

/**
 * Routers for active peering connections and transit gateways, and real databases on their
 * VPC networks (private IP, security groups, network ACL), for the Region.
 */
async function syncDataPlane(account: Account, region: string, all: InstanceView[], find: NetFind) {
  const lookup = (id: string) => getResource(account.id, id);
  await ec2Agent.syncRouters(account.accountId, region, buildRouters(lookup, find)).catch((e) => warn("routers", region, e));
  const dbs = databaseMembers(find);
  const members = [...all, ...dbs];
  const attachments: Ec2AgentAttachment[] = [];
  for (const d of dbs) {
    if (d.simulated) continue;
    const policy = buildNetPolicy(d, members, lookup, find);
    if (policy) attachments.push({ id: d.id, network: agentNetwork({ ...policy, firewalls: policy.firewalls }) });
  }
  await ec2Agent.syncAttachments(account.accountId, region, attachments).catch((e) => warn("databases", region, e));
}

/** For the RDS page: whether the database's VPC rules are in place. */
export async function databaseNetworkStatus(id: string, simulated: boolean): Promise<"applied" | "pending" | "failed" | "simulated" | "unreachable"> {
  if (EC2_SIMULATED || RDS_SIMULATED || simulated) return "simulated";
  try {
    return (await ec2Agent.attachmentStatus(id)).network;
  } catch {
    return "unreachable";
  }
}

/**
 * After a successful VPC change (route table, subnet association, network ACL, VPC CIDR):
 * push new rules to the region's instances. `regionOf` is read before the change.
 */
export async function refreshAfterVpcChange(account: Account, region: string | null | undefined, res: Response) {
  if (res.ok && region) await runtimeRefreshRegion(account, region);
  return res;
}

export async function runtimeDeleteVolume(volumeId: string) {
  if (EC2_SIMULATED) return;
  await ec2Agent.deleteVolume(volumeId).catch((e) => warn("delete volume", volumeId, e));
}

export type RuntimeView =
  | { mode: "simulated"; reason: "windows" | "no-agent" }
  | {
      mode: "container";
      state: Ec2AgentStatus["state"] | "unreachable";
      ports: Ec2AgentStatus["ports"];
      message?: string;
      sshHost: string | null;
      sshPort: number | null;
      network?: Ec2AgentStatus["network"];
      /** What in the VPC (route table, network ACL) stops SSH from outside the VPC. */
      sshBlockers: string[];
    };

/** For the Connect page: how to reach the instance right now. */
export async function runtimeStatus(account: Account, v: InstanceView): Promise<RuntimeView> {
  if (!runsInContainer(v)) return { mode: "simulated", reason: v.platform === "Windows" ? "windows" : "no-agent" };
  const sshHost = process.env.EC2_PUBLIC_HOST || process.env.RDS_PUBLIC_HOST || null;
  const policy = netPolicyFor(account, v);
  const blockers = policy ? sshBlockers(policy) : [];
  try {
    const s = await ec2Agent.status(v.id);
    return { mode: "container", state: s.state, ports: s.ports, message: s.message, sshHost, sshPort: s.ports.find((p) => p.port === 22)?.hostPort ?? null, network: s.network, sshBlockers: blockers };
  } catch (e) {
    return { mode: "container", state: "unreachable", ports: [], message: e instanceof Error ? e.message : String(e), sshHost, sshPort: null, sshBlockers: blockers };
  }
}
