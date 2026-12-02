import "server-only";
import { randomBytes, randomInt } from "node:crypto";
import { addNotification } from "./console-data";
import { db } from "./db";
import { sendNotificationEmail } from "./mail";
import { hourlyRate } from "./pricing";
import { RDS_SIMULATED, agent, AgentError } from "./rds-agent";
import { RDS_CA, RDS_CLASSES, RDS_PARAMETERS, engineInfo, engineOfFamily, familyOf, majorOf, type RdsEngine } from "./rds-catalog";
import type { VpcType } from "./vpc-catalog";
import { VpcInputError, getResource, listResources, type VpcResource } from "./vpc-store";
import { ensureServiceLinkedRole } from "./iam-store";
import { allocateIps } from "./ec2-plan";
import { usedIps } from "./ec2-store";
import { runtimeRefreshRegion } from "./ec2-runtime";

/**
 * Rivan RDS. DB instances, snapshots and their settings are rows in vpc_resources
 * (types rds-instance, rds-snapshot, …); the databases themselves run in the rds-agent.
 */

type Account = { id: string; accountId: string };
const T = (t: string) => t as VpcType;
const hex = (n: number) => randomBytes(Math.ceil(n / 2)).toString("hex").slice(0, n);
export const list = (accountUuid: string, region: string, type: string) => listResources(accountUuid, region, T(type));

