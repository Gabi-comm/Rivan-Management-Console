import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultInput } from "./vpc-plan";

// No RDS_AGENT_URL, so RDS runs in simulation mode: no containers, same rows and meters.
let rds: typeof import("./rds");
let vpcStore: typeof import("./vpc-store");
let views: typeof import("./vpc-views");
let db: typeof import("./db").db;
let directory: string;
let vpcId: string;
const oldPath = process.env.DATABASE_PATH;
const account = { id: "account-a", accountId: "123456789012" };
const region = "ap-southeast-1";

type Meter = { id: string; service: string; type: string; stopped_at: number | null };
const meters = () => db.prepare("SELECT id, service, type, stopped_at FROM resources").all() as Meter[];
const running = () => meters().filter((m) => m.stopped_at === null);

beforeAll(async () => {
  delete process.env.RDS_AGENT_URL;
  directory = mkdtempSync(join(tmpdir(), "rivan-rds-"));
  process.env.DATABASE_PATH = join(directory, "test.db");
  ({ db } = await import("./db"));
  rds = await import("./rds"); vpcStore = await import("./vpc-store"); views = await import("./vpc-views");
  db.prepare("INSERT INTO accounts (id, account_id, account_name, email, password_hash, created_at) VALUES (?, ?, ?, ?, 'unused', ?)").run(account.id, account.accountId, "a", "a@test.invalid", Date.now());
});
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-28T10:00:00Z"));
  for (const table of ["ec2_resources", "vpc_resources", "resources", "notifications"]) db.exec(`DELETE FROM ${table}`);
  ({ vpcId } = vpcStore.createVpc(account, region, { ...defaultInput(region), mode: "vpc-and-more", name: "lab", s3Endpoint: false }));
});
afterEach(() => { vi.useRealTimers(); });
afterAll(() => {
  db?.close();
  if (oldPath === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = oldPath;
  for (const suffix of ["", "-wal", "-shm"]) rmSync(join(directory, "test.db") + suffix, { force: true });
  rmdirSync(directory);
});

async function createDb(identifier = "lab-db") {
  const { id } = await rds.createInstance(account, region, { identifier, engine: "mysql", autoPassword: true, backupRetention: 0 });
  vi.advanceTimersByTime(9000);
  await rds.syncInstances(account, region);
  return id;
}

describe("RDS with VPC, cost and notifications", () => {
  it("places the DB in the VPC and meters compute and storage under RDS", async () => {
    const id = await createDb();
    const row = vpcStore.getResource(account.id, id)!;
    expect(row).toMatchObject({ vpcId, state: "available" });
    expect(running().filter((m) => m.service === "Relational Database Service").map((m) => m.type).sort()).toEqual(["DB instance", "DB storage"]);
    expect(views.getVpcView(account.id, vpcId)!.related.find((r) => r.id === id)).toMatchObject({ type: "DB instance", href: `/console/rds/databases/${id}` });
    const notes = db.prepare("SELECT kind FROM notifications").all() as { kind: string }[];
    expect(notes.some((n) => n.kind === "rds")).toBe(true);
  });

  it("stops only the compute meter when the DB is stopped", async () => {
    const id = await createDb();
    await rds.instanceAction(account, id, "stop");
    expect(running().filter((m) => m.service === "Relational Database Service").map((m) => m.type)).toEqual(["DB storage"]);
  });

  it("refuses VPC deletion while a DB instance uses it, then keeps snapshots after", async () => {
    const id = await createDb();
    await rds.createSnapshot(account, region, id, "before-delete", "manual");
    try { vpcStore.deleteVpc(account.id, vpcId); expect.fail("Expected a dependency error"); }
    catch (err) { expect((err as InstanceType<typeof vpcStore.VpcInputError>).errors.op).toContain("lab-db"); }
    expect(vpcStore.getResource(account.id, id)).not.toBeNull();

    await rds.deleteInstance(account, id, {});
    expect(running().filter((m) => m.service === "Relational Database Service")).toEqual([]);
    expect(vpcStore.deleteVpc(account.id, vpcId)).toBe(true);
    expect(rds.list(account.id, region, "rds-subnet-group")).toEqual([]);
    const [snap] = rds.list(account.id, region, "rds-snapshot");
    expect(snap).toMatchObject({ name: "before-delete", vpcId: null });
  });
});
