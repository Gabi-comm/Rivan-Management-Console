import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { summarizeCost } from "./cost";
import { defaultInput } from "./vpc-plan";

// The agent client is mocked: this file exercises the console side against a fake eks-agent.
const agent = vi.hoisted(() => ({
  health: vi.fn(), info: vi.fn(), createCluster: vi.fn(), clusterStatus: vi.fn(), deleteCluster: vi.fn(),
  modifyCluster: vi.fn(), kubeconfig: vi.fn(), setNodeGroup: vi.fn(), nodeGroupStatus: vi.fn(),
  deleteNodeGroup: vi.fn(), setAddon: vi.fn(), resources: vi.fn(), metrics: vi.fn(),
}));
vi.mock("./eks-agent", () => ({
  EKS_SIMULATED: false,
  EksAgentError: class extends Error {
    status: number;
    constructor(message: string, status = 502) { super(message); this.status = status; }
  },
  eksAgent: agent,
}));

let eks: typeof import("./eks-store");
let vpcStore: typeof import("./vpc-store");
let db: typeof import("./db").db;
let directory: string;
let vpcId: string;
let subnetIds: string[];
const oldPath = process.env.DATABASE_PATH;
const account = { id: "account-eks", accountId: "123456789012" };
const region = "ap-southeast-1";
const view = { publicHost: "lab.example" };

type Meter = { id: string; service: string; type: string; hourly_rate: number; stopped_at: number | null };
const running = () => (db.prepare("SELECT id, service, type, hourly_rate, stopped_at FROM resources WHERE stopped_at IS NULL").all() as Meter[]);

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "rivan-eks-"));
  process.env.DATABASE_PATH = join(directory, "test.db");
  ({ db } = await import("./db"));
  eks = await import("./eks-store");
  vpcStore = await import("./vpc-store");
  db.prepare("INSERT INTO accounts (id, account_id, account_name, email, password_hash, created_at) VALUES (?, ?, ?, ?, 'unused', ?)").run(account.id, account.accountId, "a", "a@test.invalid", Date.now());
});

beforeEach(() => {
  for (const table of ["ec2_resources", "vpc_resources", "resources", "notifications"]) db.exec(`DELETE FROM ${table}`);
  for (const key of ["EKS_MAX_CLUSTERS_PER_ACCOUNT", "EKS_MAX_NODES_PER_ACCOUNT", "EKS_MAX_NODES_TOTAL", "EKS_ENABLED"]) delete process.env[key];
  for (const fn of Object.values(agent)) fn.mockReset();
  agent.health.mockResolvedValue(true);
  agent.info.mockResolvedValue({ sysbox: true, allowPrivileged: false, runtime: "sysbox", publicHost: null });
  agent.createCluster.mockResolvedValue({ state: "creating" });
  agent.clusterStatus.mockResolvedValue({ state: "active", hostPort: 21001, ca: "Q0E=" });
  agent.setNodeGroup.mockResolvedValue({ state: "scaling" });
  agent.nodeGroupStatus.mockResolvedValue({ state: "active", nodes: [] });
  agent.deleteCluster.mockResolvedValue({ ok: true });
  agent.deleteNodeGroup.mockResolvedValue({ ok: true });
  agent.setAddon.mockResolvedValue({ ok: true });
  eks.resetEksAvailabilityCache();
  ({ vpcId } = vpcStore.createVpc(account, region, { ...defaultInput(region), mode: "vpc-and-more", name: "lab", s3Endpoint: false }));
  subnetIds = vpcStore.listResources(account.id, region, "subnet").map((s) => s.id);
});

