import "server-only";
import { EC2_SIMULATED, ec2Agent, type Ec2AgentSpec, type Ec2AgentStatus } from "./ec2-agent";
import { findInstanceType, type InstanceState } from "./ec2-catalog";
import { getInstanceView, listInstanceViews, listKeyPairViews } from "./ec2-store";
import type { InstanceStateAction, InstanceView } from "./ec2-types";
import { getResource } from "./vpc-store";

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

export function specFor(account: Account, v: InstanceView, fromVolume?: string): Ec2AgentSpec {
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
  };
}

const warn = (what: string, id: string, err: unknown) => console.error(`[ec2-runtime] ${what} ${id}:`, err instanceof Error ? err.message : err);

export async function runtimeLaunch(account: Account, ids: string[]) {
  for (const id of ids) {
    const v = getInstanceView(account, id);
    if (!v || !runsInContainer(v)) continue;
    await ec2Agent.create(specFor(account, v)).catch((e) => warn("launch", id, e));
  }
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
      if (action === "start") await ec2Agent.update(specFor(account, { ...v, state: "running" }));
      if (action === "start") await ec2Agent.start(v.id);
      if (action === "stop") await ec2Agent.stop(v.id);
      if (action === "reboot") await ec2Agent.reboot(v.id);
    } catch (e) {
      warn(action, old.id, e);
    }
  }
}

/** After a settings change (type, security groups, IAM role, Elastic IP, SG rules). */
export async function runtimeRefresh(account: Account, ids: string[]) {
  for (const id of ids) {
    const v = getInstanceView(account, id);
    if (!v || !runsInContainer(v) || ["shutting-down", "terminated"].includes(v.state)) continue;
    await ec2Agent.update(specFor(account, v)).catch((e) => warn("refresh", id, e));
  }
}

/** Refresh every live instance in a region (security group rule edits, Elastic IP changes). */
export async function runtimeRefreshRegion(account: Account, region: string) {
  if (EC2_SIMULATED) return;
  const ids = listInstanceViews(account, region).filter((v) => runsInContainer(v) && !["shutting-down", "terminated"].includes(v.state)).map((v) => v.id);
  await runtimeRefresh(account, ids);
}

export async function runtimeDeleteVolume(volumeId: string) {
  if (EC2_SIMULATED) return;
  await ec2Agent.deleteVolume(volumeId).catch((e) => warn("delete volume", volumeId, e));
}

export type RuntimeView =
  | { mode: "simulated"; reason: "windows" | "no-agent" }
  | { mode: "container"; state: Ec2AgentStatus["state"] | "unreachable"; ports: Ec2AgentStatus["ports"]; message?: string; sshHost: string | null; sshPort: number | null };

/** For the Connect page: how to reach the instance right now. */
export async function runtimeStatus(v: InstanceView): Promise<RuntimeView> {
  if (!runsInContainer(v)) return { mode: "simulated", reason: v.platform === "Windows" ? "windows" : "no-agent" };
  const sshHost = process.env.EC2_PUBLIC_HOST || process.env.RDS_PUBLIC_HOST || null;
  try {
    const s = await ec2Agent.status(v.id);
    return { mode: "container", state: s.state, ports: s.ports, message: s.message, sshHost, sshPort: s.ports.find((p) => p.port === 22)?.hostPort ?? null };
  } catch (e) {
    return { mode: "container", state: "unreachable", ports: [], message: e instanceof Error ? e.message : String(e), sshHost, sshPort: null };
  }
}
