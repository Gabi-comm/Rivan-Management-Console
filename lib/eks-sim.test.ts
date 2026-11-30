import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultInput } from "./vpc-plan";

// No EKS_AGENT_URL, so EKS runs in simulation mode: same rows and meters, no containers.
let eks: typeof import("./eks-store");
let vpcStore: typeof import("./vpc-store");
let db: typeof import("./db").db;
let directory: string;
let vpcId: string;
let subnetIds: string[];
const oldPath = process.env.DATABASE_PATH;
const account = { id: "account-eks-sim", accountId: "210987654321" };
const region = "ap-southeast-1";
const view = { publicHost: "localhost" };

beforeAll(async () => {
  delete process.env.EKS_AGENT_URL;
  directory = mkdtempSync(join(tmpdir(), "rivan-eks-sim-"));
  process.env.DATABASE_PATH = join(directory, "test.db");
  ({ db } = await import("./db"));
  eks = await import("./eks-store");
  vpcStore = await import("./vpc-store");
  db.prepare("INSERT INTO accounts (id, account_id, account_name, email, password_hash, created_at) VALUES (?, ?, ?, ?, 'unused', ?)").run(account.id, account.accountId, "a", "b@test.invalid", Date.now());
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-28T10:00:00Z"));
  for (const table of ["ec2_resources", "vpc_resources", "resources", "notifications"]) db.exec(`DELETE FROM ${table}`);
  eks.resetEksAvailabilityCache();
  ({ vpcId } = vpcStore.createVpc(account, region, { ...defaultInput(region), mode: "vpc-and-more", name: "lab", s3Endpoint: false }));
  subnetIds = vpcStore.listResources(account.id, region, "subnet").map((s) => s.id);
});
afterEach(() => { vi.useRealTimers(); });
afterAll(() => {
  db?.close();
  if (oldPath === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = oldPath;
  for (const suffix of ["", "-wal", "-shm"]) rmSync(join(directory, "test.db") + suffix, { force: true });
  rmdirSync(directory);
});

describe("EKS simulation mode", () => {
  it("settles clusters and node groups on the simulation clock and deletes them in order", async () => {
    expect(await eks.getAvailability()).toMatchObject({ enabled: true, simulated: true });
    await eks.createCluster(account, region, { name: "sim", vpcId, subnetIds }, view);
    expect((await eks.listClusters(account, region, view))[0].status).toBe("CREATING");
    vi.advanceTimersByTime(eks.SIM_MS + 1000);
    const [c] = await eks.listClusters(account, region, view);
    expect(c).toMatchObject({ status: "ACTIVE", simulated: true });
    expect(c.certificateAuthority).toBeTruthy();

    await eks.createNodeGroup(account, region, "sim", { name: "ng", instanceType: "t3.micro", scaling: { minSize: 1, maxSize: 2, desiredSize: 2 } });
    vi.advanceTimersByTime(eks.SIM_MS + 1000);
    const ng = await eks.describeNodeGroup(account, region, "sim", "ng");
    expect(ng.status).toBe("ACTIVE");
    expect(ng.nodes).toHaveLength(2);
    expect(await eks.getResources(account, region, "sim")).toMatchObject({ live: false });
    expect(await eks.getKubeconfig(account, region, "sim", view)).toContain("Simulated cluster");

    await eks.deleteNodeGroup(account, region, "sim", "ng");
    vi.advanceTimersByTime(10_000);
    await eks.syncAccount(account, region);
    await eks.deleteCluster(account, region, "sim");
    vi.advanceTimersByTime(10_000);
    expect(await eks.listClusters(account, region, view)).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM resources WHERE stopped_at IS NULL").get()).toEqual({ n: 0 });
  });
});
