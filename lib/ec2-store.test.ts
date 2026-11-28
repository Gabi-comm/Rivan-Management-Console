import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultLaunchInput, usableIps, type LaunchInput } from "./ec2-plan";
import { computeRate, findAmi, publicIpRate, TERMINATED_VISIBLE_MS, TRANSITION_MS, volumeRate } from "./ec2-catalog";
import { defaultInput } from "./vpc-plan";
import { generateKeyPair } from "./ec2-keys";

let store: typeof import("./ec2-store");
let vpcStore: typeof import("./vpc-store");
let network: typeof import("./vpc-network");
let consoleData: typeof import("./console-data");
let db: typeof import("./db").db;
let directory: string;
const oldPath = process.env.DATABASE_PATH;
const account = { id: "account-a", accountId: "123456789012" };
const other = { id: "account-b", accountId: "210987654321" };
const region = "ap-southeast-1";
let input: LaunchInput;

const scalar = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
const meters = () => db.prepare("SELECT * FROM resources WHERE stopped_at IS NULL").all() as { id: string; service: string; hourly_rate: number; region: string }[];
const subnetFree = () => Number(vpcStore.getResource(account.id, input.subnetId)!.data.availableIps);
const advance = () => vi.advanceTimersByTime(TRANSITION_MS + 1);
function launch(overrides: Partial<LaunchInput> = {}) {
  const { instanceIds } = store.launchInstances(account, region, { ...input, ...overrides });
  return instanceIds[0];
}

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "rivan-ec2-"));
  process.env.DATABASE_PATH = join(directory, "test.db");
  ({ db } = await import("./db"));
  store = await import("./ec2-store"); vpcStore = await import("./vpc-store"); network = await import("./vpc-network"); consoleData = await import("./console-data");
  for (const a of [account, other]) db.prepare("INSERT INTO accounts (id, account_id, account_name, email, password_hash, created_at) VALUES (?, ?, ?, ?, 'unused', ?)").run(a.id, a.accountId, a.id, `${a.id}@test.invalid`, Date.now());
});
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-28T10:00:00Z"));
  for (const table of ["ec2_resources", "vpc_resources", "resources", "notifications"]) db.exec(`DELETE FROM ${table}`);
  const { vpcId } = vpcStore.createVpc(account, region, { ...defaultInput(region), mode: "vpc-and-more", name: "lab", s3Endpoint: false });
  const subnet = vpcStore.listResources(account.id, region, "subnet").find((s) => s.data.public)!;
  input = { ...defaultLaunchInput(), name: "web", vpcId, subnetId: subnet.id };
});
afterEach(() => { vi.useRealTimers(); });
afterAll(() => {
  db?.close();
  if (oldPath === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = oldPath;
  for (const suffix of ["", "-wal", "-shm"]) rmSync(join(directory, "test.db") + suffix, { force: true });
  rmdirSync(directory);
});

describe("EC2 launch and views", () => {
  it("launches instances, root volumes, a security group, unique IPs and all meters atomically", () => {
    const free = subnetFree();
    const result = store.launchInstances(account, region, { ...input, count: 2, tags: [{ key: "project", value: "lab" }] });
    expect(result.instanceIds).toHaveLength(2); expect(result.securityGroupId).toMatch(/^sg-[a-f0-9]{17}$/);
    const instances = store.listInstanceViews(account, region);
    expect(instances.every((i) => /^i-[a-f0-9]{17}$/.test(i.id) && i.state === "pending" && i.rootVolume?.sizeGiB === 8)).toBe(true);
    expect(new Set(instances.map((i) => i.privateIp)).size).toBe(2); expect(new Set(instances.map((i) => i.publicIp)).size).toBe(2);
    expect(instances[0].tags).toEqual([{ key: "Name", value: "web" }, { key: "project", value: "lab" }]);
    expect(instances[0].arn).toBe(`arn:rivan:ec2:${region}:${account.accountId}:instance/${instances[0].id}`);
    expect(instances[0].privateDns).toContain("compute.internal"); expect(instances[0].publicDns).toContain("compute.rivan.local");
    expect(subnetFree()).toBe(free - 2);
    const group = vpcStore.getResource(account.id, result.securityGroupId!)!;
    expect(group.data).toMatchObject({ ownerId: account.accountId, groupName: "launch-wizard-1", inbound: [{ port: "22", peer: "0.0.0.0/0" }], outbound: [{ protocol: "All" }] });
    expect(meters()).toHaveLength(6);
    expect(meters().filter((m) => m.service === "EC2 - Compute").every((m) => m.hourly_rate === computeRate(input.instanceType, findAmi(input.amiId), region))).toBe(true);
    expect(meters().filter((m) => m.service === "EC2 - Other").every((m) => m.hourly_rate === volumeRate("gp3", 8, region))).toBe(true);
    expect(instances[0].hourlyRate).toBe(computeRate(input.instanceType, findAmi(input.amiId), region) + publicIpRate(region));
    expect(store.launchOptions(account, region).suggestedGroupName).toBe("launch-wizard-2");
    expect(store.launchOptions(account, region).subnets.find((s) => s.id === input.subnetId)).toMatchObject({ public: true, freeIps: free - 2 });
    expect(vpcStore.runningInstancesByRegion(account.id)).toEqual({ [region]: 2 });
    expect(consoleData.runningResources(account.id)).toHaveLength(6);
    expect(consoleData.listNotifications(account.id).some((n) => n.kind === "ec2" && n.message.includes("Launched 2 instances"))).toBe(true);
    advance(); expect(store.listInstanceViews(account, region).every((i) => i.state === "running")).toBe(true);
    expect(store.ec2Counts(account, region)).toMatchObject({ instancesRunning: 2, instances: 2, volumes: 2, securityGroups: 2 });
  });
  it("rolls back a late meter failure, including new security groups and IP accounting", () => {
    const free = subnetFree(); const groupCount = vpcStore.listResources(account.id, region, "sg").length;
    db.exec("CREATE TEMP TRIGGER reject_ec2_volume BEFORE INSERT ON resources WHEN NEW.service = 'EC2 - Other' BEGIN SELECT RAISE(ABORT, 'test meter failure'); END");
    try { expect(() => launch()).toThrow(/test meter failure/); }
    finally { db.exec("DROP TRIGGER reject_ec2_volume"); }
    expect(store.listInstanceViews(account, region)).toEqual([]); expect(store.listVolumeViews(account, region)).toEqual([]);
    expect(meters()).toEqual([]); expect(subnetFree()).toBe(free); expect(vpcStore.listResources(account.id, region, "sg")).toHaveLength(groupCount);
  });
  it("rejects foreign resources, missing key pairs, duplicate group names and malformed input", () => {
    expect(() => store.launchInstances(other, region, input)).toThrow(store.Ec2InputError);
    expect(() => store.launchInstances(account, "us-east-1", input)).toThrow(store.Ec2InputError);
    expect(() => launch({ keyName: "missing" })).toThrow(/key pair/);
    const id = launch();
    expect(() => launch()).toThrow(/already exists/);
    expect(() => launch({ newSecurityGroup: { ...input.newSecurityGroup, name: "LAUNCH-WIZARD-1" } })).toThrow(/already exists/);
    expect(() => launch({ securityGroupIds: [input.subnetId], firewall: "existing" })).toThrow(/not in this VPC/);
    expect(() => store.launchInstances(account, region, { ...input, tags: [null] } as unknown as LaunchInput)).toThrow(store.Ec2InputError);
    expect(store.getInstanceView(other, id)).toBeNull(); expect(store.listInstanceViews(account, "us-east-1")).toEqual([]);
  });
  it("reports subnet exhaustion and does not allocate reserved addresses", () => {
    const subnet = vpcStore.getResource(account.id, input.subnetId)!;
    db.prepare("UPDATE vpc_resources SET data = ? WHERE id = ?").run(JSON.stringify({ ...subnet.data, cidr: "10.0.0.0/29", availableIps: 3 }), subnet.id);
    expect(() => launch({ count: 4 })).toThrow(`Subnet ${subnet.id} has only 3 free addresses.`);
    const id = launch({ count: 3 });
    expect(store.getInstanceView(account, id)!.privateIp).toBe("10.0.0.4"); expect(subnetFree()).toBe(0);
  });
});

describe("EC2 lifecycle", () => {
  it("stops and restarts with new compute/IP meters while retaining EBS metering", () => {
    const id = launch(); const initial = store.getInstanceView(account, id)!; const oldIds = meters().map((m) => m.id);
    store.changeInstanceState(account, [id], "stop");
    expect(store.getInstanceView(account, id)).toMatchObject({ state: "stopping", publicIp: null, publicDns: null, hourlyRate: 0 });
    expect(meters()).toHaveLength(1); expect(meters()[0].service).toBe("EC2 - Other");
    expect(scalar("SELECT COUNT(*) AS n FROM resources WHERE stopped_at IS NOT NULL")).toBe(2);
    advance(); expect(store.getInstanceView(account, id)!.state).toBe("stopped");
    store.updateInstance(account, id, { op: "instance-type", instanceType: "t3.small" });
    store.changeInstanceState(account, [id], "start");
    const started = store.getInstanceView(account, id)!;
    expect(started.state).toBe("pending"); expect(started.publicIp).toMatch(/^13\./); expect(started.launchTime).toBeGreaterThan(initial.launchTime);
    expect(started.privateIp).toBe(initial.privateIp); expect(started.hourlyRate).toBe(computeRate("t3.small", findAmi(input.amiId), region) + publicIpRate(region));
    expect(meters()).toHaveLength(3); expect(meters().filter((m) => oldIds.includes(m.id))).toHaveLength(1);
    advance(); store.changeInstanceState(account, [id], "reboot"); expect(store.getInstanceView(account, id)!.state).toBe("running");
    expect(meters()).toHaveLength(3);
  });
  it.each([true, false])("terminates with deleteOnTermination=%s and returns the subnet IP", (deleteOnTermination) => {
    const free = subnetFree(); const id = launch({ deleteOnTermination }); const volumeId = store.getInstanceView(account, id)!.rootVolume!.id;
    store.changeInstanceState(account, [id], "terminate");
    expect(subnetFree()).toBe(free); expect(store.getInstanceView(account, id)).toMatchObject({ state: "shutting-down", publicIp: null, hourlyRate: 0 });
    if (deleteOnTermination) { expect(store.listVolumeViews(account, region)).toEqual([]); expect(meters()).toEqual([]); }
    else {
      expect(store.listVolumeViews(account, region)).toMatchObject([{ id: volumeId, state: "available", attachedTo: null, device: null }]); expect(meters()).toHaveLength(1);
      store.deleteVolume(account.id, volumeId); expect(meters()).toEqual([]);
    }
    advance(); expect(store.getInstanceView(account, id)!.state).toBe("terminated");
    expect(store.ec2Counts(account, region).instances).toBe(0);
    vi.advanceTimersByTime(TERMINATED_VISIBLE_MS); expect(store.getInstanceView(account, id)).toBeNull();
  });
  it("enforces termination protection and rejects changes to terminated instances", () => {
    const id = launch({ terminationProtection: true });
    expect(() => store.changeInstanceState(account, [id], "terminate")).toThrow(`Turn off termination protection for ${id} first.`);
    expect(meters()).toHaveLength(3);
    store.updateInstance(account, id, { op: "termination-protection", enabled: false }); store.changeInstanceState(account, [id], "terminate");
    expect(() => store.updateInstance(account, id, { op: "tags", tags: [] })).toThrow(/cannot be changed/);
    expect(() => store.changeInstanceState(account, [id], "terminate")).toThrow(/shutting-down/);
  });
  it("validates all instances before applying a batch and rejects invalid states", () => {
    const { instanceIds: ids } = store.launchInstances(account, region, { ...input, count: 2 });
    expect(() => store.changeInstanceState(account, ids, "start")).toThrow(/pending/);
    expect(() => store.changeInstanceState(account, ids, "reboot")).toThrow(/pending/);
    store.changeInstanceState(account, [ids[1]], "stop"); const before = meters().map((m) => m.id);
    expect(() => store.changeInstanceState(account, ids, "stop")).toThrow(new RegExp(ids[1]));
    expect(store.getInstanceView(account, ids[0])!.state).toBe("pending"); expect(meters().map((m) => m.id)).toEqual(before);
    expect(() => store.changeInstanceState(account, Array(51).fill(ids[0]), "stop")).toThrow(/1 to 50/);
  });
  it("updates tags and security groups with ownership and state validation", () => {
    const id = launch({ autoAssignPublicIp: false });
    expect(meters()).toHaveLength(2); expect(store.getInstanceView(account, id)!.publicIp).toBeNull();
    store.updateInstance(account, id, { op: "tags", tags: [{ key: "Name", value: " api " }, { key: "env", value: "lab" }] });
    expect(store.getInstanceView(account, id)).toMatchObject({ name: "api", tags: [{ key: "Name", value: "api" }, { key: "env", value: "lab" }] });
    expect(() => store.updateInstance(account, id, { op: "instance-type", instanceType: "t3.small" })).toThrow(/Stop instance/);
    expect(() => store.updateInstance(account, id, { op: "security-groups", securityGroupIds: [input.subnetId] })).toThrow(/not in this VPC/);
    const defaultGroup = vpcStore.listResources(account.id, region, "sg").find((g) => g.data.groupName === "default")!;
    store.updateInstance(account, id, { op: "security-groups", securityGroupIds: [defaultGroup.id, defaultGroup.id] });
    expect(store.getInstanceView(account, id)!.securityGroups).toEqual([{ id: defaultGroup.id, name: "default" }]);
    expect(() => store.deleteVolume(account.id, store.getInstanceView(account, id)!.rootVolume!.id)).toThrow(/Only available/);
  });
});

describe("EC2 VPC dependencies and keys", () => {
  it("refuses VPC and security group deletion while an instance uses them", () => {
    const id = launch(); const groupId = store.getInstanceView(account, id)!.securityGroups[0].id;
    expect(() => vpcStore.deleteVpc(account.id, input.vpcId)).toThrow(vpcStore.VpcInputError);
    try { network.deleteNetworkResource(account.id, groupId); expect.fail("Expected a dependency error"); }
    catch (err) { expect(err).toBeInstanceOf(vpcStore.VpcInputError); expect((err as InstanceType<typeof vpcStore.VpcInputError>).errors.op).toContain(id); }
    store.changeInstanceState(account, [id], "terminate"); advance();
    network.deleteNetworkResource(account.id, groupId); expect(vpcStore.deleteVpc(account.id, input.vpcId)).toBe(true);
  });
  it("lists the instances using each security group until they terminate", () => {
    const id = launch(); const groupId = store.getInstanceView(account, id)!.securityGroups[0].id;
    expect(store.instancesBySecurityGroup(account.id, region).get(groupId)).toEqual([{ id, name: "web" }]);
    store.changeInstanceState(account, [id], "terminate"); advance();
    expect(store.instancesBySecurityGroup(account.id, region).get(groupId)).toBeUndefined();
  });
  it("associates an Elastic IP, keeps it through stop/start and frees it on termination", async () => {
    const id = launch(); advance();
    const { id: eipId } = network.createNetworkResource(account, region, "eip", { name: "web-ip" });
    const eipIp = String(vpcStore.getResource(account.id, eipId)!.data.publicIp);
    const ipMeters = () => meters().filter((m) => m.service === "Virtual Private Cloud" && m.id.startsWith(`${id}#ipv4`));
    expect(ipMeters()).toHaveLength(1);

    await network.runNetworkAction(account, eipId, "associate", { instanceId: id });
    expect(store.getInstanceView(account, id)).toMatchObject({ publicIp: eipIp, elasticIpId: eipId });
    expect(ipMeters()).toHaveLength(0); // the Elastic IP's own meter bills the address
    expect(() => network.deleteNetworkResource(account.id, eipId)).toThrow(vpcStore.VpcInputError);

    store.changeInstanceState(account, [id], "stop"); advance();
    expect(store.getInstanceView(account, id)!.publicIp).toBe(eipIp);
    store.changeInstanceState(account, [id], "start"); advance();
    expect(store.getInstanceView(account, id)!.publicIp).toBe(eipIp);
    expect(ipMeters()).toHaveLength(0);

    await network.runNetworkAction(account, eipId, "disassociate", {});
    const view = store.getInstanceView(account, id)!;
    expect(view.elasticIpId).toBeNull(); expect(view.publicIp).not.toBe(eipIp); expect(ipMeters()).toHaveLength(1);

    await network.runNetworkAction(account, eipId, "associate", { instanceId: id });
    store.changeInstanceState(account, [id], "terminate"); advance();
    expect(vpcStore.getResource(account.id, eipId)).toMatchObject({ state: "unassociated", data: { associatedWith: null } });
    network.deleteNetworkResource(account.id, eipId);
  });
  it("rejects malformed VPC requests with field errors instead of crashing", () => {
    expect(() => vpcStore.createVpc(account, region, { mode: "vpc-only", cidr: "10.9.0.0/16" } as never)).not.toThrow();
    try { vpcStore.createVpc(account, region, { cidr: "10.8.0.0/16", tags: "x", azCount: 9 } as never); expect.fail("Expected field errors"); }
    catch (err) { expect((err as InstanceType<typeof vpcStore.VpcInputError>).errors).toMatchObject({ tags: expect.any(String), azCount: expect.any(String) }); }
  });
  it("allows VPC deletion after termination without an EC2 read", () => {
    const id = launch();
    store.changeInstanceState(account, [id], "terminate");
    advance();
    expect(vpcStore.deleteVpc(account.id, input.vpcId)).toBe(true);
    expect(db.prepare("SELECT state FROM ec2_resources WHERE id = ?").get(id)).toEqual({ state: "terminated" });
  });
  it("settles due launches when only the VPC dashboard is read", () => {
    const id = launch();
    advance();
    expect(vpcStore.runningInstancesByRegion(account.id)).toEqual({ [region]: 1 });
    expect(db.prepare("SELECT state FROM ec2_resources WHERE id = ?").get(id)).toEqual({ state: "running" });
  });
  it("creates/imports/deletes region-scoped keys without storing private material", () => {
    const key = store.createKeyPair(account, region, " lab ", "ed25519");
    expect(key).toMatchObject({ name: "lab", fileName: "lab.pem" }); expect(key.privateKey).toContain("BEGIN OPENSSH PRIVATE KEY");
    expect(JSON.stringify(db.prepare("SELECT * FROM ec2_resources").all())).not.toContain("PRIVATE KEY");
    expect(() => store.createKeyPair(account, region, "lab", "rsa")).toThrow(/already exists/);
    const generated = generateKeyPair("rsa", "imported");
    const imported = store.importKeyPair(account, region, "imported", generated.publicKey + " imported");
    expect(store.listKeyPairViews(account, region).find((k) => k.id === imported.id)).toMatchObject({ imported: true, fingerprint: generated.fingerprint, publicKey: generated.publicKey });
    expect(store.listKeyPairViews(account, "us-east-1")).toEqual([]);
    const id = launch({ keyName: key.name }); expect(store.listKeyPairViews(account, region).find((k) => k.id === key.id)!.usedBy).toEqual([id]);
    expect(() => store.deleteKeyPair(other.id, key.id)).toThrow(/not found/);
    store.deleteKeyPair(account.id, key.id); expect(store.getInstanceView(account, id)!.keyName).toBe("lab");
    store.deleteKeyPair(account.id, imported.id); expect(store.listKeyPairViews(account, region)).toEqual([]);
    expect(() => store.importKeyPair(account, region, "secret", generated.privateKey)).toThrow(/private key/);
  });
  it("derives free IP counts from instances rather than trusting cached subnet counters", () => {
    const id = launch();
    const subnet = vpcStore.getResource(account.id, input.subnetId)!;
    db.prepare("UPDATE vpc_resources SET data = ? WHERE id = ?").run(JSON.stringify({ ...subnet.data, availableIps: 999999 }), subnet.id);
    expect(store.launchOptions(account, region).subnets.find((s) => s.id === subnet.id)!.freeIps).toBe(usableIps(String(subnet.data.cidr)) - 1);
    expect(store.getInstanceView(account, id)!.stateReason).toBe("User initiated (2026-11-28 10:00 UTC)");
  });
});

describe("EC2 settlement transactions", () => {
  it("does not open a write transaction when no transition or purge is due", () => {
    const exec = vi.spyOn(db, "exec");
    try {
      store.listInstanceViews(account, region);
      expect(exec).not.toHaveBeenCalled();
      const id = launch();
      exec.mockClear();
      store.getInstanceView(account, id);
      expect(exec).not.toHaveBeenCalled();
      advance();
      store.settle(account.id);
      expect(exec).toHaveBeenCalledWith("BEGIN IMMEDIATE");
      exec.mockClear();
      store.listInstanceViews(account, region);
      expect(exec).not.toHaveBeenCalled();
    } finally {
      exec.mockRestore();
    }
  });
  it("settles inside an existing transaction without committing it", () => {
    const id = launch();
    advance();
    db.exec("BEGIN IMMEDIATE");
    try {
      store.settle(account.id);
      expect(db.isTransaction).toBe(true);
      expect(db.prepare("SELECT state FROM ec2_resources WHERE id = ?").get(id)).toEqual({ state: "running" });
    } finally {
      db.exec("ROLLBACK");
    }
    expect(db.prepare("SELECT state FROM ec2_resources WHERE id = ?").get(id)).toEqual({ state: "pending" });
  });
  it("purges a long-expired termination on VPC access in the same pass", () => {
    const id = launch();
    store.changeInstanceState(account, [id], "terminate");
    vi.advanceTimersByTime(TRANSITION_MS + TERMINATED_VISIBLE_MS + 1);
    expect(vpcStore.runningInstancesByRegion(account.id)).toEqual({});
    expect(db.prepare("SELECT id FROM ec2_resources WHERE id = ?").get(id)).toBeUndefined();
  });
});