function insert(accountUuid: string, region: string, r: { id: string; type: string; name: string; vpcId: string | null; state: string; data: object }) {
  db.prepare(
    "INSERT INTO vpc_resources (id, account_id, region, type, name, vpc_id, state, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(r.id, accountUuid, region, r.type, r.name, r.vpcId, r.state, JSON.stringify(r.data), Date.now());
}
export function saveRow(accountUuid: string, r: VpcResource) {
  db.prepare("UPDATE vpc_resources SET name = ?, vpc_id = ?, state = ?, data = ? WHERE id = ? AND account_id = ?").run(
    r.name, r.vpcId, r.state, JSON.stringify(r.data), r.id, accountUuid,
  );
}
const patch = (accountUuid: string, r: VpcResource, state: string | null, data: Record<string, unknown> = {}) => {
  const next = { ...r, state: state ?? r.state, data: { ...r.data, ...data } };
  saveRow(accountUuid, next);
  return next;
};

function meter(accountUuid: string, id: string, type: string, name: string, region: string, rate: number) {
  db.prepare(
    `INSERT INTO resources (id, account_id, service, type, name, region, status, hourly_rate, started_at)
     VALUES (?, ?, 'Relational Database Service', ?, ?, ?, 'running', ?, ?)`,
  ).run(id, accountUuid, type, name, region, rate, Date.now());
}
function stopMeters(accountUuid: string, prefix: string, onlyCompute = false) {
  db.prepare(
    `UPDATE resources SET stopped_at = ?, status = 'stopped' WHERE account_id = ? AND stopped_at IS NULL AND (id = ? OR id LIKE ?) ${onlyCompute ? "AND type = 'DB instance'" : ""}`,
  ).run(Date.now(), accountUuid, prefix, `${prefix}@%`);
}
function startComputeMeter(accountUuid: string, r: VpcResource) {
  meter(accountUuid, `${r.id}@${Date.now()}`, "DB instance", r.name, r.region, hourlyRate(`rds:${String(r.data.instanceClass)}`, r.region));
}

// ---------------- Events and subscriptions ----------------

export function addRdsEvent(account: Account, region: string, source: { id: string; name: string; type: string }, category: string, message: string) {
  insert(account.id, region, {
    id: `rds-evt-${hex(17)}`, type: "rds-event", name: source.name, vpcId: null, state: "recorded",
    data: { sourceId: source.id, sourceType: source.type, category, message },
  });
  for (const sub of list(account.id, region, "rds-event-sub")) {
    const d = sub.data as { enabled?: boolean; sourceType?: string; categories?: string[]; email?: string; sourceIds?: string };
    if (!d.enabled || !d.email) continue;
    if (d.sourceType && d.sourceType !== "all" && d.sourceType !== source.type) continue;
    if (d.categories?.length && !d.categories.includes(category)) continue;
    const ids = String(d.sourceIds ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (ids.length && !ids.includes(source.name) && !ids.includes(source.id)) continue;
    sendNotificationEmail(d.email, `RDS ${category}: ${source.name}`, `${message}\n\nSource: ${source.name} (${source.type})\nRegion: ${region}\nSubscription: ${sub.name}`).catch(() => {});
  }
}

// ---------------- Validation ----------------

const IDENT = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const USERNAME = /^[A-Za-z][A-Za-z0-9_]{0,15}$/;
const PASSWORD = /^[A-Za-z0-9!#$%^&*()_+\-=.,~:;?[\]{}|<>]{8,41}$/;
const DBNAME = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;

export function generatePassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  let p = "";
  for (let i = 0; i < 20; i++) p += chars[randomInt(chars.length)];
  return `${p}!${randomInt(10)}`;
}

function checkIdentifier(accountUuid: string, region: string, identifier: string, type = "rds-instance", key = "identifier") {
  if (!identifier || identifier.length > 63 || !IDENT.test(identifier)) {
    throw new VpcInputError({ [key]: "Use 1 to 63 lowercase letters, numbers and single hyphens, starting with a letter." });
  }
  if (list(accountUuid, region, type).some((r) => r.name === identifier)) {
    throw new VpcInputError({ [key]: `${identifier} is already used in this Region.` });
  }
}

function checkPassword(pw: string, key = "password") {
  if (!PASSWORD.test(pw)) {
    throw new VpcInputError({ [key]: "Use 8 to 41 printable characters. Don't use / ' \" @, spaces or backslashes." });
  }
}

/** Parameters to pass to the database, from its custom parameter group. */
export function paramsFor(accountUuid: string, instance: { data: Record<string, unknown> }): Record<string, string> {
  const pg = instance.data.paramGroupId ? getResource(accountUuid, String(instance.data.paramGroupId)) : null;
  return (pg?.data.parameters as Record<string, string>) ?? {};
}

export function parseParameters(text: string, family: string): Record<string, string> {
  const allowed = RDS_PARAMETERS[engineOfFamily(family)];
  const out: Record<string, string> = {};
  text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).forEach((line, i) => {
    const eq = line.indexOf("=");
    const key = line.slice(0, eq < 0 ? undefined : eq).trim();
    const value = eq < 0 ? "" : line.slice(eq + 1).trim();
    const p = allowed.find((a) => a.name === key);
    if (!p) throw new VpcInputError({ parameters: `Line ${i + 1}: ${key} can't be changed here. You can set: ${allowed.map((a) => a.name).join(", ")}.` });
    if (!p.pattern.test(value)) throw new VpcInputError({ parameters: `Line ${i + 1}: "${value}" isn't a valid value for ${key}.` });
    out[key] = value;
  });
  return out;
}

// ---------------- Subnet groups ----------------

/** The default subnet group for a VPC, made on first use like RDS does. */
function defaultSubnetGroup(account: Account, region: string): VpcResource {
  const existing = list(account.id, region, "rds-subnet-group");
  if (existing.length) return existing[0];
  for (const vpc of list(account.id, region, "vpc")) {
    const subnets = list(account.id, region, "subnet").filter((s) => s.vpcId === vpc.id);
    const azs = new Set(subnets.map((s) => String(s.data.az)));
    if (azs.size >= 2) {
      const id = `rds-sng-${hex(17)}`;
      insert(account.id, region, {
        id, type: "rds-subnet-group", name: `default-${vpc.id}`, vpcId: vpc.id, state: "complete",
        data: { description: "Created from the Rivan RDS console", subnetIds: subnets.map((s) => s.id), ownerId: account.accountId, tags: [] },
      });
      return getResource(account.id, id)!;
    }
  }
  throw new VpcInputError({ subnetGroupId: "Create a VPC with subnets in at least two Availability Zones first." });
}

function ensureDefaultOptionGroup(account: Account, region: string, engine: RdsEngine, major: string) {
  if (engine === "postgres") return null;
  const name = `default:${engine}-${major.replace(".", "-")}`;
  const found = list(account.id, region, "rds-option-group").find((g) => g.name === name);
  if (found) return found.id;
  const id = `rds-og-${hex(17)}`;
  insert(account.id, region, {
    id, type: "rds-option-group", name, vpcId: null, state: "available",
    data: { description: `Default option group for ${engine} ${major}`, engine, major, options: [], default: true, ownerId: account.accountId, tags: [] },
  });
  return id;
}

// ---------------- Create ----------------

export type CreateInput = {
  mode?: "easy" | "standard";
  identifier: string;
  engine: string;
  engineVersion?: string;
  instanceClass?: string;
  storageGb?: number;
  masterUsername?: string;
  password?: string;
  autoPassword?: boolean;
  dbName?: string;
  subnetGroupId?: string;
  securityGroupIds?: string[];
  public?: boolean;
  az?: string;
  paramGroupId?: string;
  optionGroupId?: string;
  backupRetention?: number;
  deletionProtection?: boolean;
  restoreFrom?: string; // snapshot resource id
};

export async function createInstance(account: Account, region: string, input: CreateInput): Promise<{ id: string; password?: string }> {
  ensureServiceLinkedRole(account, "rds");
  const errors: Record<string, string> = {};
  const identifier = String(input.identifier ?? "").trim().toLowerCase();
  const engine = engineInfo(String(input.engine));
  if (!engine) throw new VpcInputError({ engine: "Choose an engine." });
  const version = engine.versions.find((v) => v.version === input.engineVersion) ?? engine.versions[0];
  const cls = RDS_CLASSES.find((c) => c.id === (input.instanceClass ?? "db.t3.micro"));
  if (!cls) errors.instanceClass = "Choose an instance class.";
  const storageGb = Number(input.storageGb ?? 20);
  if (!Number.isInteger(storageGb) || storageGb < 20 || storageGb > 6144) errors.storageGb = "Allocated storage goes from 20 to 6,144 GiB.";
  const username = String(input.masterUsername ?? (engine.id === "postgres" ? "postgres_admin" : "admin")).trim();
  if (!USERNAME.test(username) || ["root", "postgres", "mysql", "rdsadmin"].includes(username.toLowerCase())) {
    errors.masterUsername = "Use 1 to 16 letters, numbers and underscores, starting with a letter. root, postgres and rdsadmin are reserved.";
  }
  const password = input.autoPassword ? generatePassword() : String(input.password ?? "");
  const dbName = String(input.dbName ?? "").trim();
  if (dbName && !DBNAME.test(dbName)) errors.dbName = "Use letters, numbers and underscores, starting with a letter (up to 63).";
  const backupRetention = Number(input.backupRetention ?? 1);
  if (!Number.isInteger(backupRetention) || backupRetention < 0 || backupRetention > 35) errors.backupRetention = "Keep backups for 0 to 35 days.";
  if (Object.keys(errors).length) throw new VpcInputError(errors);
  checkIdentifier(account.id, region, identifier);
  if (!input.autoPassword) checkPassword(password);

  const sng = input.subnetGroupId ? getResource(account.id, input.subnetGroupId) : defaultSubnetGroup(account, region);
  if (!sng || (sng.type as string) !== "rds-subnet-group") throw new VpcInputError({ subnetGroupId: "Choose a DB subnet group." });
  const vpc = getResource(account.id, String(sng.vpcId));
  const sgIds = (input.securityGroupIds ?? []).length ? input.securityGroupIds! : vpc?.data.defaultSecurityGroupId ? [String(vpc.data.defaultSecurityGroupId)] : [];
  for (const sg of sgIds) {
    const g = getResource(account.id, sg);
    if (!g || g.type !== "sg" || g.vpcId !== sng.vpcId) throw new VpcInputError({ securityGroupIds: "Choose security groups in the subnet group's VPC." });
  }
  const subnets = ((sng.data.subnetIds as string[]) ?? []).map((s) => getResource(account.id, s)).filter(Boolean) as VpcResource[];
  const azs = [...new Set(subnets.map((s) => String(s.data.az)))];
  const az = input.az && azs.includes(input.az) ? input.az : azs[randomInt(Math.max(1, azs.length))] ?? `${region}a`;
  const family = familyOf(engine.id, version.version);
  let paramGroupId: string | null = null;
  if (input.paramGroupId) {
    const pg = getResource(account.id, input.paramGroupId);
    if (!pg || pg.data.family !== family) throw new VpcInputError({ paramGroupId: `Choose a parameter group for ${family}.` });
    paramGroupId = pg.id;
  }

  let snapshot: VpcResource | null = null;
  if (input.restoreFrom) {
    snapshot = getResource(account.id, input.restoreFrom);
    if (!snapshot || (snapshot.type as string) !== "rds-snapshot" || snapshot.state !== "available") {
      throw new VpcInputError({ restoreFrom: "That snapshot isn't available." });
    }
  }

  const id = `db-${hex(17)}`;
  const placement = placeInSubnet(account.id, subnets, az);
  const optionGroupId = input.optionGroupId || ensureDefaultOptionGroup(account, region, engine.id, version.major);
  const data = {
    identifier, engine: engine.id, engineVersion: version.version, major: version.major, family, instanceClass: cls!.id,
    storageGb, storageType: "gp3", masterUsername: username, dbName, port: engine.port, public: !!input.public,
    subnetGroupId: sng.id, securityGroupIds: sgIds, az, paramGroupId, optionGroupId, backupRetention,
    deletionProtection: !!input.deletionProtection, ca: RDS_CA.current, hostPort: null, paramStatus: "in-sync",
    lastBackupAt: null, restoredFrom: snapshot?.id ?? null, simulated: RDS_SIMULATED, ownerId: account.accountId, tags: [],
    subnetId: placement?.subnetId ?? null, privateIp: placement?.privateIp ?? null,
  };
  if (!RDS_SIMULATED) {
    await agent.create({
      id, engine: engine.id, version: version.major, instanceClass: cls!.id, username, password, dbName: dbName || undefined,
      public: !!input.public, params: paramsFor(account.id, { data }), restoreFrom: snapshot?.id,
    });
  }
  insert(account.id, region, { id, type: "rds-instance", name: identifier, vpcId: String(sng.vpcId), state: "creating", data });
  const row = getResource(account.id, id)!;
  startComputeMeter(account.id, row);
  meter(account.id, `${id}:storage`, "DB storage", `${identifier} storage`, region, hourlyRate("rds:storage-gb", region, storageGb));
  addRdsEvent(account, region, { id, name: identifier, type: "db-instance" }, "creation", snapshot ? `DB instance created from snapshot ${snapshot.name}.` : "DB instance created.");
  addNotification(account.id, "rds", `Creating DB instance ${identifier} (${engine.label} ${version.version}).`);
  return { id, password: input.autoPassword ? password : undefined };
}

/** A private IP for the database in its Availability Zone's subnet (like the RDS network interface). */
function placeInSubnet(accountUuid: string, subnets: VpcResource[], az: string): { subnetId: string; privateIp: string } | null {
  const subnet = subnets.find((s) => s.data.az === az) ?? subnets[0];
  if (!subnet) return null;
  const ip = allocateIps(String(subnet.data.cidr), usedIps(accountUuid, subnet.id), 1)?.[0];
  return ip ? { subnetId: subnet.id, privateIp: ip } : null;
}

/** Databases created before they had a private IP get one (so they can join their VPC network). */
function backfillPlacement(accountUuid: string, r: VpcResource): boolean {
  if (r.data.privateIp || !r.data.subnetGroupId) return false;
  const sng = getResource(accountUuid, String(r.data.subnetGroupId));
  const subnets = ((sng?.data.subnetIds as string[]) ?? []).map((s) => getResource(accountUuid, s)).filter(Boolean) as VpcResource[];
  const placement = placeInSubnet(accountUuid, subnets, String(r.data.az));
  if (!placement) return false;
  saveRow(accountUuid, { ...r, data: { ...r.data, ...placement } });
  return true;
}

// ---------------- Status sync ----------------

const TRANSITIONAL = ["creating", "starting", "stopping", "rebooting", "modifying", "backing-up", "deleting"];

/** Bring transitional instances up to date with the agent (or the simulation clock). */
export async function syncInstances(account: Account, region: string): Promise<VpcResource[]> {
  let rows = list(account.id, region, "rds-instance");
  let vpcChanged = false;
  if (rows.some((r) => backfillPlacement(account.id, r))) {
    vpcChanged = true;
    rows = list(account.id, region, "rds-instance");
  }
  await Promise.all(
    rows.filter((r) => TRANSITIONAL.includes(r.state) || (!RDS_SIMULATED && r.state === "available")).map(async (r) => {
      if (r.state === "backing-up") return;
      if (r.data.simulated || RDS_SIMULATED) {
        const since = Number(r.data.stateSince ?? r.createdAt);
        if (TRANSITIONAL.includes(r.state) && Date.now() - since > 8000) {
          const next = r.state === "stopping" ? "stopped" : "available";
          patch(account.id, r, next, { paramStatus: r.state === "rebooting" || r.state === "modifying" ? "in-sync" : r.data.paramStatus });
          if (r.state === "creating") addRdsEvent(account, region, { id: r.id, name: r.name, type: "db-instance" }, "availability", "DB instance is available.");
        }
        return;
      }
      try {
        const s = await agent.status(r.id);
        let state = r.state;
        if (s.state === "available") state = "available";
        else if (s.state === "stopped") state = r.state === "starting" ? "starting" : "stopped";
        else if (s.state === "failed") state = "failed";
        else if (s.state === "incompatible-parameters") state = "incompatible-parameters";
        else if (s.state === "deleted") state = "failed";
        if (state !== r.state || s.hostPort !== r.data.hostPort) {
          patch(account.id, r, state, {
            hostPort: s.hostPort ?? null, failure: s.message ?? null,
            paramStatus: state === "available" && (r.state === "rebooting" || r.state === "modifying") ? "in-sync" : r.data.paramStatus,
          });
          if (state !== r.state && state === "available" && r.state === "creating") {
            addRdsEvent(account, region, { id: r.id, name: r.name, type: "db-instance" }, "availability", "DB instance is available.");
          }
          // Running or not changes who can reach it (its VPC network, peers' security group rules).
          if (state !== r.state && (state === "available" || r.state === "available")) vpcChanged = true;
          if (state === "failed" && r.state !== "failed") {
            addRdsEvent(account, region, { id: r.id, name: r.name, type: "db-instance" }, "failure", `DB instance failed: ${s.message ?? "unknown error"}.`);
          }
        }
      } catch {
        // Agent unreachable: leave the state as it is.
      }
    }),
  );
  runAutomatedBackups(account, region);
  if (vpcChanged) await runtimeRefreshRegion(account, region);
  return list(account.id, region, "rds-instance");
}

// ---------------- Instance actions ----------------

function instance(accountUuid: string, id: string) {
  const r = getResource(accountUuid, id);
  if (!r || (r.type as string) !== "rds-instance") throw new VpcInputError({ resource: "DB instance not found." });
  return r;
}

export async function instanceAction(account: Account, id: string, action: "start" | "stop" | "reboot") {
  const r = instance(account.id, id);
  const need = action === "start" ? ["stopped"] : ["available", "incompatible-parameters"];
  if (!need.includes(r.state)) throw new VpcInputError({ op: `You can't ${action} a DB instance that is ${r.state}.` });
  if (!RDS_SIMULATED && !r.data.simulated) {
    // A reboot also applies pending parameter group changes, so rebuild with the current parameters.
    if (action === "reboot" && r.data.paramStatus === "pending-reboot") await agent.modify(id, { params: paramsFor(account.id, r) });
    else await agent[action](id);
  }
  const state = action === "start" ? "starting" : action === "stop" ? "stopping" : "rebooting";
  patch(account.id, r, state, { stateSince: Date.now() });
  if (action === "stop") stopMeters(account.id, id, true);
  if (action === "start") startComputeMeter(account.id, r);
  const words = { start: "started", stop: "stopped", reboot: "rebooted" };
  addRdsEvent(account, r.region, { id, name: r.name, type: "db-instance" }, "availability", `DB instance ${words[action]}.`);
}

export type ModifyInput = {
  instanceClass?: string;
  storageGb?: number;
  password?: string;
  public?: boolean;
  backupRetention?: number;
  paramGroupId?: string | null;
  deletionProtection?: boolean;
  securityGroupIds?: string[];
};

export async function modifyInstance(account: Account, id: string, input: ModifyInput) {
  const r = instance(account.id, id);
  if (!["available", "stopped", "incompatible-parameters"].includes(r.state)) {
    throw new VpcInputError({ op: `Wait until the DB instance is available (it's ${r.state}).` });
  }
  const d = r.data;
  const changes: Record<string, unknown> = {};
  const recreate: { instanceClass?: string; public?: boolean; params?: Record<string, string> } = {};
  if (input.instanceClass && input.instanceClass !== d.instanceClass) {
    if (!RDS_CLASSES.some((c) => c.id === input.instanceClass)) throw new VpcInputError({ instanceClass: "Choose an instance class." });
    changes.instanceClass = recreate.instanceClass = input.instanceClass;
  }
  if (input.storageGb !== undefined && Number(input.storageGb) !== d.storageGb) {
    const s = Number(input.storageGb);
    if (!Number.isInteger(s) || s < Number(d.storageGb) || s > 6144) throw new VpcInputError({ storageGb: `Storage can only grow, from ${String(d.storageGb)} up to 6,144 GiB.` });
    changes.storageGb = s;
  }
  if (input.public !== undefined && input.public !== d.public) changes.public = recreate.public = input.public;
  if (input.backupRetention !== undefined) {
    const b = Number(input.backupRetention);
    if (!Number.isInteger(b) || b < 0 || b > 35) throw new VpcInputError({ backupRetention: "Keep backups for 0 to 35 days." });
    changes.backupRetention = b;
  }
  if (input.deletionProtection !== undefined) changes.deletionProtection = !!input.deletionProtection;
  if (input.paramGroupId !== undefined && (input.paramGroupId || null) !== d.paramGroupId) {
    if (input.paramGroupId) {
      const pg = getResource(account.id, input.paramGroupId);
      if (!pg || pg.data.family !== d.family) throw new VpcInputError({ paramGroupId: `Choose a parameter group for ${String(d.family)}.` });
    }
    changes.paramGroupId = input.paramGroupId || null;
    changes.paramStatus = "pending-reboot";
  }
  if (input.securityGroupIds) {
    for (const sg of input.securityGroupIds) {
      const g = getResource(account.id, sg);
      if (!g || g.type !== "sg" || g.vpcId !== r.vpcId) throw new VpcInputError({ securityGroupIds: "Choose security groups in the DB instance's VPC." });
    }
    changes.securityGroupIds = input.securityGroupIds;
  }
  if (input.password) checkPassword(input.password);
  if (!Object.keys(changes).length && !input.password) throw new VpcInputError({ op: "Nothing changed." });

  const live = !RDS_SIMULATED && !d.simulated;
  if (live && input.password) await agent.password(id, input.password);
  const needsRebuild = Object.keys(recreate).length > 0;
  if (needsRebuild) {
    recreate.params = paramsFor(account.id, { data: { ...d, ...changes } });
    if (live) await agent.modify(id, recreate);
    changes.paramStatus = "in-sync";
  }
  const next = patch(account.id, r, needsRebuild ? "modifying" : r.state, { ...changes, stateSince: Date.now() });
  if (changes.instanceClass && r.state !== "stopped") {
    stopMeters(account.id, id, true);
    startComputeMeter(account.id, next);
  }
  if (changes.storageGb) {
    stopMeters(account.id, `${id}:storage`);
    meter(account.id, `${id}:storage@${Date.now()}`, "DB storage", `${r.name} storage`, r.region, hourlyRate("rds:storage-gb", r.region, Number(changes.storageGb)));
  }
  const what = [...Object.keys(changes).filter((k) => !["stateSince", "paramStatus"].includes(k)), ...(input.password ? ["master password"] : [])];
  addRdsEvent(account, r.region, { id, name: r.name, type: "db-instance" }, "configuration change", `Modified ${what.join(", ")}.`);
  // New security groups: new rules on the database and on instances that reference them.
  if (changes.securityGroupIds) await runtimeRefreshRegion(account, r.region);
}

export async function deleteInstance(account: Account, id: string, opts: { finalSnapshotName?: string; retainBackups?: boolean }) {
  const r = instance(account.id, id);
  if (r.data.deletionProtection) throw new VpcInputError({ op: "Turn off deletion protection first (Modify)." });
  if (["creating", "modifying", "backing-up"].includes(r.state)) throw new VpcInputError({ op: `Wait until the DB instance is available (it's ${r.state}).` });
  if (opts.finalSnapshotName) {
    if (r.state !== "available") throw new VpcInputError({ finalSnapshotName: "Start the DB instance to take a final snapshot, or skip it." });
    await createSnapshot(account, r.region, id, opts.finalSnapshotName, "manual");
  }
  const proxy = list(account.id, r.region, "rds-proxy").find((p) => p.data.targetInstanceId === id);
  if (proxy) throw new VpcInputError({ op: `Proxy ${proxy.name} still targets this DB instance. Delete it or change its target first.` });
  if (!RDS_SIMULATED && !r.data.simulated) await agent.remove(id).catch((e: unknown) => { if (!(e instanceof AgentError) || e.status !== 404) throw e; });
  stopMeters(account.id, id);
  stopMeters(account.id, `${id}:storage`);
  // System snapshots go with the instance unless the user keeps automated backups.
  for (const s of list(account.id, r.region, "rds-snapshot").filter((s) => s.data.instanceId === id && s.data.kind === "system")) {
    if (opts.retainBackups) patch(account.id, s, null, { retained: true });
    else await deleteSnapshot(account, s.id);
  }
  db.prepare("DELETE FROM vpc_resources WHERE account_id = ? AND id = ?").run(account.id, id);
  addRdsEvent(account, r.region, { id, name: r.name, type: "db-instance" }, "deletion", "DB instance deleted.");
  await runtimeRefreshRegion(account, r.region);
}

// ---------------- Snapshots ----------------

export async function createSnapshot(account: Account, region: string, instanceId: string, name: string, kind: "manual" | "system") {
  const r = instance(account.id, instanceId);
  const snapName = kind === "system" ? `rds:${r.name}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}` : name.trim().toLowerCase();
  if (kind === "manual") checkIdentifier(account.id, region, snapName, "rds-snapshot", "name");
  if (r.state !== "available") throw new VpcInputError({ instanceId: "The DB instance must be available to take a snapshot." });
  const id = `rds-snap-${hex(17)}`;
  let sizeBytes = 0;
  const live = !RDS_SIMULATED && !r.data.simulated;
  if (live) {
    patch(account.id, r, "backing-up");
    try {
      sizeBytes = (await agent.snapshot(instanceId, id)).sizeBytes;
    } finally {
      patch(account.id, getResource(account.id, instanceId)!, "available");
    }
  }
  insert(account.id, region, {
    id, type: "rds-snapshot", name: snapName, vpcId: r.vpcId, state: "available",
    data: {
      kind, instanceId, instanceName: r.name, engine: r.data.engine, engineVersion: r.data.engineVersion, major: r.data.major,
      family: r.data.family, storageGb: r.data.storageGb, masterUsername: r.data.masterUsername, dbName: r.data.dbName,
      instanceCreatedAt: r.createdAt, sizeBytes, simulated: !live, ownerId: account.accountId, tags: [],
    },
  });
  if (kind === "system") patch(account.id, getResource(account.id, instanceId)!, null, { lastBackupAt: Date.now() });
  addRdsEvent(account, region, { id: instanceId, name: r.name, type: "db-instance" }, "backup", kind === "system" ? "Automated backup finished." : `Manual snapshot ${snapName} created.`);
  return { id };
}

export async function deleteSnapshot(account: Account, id: string) {
  const s = getResource(account.id, id);
  if (!s || (s.type as string) !== "rds-snapshot") throw new VpcInputError({ resource: "Snapshot not found." });
  if (!RDS_SIMULATED && !s.data.simulated) await agent.deleteSnapshot(id).catch(() => {});
  db.prepare("DELETE FROM vpc_resources WHERE account_id = ? AND id = ?").run(account.id, id);
}

/** Daily automated backups, kept for each instance's retention period. Runs lazily on page loads. */
let backupRunning = false;
export function runAutomatedBackups(account: Account, region: string) {
  if (backupRunning) return;
  backupRunning = true;
  (async () => {
    try {
      const day = 24 * 3600_000;
      for (const r of list(account.id, region, "rds-instance")) {
        const keep = Number(r.data.backupRetention ?? 0);
        if (keep > 0 && r.state === "available" && Date.now() - Number(r.data.lastBackupAt ?? 0) > day && Date.now() - r.createdAt > 60_000) {
          await createSnapshot(account, region, r.id, "", "system").catch(() => {});
        }
        for (const s of list(account.id, region, "rds-snapshot").filter((x) => x.data.instanceId === r.id && x.data.kind === "system" && !x.data.retained)) {
          if (keep === 0 || Date.now() - s.createdAt > keep * day) await deleteSnapshot(account, s.id).catch(() => {});
        }
      }
    } finally {
      backupRunning = false;
    }
  })();
}

export async function restoreSnapshot(account: Account, snapshotId: string, input: CreateInput) {
  const s = getResource(account.id, snapshotId);
  if (!s || (s.type as string) !== "rds-snapshot") throw new VpcInputError({ resource: "Snapshot not found." });
  const engine = engineInfo(String(s.data.engine))!;
  return createInstance(account, s.region, {
    ...input,
    engine: engine.id,
    engineVersion: String(s.data.engineVersion),
    masterUsername: String(s.data.masterUsername),
    dbName: String(s.data.dbName ?? ""),
    storageGb: Math.max(Number(s.data.storageGb ?? 20), Number(input.storageGb ?? 20)),
    restoreFrom: s.id,
  });
}

// ---------------- Helpers for pages ----------------

export function endpointOf(r: VpcResource, publicHost: string) {
  const d = r.data;
  if (d.public && d.hostPort) return { host: publicHost, port: Number(d.hostPort), where: "From anywhere that can reach the Rivan server" };
  if (d.public && (RDS_SIMULATED || d.simulated)) return { host: `${r.name}.${r.id.slice(3, 15)}.${r.region}.rds.rivan.internal`, port: Number(d.port), where: "Simulated" };
  return { host: `rivandb-${r.id}`, port: Number(d.port), where: "From RivanShell (private network)" };
}

export function recommendationsFor(accountUuid: string, region: string) {
  const out: { instance: string; id: string; severity: "High" | "Medium" | "Low"; title: string; detail: string }[] = [];
  for (const r of list(accountUuid, region, "rds-instance")) {
    const d = r.data;
    if (!d.backupRetention) out.push({ instance: r.name, id: r.id, severity: "High", title: "Turn on automated backups", detail: "Automated backups are off, so you can't recover from mistakes or failures." });
    if (d.public) out.push({ instance: r.name, id: r.id, severity: "Medium", title: "Turn off public access", detail: "The database accepts connections from outside the VPC. Use RivanShell or a VPN instead." });
    if (!d.deletionProtection) out.push({ instance: r.name, id: r.id, severity: "Low", title: "Turn on deletion protection", detail: "Deletion protection stops the database from being deleted by mistake." });
    if (d.paramStatus === "pending-reboot") out.push({ instance: r.name, id: r.id, severity: "Medium", title: "Reboot to apply parameter changes", detail: "The parameter group changed. Reboot the instance to apply it." });
  }
  return out;
}

/** RDS events in the last 24 hours. */
export function recentEventCount(accountUuid: string, region: string) {
  const since = Date.now() - 24 * 3600_000;
  return list(accountUuid, region, "rds-event").filter((e) => e.createdAt >= since).length;
}

/** Engine label + version, e.g. "MySQL Community 8.4.4". */
export const engineLabel = (r: VpcResource) => `${engineInfo(String(r.data.engine))?.label ?? r.data.engine} ${String(r.data.engineVersion)}`;
export { majorOf };