afterAll(() => {
  db?.close();
  if (oldPath === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = oldPath;
  for (const suffix of ["", "-wal", "-shm"]) rmSync(join(directory, "test.db") + suffix, { force: true });
  rmdirSync(directory);
});

const input = (extra: Record<string, unknown> = {}) => ({ name: "lab", vpcId, subnetIds, ...extra });
const create = (extra: Record<string, unknown> = {}) => eks.createCluster(account, region, input(extra), view);
async function activeCluster(extra: Record<string, unknown> = {}) {
  const c = await create(extra);
  await eks.syncAccount(account, region);
  return c;
}
const group = (extra: Record<string, unknown> = {}) => ({ name: "workers", instanceType: "t3.small", scaling: { minSize: 1, maxSize: 3, desiredSize: 2 }, ...extra });
const fails = async (p: Promise<unknown>, code: string, text?: RegExp) => {
  const err = await p.then(() => null, (e: unknown) => e as InstanceType<typeof eks.EksError>);
  expect(err, "expected the call to fail").not.toBeNull();
  expect(err!.code).toBe(code);
  if (text) expect(err!.message).toMatch(text);
};

describe("EKS cluster create and validation", () => {
  it("creates a CREATING cluster, meters the control plane and settles to ACTIVE", async () => {
    const c = await create({ endpointAccess: "public-and-private" });
    expect(c).toMatchObject({ name: "lab", status: "CREATING", version: "1.33", endpoint: null, vpcId });
    expect(c.arn).toBe(`arn:aws:eks:${region}:${account.accountId}:cluster/lab`);
    expect(agent.createCluster).toHaveBeenCalledWith(expect.objectContaining({ id: c.id, version: "1.33", public: true, sans: ["lab.example"] }));
    expect(running().map((m) => [m.service, m.type, m.hourly_rate])).toEqual([["Elastic Kubernetes Service", "EKS cluster", 0.1]]);

    const [settled] = await eks.listClusters(account, region, view);
    expect(settled).toMatchObject({ status: "ACTIVE", certificateAuthority: "Q0E=", publicPort: 21001, endpoint: "https://lab.example:21001" });
    expect(settled.addons.map((a) => a.name).sort()).toEqual(["coredns", "kube-proxy", "vpc-cni"]);
  });

  it("uses the private URL for private endpoints and publishes no port", async () => {
    await create({ endpointAccess: "private" });
    const [c] = await eks.listClusters(account, region, view);
    expect(c).toMatchObject({ status: "ACTIVE", publicPort: null, endpoint: c.privateEndpoint });
    expect(c.privateEndpoint).toBe(`https://rivaneks-${c.id}:6443`);
    expect(agent.createCluster).toHaveBeenCalledWith(expect.objectContaining({ public: false }));
  });

  it("needs a VPC with two subnets in different Availability Zones", async () => {
    await fails(create({ subnetIds: [subnetIds[0]] }), "InvalidParameterException", /two subnets in different Availability Zones/);
    await fails(create({ vpcId: "vpc-nope" }), "InvalidParameterException", /Choose a VPC/);
    await fails(create({ name: "-bad name" }), "InvalidParameterException", /letters, numbers/);
    await fails(create({ version: "1.20" }), "InvalidParameterException", /Kubernetes version/);
    await fails(create({ securityGroupIds: ["sg-nope"] }), "InvalidParameterException", /security groups/);
    await fails(create({ roleArn: "not-an-arn" }), "InvalidParameterException", /IAM role ARN/);
    expect(agent.createCluster).not.toHaveBeenCalled();
  });

  it("validates tags and refuses duplicate names", async () => {
    await fails(create({ tags: [{ key: "aws:x", value: "1" }] }), "InvalidParameterException", /aws:/);
    await create();
    process.env.EKS_MAX_CLUSTERS_PER_ACCOUNT = "5";
    await fails(create(), "InvalidParameterException", /already exists/);
  });

  it("is unavailable, and creates nothing, without Sysbox or the privileged flag", async () => {
    agent.info.mockResolvedValue({ sysbox: false, allowPrivileged: false, runtime: "none", publicHost: null });
    await fails(create(), "ResourceUnavailableException", /Sysbox/);
    expect(await eks.getAvailability()).toMatchObject({ enabled: false, reason: "no-sysbox", runtime: "none" });
    expect(agent.createCluster).not.toHaveBeenCalled();
    expect(db.prepare("SELECT COUNT(*) AS n FROM vpc_resources WHERE type = 'eks-cluster'").get()).toEqual({ n: 0 });
    expect(running()).toEqual([]);
  });

  it("reports an unreachable agent and the EKS_ENABLED switch", async () => {
    agent.health.mockResolvedValue(false);
    expect(await eks.getAvailability()).toMatchObject({ enabled: false, reason: "agent-unreachable" });
    eks.resetEksAvailabilityCache();
    process.env.EKS_ENABLED = "0";
    expect(await eks.getAvailability()).toMatchObject({ enabled: false, reason: "disabled" });
  });

  it("accepts the privileged fallback when the agent reports it", async () => {
    agent.info.mockResolvedValue({ sysbox: false, allowPrivileged: true, runtime: "privileged", publicHost: null });
    expect(await eks.getAvailability()).toMatchObject({ enabled: true, runtime: "privileged" });
  });

  it("marks the cluster FAILED, and stops billing, when the agent reports a failure", async () => {
    await create();
    agent.clusterStatus.mockResolvedValue({ state: "failed", message: "image pull failed" });
    const [c] = await eks.listClusters(account, region, view);
    expect(c).toMatchObject({ status: "FAILED", failureMessage: "image pull failed" });
    expect(running()).toEqual([]);
  });
});

describe("EKS limits", () => {
  it("allows one cluster per account by default", async () => {
    await create();
    await fails(create({ name: "second" }), "ResourceLimitExceededException", /1 EKS cluster per account/);
    expect(eks.getLimits(account.id)).toMatchObject({ clustersPerAccount: 1, usage: { clusters: 1 } });
  });

  it("limits nodes per account and in total", async () => {
    await activeCluster();
    await fails(eks.createNodeGroup(account, region, "lab", group({ scaling: { minSize: 1, maxSize: 4, desiredSize: 4 } })), "ResourceLimitExceededException", /3 EKS nodes per account/);
    await eks.createNodeGroup(account, region, "lab", group());
    await fails(eks.createNodeGroup(account, region, "lab", group({ name: "more", scaling: { minSize: 0, maxSize: 3, desiredSize: 2 } })), "ResourceLimitExceededException", /3 EKS nodes per account/);
    process.env.EKS_MAX_NODES_PER_ACCOUNT = "10";
    process.env.EKS_MAX_NODES_TOTAL = "3";
    await fails(eks.createNodeGroup(account, region, "lab", group({ name: "more", scaling: { minSize: 0, maxSize: 3, desiredSize: 2 } })), "ResourceLimitExceededException", /in total/);
  });

  it("applies the limits when scaling an existing node group up", async () => {
    await activeCluster();
    await eks.createNodeGroup(account, region, "lab", group());
    await eks.syncAccount(account, region);
    await fails(eks.updateNodeGroup(account, region, "lab", "workers", { scaling: { minSize: 1, maxSize: 5, desiredSize: 4 } }), "ResourceLimitExceededException");
  });
});

describe("EKS node groups", () => {
  it("creates nodes through the agent and bills each as an EC2 instance", async () => {
    const c = await activeCluster();
    const { nodeGroup } = await eks.createNodeGroup(account, region, "lab", group());
    expect(nodeGroup).toMatchObject({ status: "CREATING", instanceType: "t3.small", scaling: { desiredSize: 2 }, clusterName: "lab" });
    expect(agent.setNodeGroup).toHaveBeenCalledWith(c.id, nodeGroup.id, { count: 2, memMb: 1024, cpus: 2, version: "1.33" });
    const nodes = running().filter((m) => m.type === "EKS node");
    expect(nodes.map((m) => [m.service, m.hourly_rate])).toEqual([["EC2 - Compute", 0.0264], ["EC2 - Compute", 0.0264]]);

    agent.nodeGroupStatus.mockResolvedValue({ state: "active", nodes: [{ name: "n1", ready: true }, { name: "n2", ready: true }] });
    const described = await eks.describeNodeGroup(account, region, "lab", "workers");
    expect(described.status).toBe("ACTIVE");
    expect(described.nodes.map((n) => n.ready)).toEqual([true, true]);
  });

  it("scales up and down, adding and removing node meters and recording updates", async () => {
    process.env.EKS_MAX_NODES_PER_ACCOUNT = "5";
    await activeCluster();
    const { nodeGroup } = await eks.createNodeGroup(account, region, "lab", group());
    await eks.syncAccount(account, region);

    await eks.updateNodeGroup(account, region, "lab", "workers", { scaling: { minSize: 1, maxSize: 4, desiredSize: 3 } });
    expect(agent.setNodeGroup).toHaveBeenLastCalledWith(expect.any(String), nodeGroup.id, expect.objectContaining({ count: 3 }));
    expect(running().filter((m) => m.type === "EKS node")).toHaveLength(3);
    const up = await eks.describeNodeGroup(account, region, "lab", "workers");
    expect(up.status).toBe("ACTIVE"); // agent says active, so the UPDATING state settled

    await eks.updateNodeGroup(account, region, "lab", "workers", { scaling: { minSize: 0, maxSize: 4, desiredSize: 1 } });
    expect(running().filter((m) => m.type === "EKS node")).toHaveLength(1);
    const { updates } = await eks.describeCluster(account, region, "lab", view);
    expect(updates.filter((u) => u.type === "ScalingConfigUpdate")).toHaveLength(2);
  });

  it("validates scaling numbers", async () => {
    await activeCluster();
    await fails(eks.createNodeGroup(account, region, "lab", group({ scaling: { minSize: 3, maxSize: 2, desiredSize: 2 } })), "InvalidParameterException");
    await fails(eks.createNodeGroup(account, region, "lab", group({ scaling: { minSize: 0, maxSize: 99, desiredSize: 1 } })), "InvalidParameterException", /at most/);
    await fails(eks.createNodeGroup(account, region, "lab", group({ instanceType: "p9.huge" })), "InvalidParameterException", /instance type/);
    await fails(eks.createNodeGroup(account, region, "lab", group({ subnetIds: ["subnet-elsewhere"] })), "InvalidParameterException", /subnets/);
  });

  it("only adds node groups to an ACTIVE cluster", async () => {
    await create();
    agent.clusterStatus.mockResolvedValue({ state: "creating" });
    await fails(eks.createNodeGroup(account, region, "lab", group()), "ResourceInUseException", /CREATING/);
  });

  it("marks a failed node group CREATE_FAILED and stops its meters", async () => {
    await activeCluster();
    await eks.createNodeGroup(account, region, "lab", group());
    agent.nodeGroupStatus.mockResolvedValue({ state: "failed", message: "no space left", nodes: [] });
    const g = await eks.describeNodeGroup(account, region, "lab", "workers");
    expect(g).toMatchObject({ status: "CREATE_FAILED", failureMessage: "no space left" });
    expect(running().filter((m) => m.type === "EKS node")).toEqual([]);
  });

  it("reports DEGRADED when an active node group has a node that isn't Ready", async () => {
    await activeCluster();
    await eks.createNodeGroup(account, region, "lab", group());
    await eks.syncAccount(account, region);
    agent.nodeGroupStatus.mockResolvedValue({ state: "degraded", nodes: [{ name: "n1", ready: false }] });
    expect((await eks.describeNodeGroup(account, region, "lab", "workers")).status).toBe("DEGRADED");
  });
});

describe("EKS delete, upgrade and add-ons", () => {
  it("refuses to delete a cluster that still has node groups, as AWS does", async () => {
    await activeCluster();
    await eks.createNodeGroup(account, region, "lab", group());
    await fails(eks.deleteCluster(account, region, "lab"), "ResourceInUseException", /nodegroups attached/);
    expect(agent.deleteCluster).not.toHaveBeenCalled();
  });

  it("deletes the node group, then the cluster, removing rows and stopping every meter", async () => {
    const c = await activeCluster();
    const { nodeGroup } = await eks.createNodeGroup(account, region, "lab", group());
    await eks.syncAccount(account, region);

    await eks.deleteNodeGroup(account, region, "lab", "workers");
    expect(running().filter((m) => m.type === "EKS node")).toEqual([]);
    await vi.waitFor(() => expect(agent.deleteNodeGroup).toHaveBeenCalledWith(c.id, nodeGroup.id));
    await vi.waitFor(() => expect(vpcStore.getResource(account.id, nodeGroup.id)).toBeNull());

    await eks.deleteCluster(account, region, "lab");
    expect((await eks.listClusters(account, region, view)).every((x) => x.status === "DELETING" || x.status === "ACTIVE")).toBe(true);
    await vi.waitFor(() => expect(agent.deleteCluster).toHaveBeenCalledWith(c.id));
    await vi.waitFor(() => expect(vpcStore.getResource(account.id, c.id)).toBeNull());
    expect(running()).toEqual([]);
    expect(eks.getLimits(account.id).usage).toEqual({ clusters: 0, nodes: 0, nodesTotal: 0 });
  });

  it("blocks VPC deletion while a cluster uses it", async () => {
    await activeCluster();
    try { vpcStore.deleteVpc(account.id, vpcId); expect.fail("Expected a dependency error"); }
    catch (err) { expect((err as InstanceType<typeof vpcStore.VpcInputError>).errors.op).toContain("EKS cluster lab"); }
  });

  it("upgrades one minor version at a time and re-meters the control plane", async () => {
    await activeCluster({ version: "1.31" });
    expect(running().map((m) => m.hourly_rate)).toEqual([0.6]);
    await fails(eks.updateCluster(account, region, "lab", { version: "1.33" }, view), "InvalidParameterException", /one minor version at a time/);
    await fails(eks.updateCluster(account, region, "lab", { version: "1.30" }, view), "InvalidParameterException");

    const { cluster, update } = await eks.updateCluster(account, region, "lab", { version: "1.32" }, view);
    expect(cluster).toMatchObject({ status: "UPDATING", version: "1.32", supportType: "STANDARD" });
    expect(update).toMatchObject({ type: "VersionUpdate", status: "InProgress" });
    expect(agent.modifyCluster).toHaveBeenCalledWith(cluster.id, { version: "1.32" });
    expect(running().map((m) => m.hourly_rate)).toEqual([0.1]);

    const after = await eks.describeCluster(account, region, "lab", view);
    expect(after.cluster.status).toBe("ACTIVE");
    expect(after.updates[0]).toMatchObject({ type: "VersionUpdate", status: "Successful" });
  });

  it("updates tags without changing state", async () => {
    await activeCluster();
    const { cluster, update } = await eks.updateCluster(account, region, "lab", { tags: [{ key: "env", value: "dev" }] }, view);
    expect(cluster).toMatchObject({ status: "ACTIVE", tags: [{ key: "env", value: "dev" }] });
    expect(update).toBeNull();
  });

  it("keeps vpc-cni fixed and removes or installs the other add-ons", async () => {
    const c = await activeCluster();
    await fails(eks.removeAddon(account, region, "lab", "vpc-cni"), "InvalidParameterException", /required/);
    await eks.removeAddon(account, region, "lab", "coredns");
    expect(agent.setAddon).toHaveBeenLastCalledWith(c.id, "coredns", false);
    await fails(eks.removeAddon(account, region, "lab", "coredns"), "ResourceNotFoundException", /isn't installed/);
    const installed = await eks.installAddon(account, region, "lab", "metrics-server");
    expect(agent.setAddon).toHaveBeenLastCalledWith(c.id, "metrics-server", true);
    expect(installed.addons.map((a) => a.name).sort()).toEqual(["kube-proxy", "metrics-server", "vpc-cni"]);
    await fails(eks.installAddon(account, region, "lab", "metrics-server"), "ResourceInUseException", /already installed/);
    await fails(eks.installAddon(account, region, "lab", "nope"), "InvalidParameterException");
  });

  it("returns a kubeconfig once ACTIVE and not before", async () => {
    const c = await create();
    agent.clusterStatus.mockResolvedValue({ state: "creating" });
    await fails(eks.getKubeconfig(account, region, "lab", view), "ResourceUnavailableException", /ACTIVE/);
    agent.clusterStatus.mockResolvedValue({ state: "active", hostPort: 21001, ca: "Q0E=" });
    agent.kubeconfig.mockResolvedValue("apiVersion: v1\nkind: Config\n");
    expect(await eks.getKubeconfig(account, region, "lab", view)).toContain("kind: Config");
    expect(agent.kubeconfig).toHaveBeenCalledWith(c.id, "https://lab.example:21001", `arn:aws:eks:${region}:${account.accountId}:cluster/lab`);
  });

  it("returns live resources through the agent and degrades gracefully", async () => {
    await activeCluster();
    agent.resources.mockResolvedValue({ live: true, nodes: [{ name: "n" }], namespaces: [], pods: [], deployments: [], services: [] });
    expect((await eks.getResources(account, region, "lab")).nodes).toHaveLength(1);
    agent.resources.mockRejectedValue(new Error("boom"));
    expect(await eks.getResources(account, region, "lab")).toMatchObject({ live: false, message: "boom" });
  });
});

describe("EKS cost", () => {
  it("shows the control plane under EKS and the nodes under EC2 - Compute", async () => {
    await activeCluster();
    await eks.createNodeGroup(account, region, "lab", group());
    const meters = db.prepare("SELECT service, hourly_rate AS hourlyRate, started_at AS startedAt, stopped_at AS stoppedAt FROM resources").all() as {
      service: string; hourlyRate: number; startedAt: number; stoppedAt: number | null;
    }[];
    const now = Date.now() + 10 * 3600_000;
    const summary = summarizeCost(meters, [], now);
    const bar = summary.history.at(-1)!;
    expect(bar["Elastic Kubernetes Service"] as number).toBeGreaterThan(0);
    expect(bar["EC2 - Compute"] as number).toBeGreaterThan(0);
    expect(summary.runningHourly).toBeCloseTo(0.1 + 2 * 0.0264, 4);
  });
});


describe("EKS review regressions", () => {
  it("isolates cluster reads and mutations by account and region", async () => {
    await activeCluster();
    const other = { id: "other-account", accountId: "999999999999" };
    expect(await eks.listClusters(other, region, view)).toEqual([]);
    await fails(eks.describeCluster(other, region, "lab", view), "ResourceNotFoundException");
    await fails(eks.getKubeconfig(other, region, "lab", view), "ResourceNotFoundException");
    await fails(eks.getResources(other, region, "lab"), "ResourceNotFoundException");
    await fails(eks.getMetrics(other, region, "lab", 60), "ResourceNotFoundException");
    await fails(eks.deleteCluster(other, region, "lab"), "ResourceNotFoundException");
    await fails(eks.createCluster(other, region, input(), view), "InvalidParameterException");
    await fails(eks.describeCluster(account, "us-east-1", "lab", view), "ResourceNotFoundException");
    expect(agent.kubeconfig).not.toHaveBeenCalled();
    expect(agent.deleteCluster).not.toHaveBeenCalled();
  });
  it("enforces quotas for concurrent cluster and node-group creates", async () => {
    const clusters = await Promise.allSettled([create(), create({ name: "another" })]);
    expect(clusters.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(agent.createCluster).toHaveBeenCalledTimes(1);
    await eks.syncAccount(account, region);
    const groups = await Promise.allSettled([
      eks.createNodeGroup(account, region, "lab", group()),
      eks.createNodeGroup(account, region, "lab", group({ name: "other-workers" })),
    ]);
    expect(groups.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(agent.setNodeGroup).toHaveBeenCalledTimes(1);
    expect(eks.getLimits(account.id).usage.nodes).toBe(2);
  });
  it("detects a lost ACTIVE control plane and stops its meter", async () => {
    await activeCluster();
    agent.clusterStatus.mockResolvedValue({ state: "deleted" });
    const [c] = await eks.listClusters(account, region, view);
    expect(c.status).toBe("FAILED");
    expect(running()).toEqual([]);
  });
  it("retains billing and metadata when cluster cleanup fails, and allows retry", async () => {
    const c = await activeCluster();
    agent.deleteCluster.mockRejectedValueOnce(new Error("volume busy"));
    await eks.deleteCluster(account, region, "lab");
    await vi.waitFor(() => expect(vpcStore.getResource(account.id, c.id)?.state).toBe("FAILED"));
    expect(running()).toHaveLength(1);
    await eks.deleteCluster(account, region, "lab");
    await vi.waitFor(() => expect(vpcStore.getResource(account.id, c.id)).toBeNull());
    expect(running()).toEqual([]);
  });
  it("meters only existing nodes after a partial scale failure", async () => {
    await activeCluster();
    await eks.createNodeGroup(account, region, "lab", group());
    await eks.syncAccount(account, region);
    agent.nodeGroupStatus.mockResolvedValue({ state: "failed", desired: 2, message: "out of memory", nodes: [{ name: "existing", ready: true }] });
    await eks.syncAccount(account, region);
    expect(running().filter((m) => m.type === "EKS node")).toHaveLength(1);
    expect((await eks.describeNodeGroup(account, region, "lab", "workers")).status).toBe("DEGRADED");
    const calls = agent.setNodeGroup.mock.calls.length;
    const retried = await eks.updateNodeGroup(account, region, "lab", "workers", { scaling: group().scaling });
    expect(agent.setNodeGroup).toHaveBeenCalledTimes(calls + 1);
    expect(retried.nodeGroup.status).toBe("UPDATING");
  });
  it("supports rapid meter restarts in the same millisecond", async () => {
    await activeCluster({ version: "1.31" });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      await eks.updateCluster(account, region, "lab", { version: "1.32" }, view);
      await eks.syncAccount(account, region);
      await eks.updateCluster(account, region, "lab", { version: "1.33" }, view);
      expect(running()).toHaveLength(1);
    } finally { clock.mockRestore(); }
  });
});
