import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { db } from "./db";
import { createAccessKey, deleteAccessKey, listAccessKeys, openSecret, sealSecret, setAccessKeyStatus, type AccessKeyStatus } from "./access-keys";
import { AWS_MANAGED_POLICIES, AWS_POLICY_EPOCH, managedPolicyArn } from "./iam-managed-policies";
import { parsePolicyDocument, POLICY_LIMITS, PolicyError, type NamedPolicy } from "./iam-policy";
import { IAM_NAME, pretty, serviceTrustPolicy, statementsOf, trustedEntitiesLabel } from "./iam-policy-doc";
import type {
  GroupView,
  IamAccountSettings,
  IamTag,
  InlinePolicy,
  ManagedPolicyView,
  PolicyDocument,
  PolicyVersionView,
  ProviderView,
  RoleView,
  UserView,
} from "./iam-types";

/**
 * IAM store: users, groups, roles, customer managed policies, instance profiles and identity
 * providers in iam_resources; temporary role sessions in iam_sessions. Rules and limits follow
 * the IAM API (names unique per account, 10 managed policies per identity, 5 policy versions…).
 */

export type IamAccount = { id: string; accountId: string };

export class IamError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code = "ValidationError",
    public fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

type Kind = "user" | "group" | "role" | "policy" | "instance-profile" | "provider";
type Row = { id: string; account_id: string; type: Kind; name: string; path: string; arn: string; data: string; created_at: number };

type UserData = { groups: string[]; policies: string[]; inline: InlinePolicy[]; boundary: string | null; tags: IamTag[]; password: string | null; lastActivity: number | null };
type GroupData = { policies: string[]; inline: InlinePolicy[] };
type RoleData = {
  description: string; trust: string; maxSession: number; policies: string[]; inline: InlinePolicy[]; boundary: string | null;
  tags: IamTag[]; serviceLinked: boolean; lastActivity: { at: number; region: string } | null; revokedBefore: number | null;
};
type PolicyData = { description: string; versions: { id: string; document: string; createdAt: number }[]; defaultVersion: string; tags: IamTag[]; updatedAt: number };
type ProfileData = { roles: string[] };
type ProviderData = { kind: "OpenID Connect" | "SAML"; url?: string; audiences: string[]; thumbprints: string[]; metadata?: string };

const MAX_MANAGED = 10;
const MAX_VERSIONS = 5;
const MAX_TAGS = 50;
const PREFIX: Record<Kind, string> = { user: "AIDA", group: "AGPA", role: "AROA", policy: "ANPA", "instance-profile": "AIPA", provider: "OIDP" };
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const newIamId = (kind: Kind) => PREFIX[kind] + [...randomBytes(17)].map((b) => B32[b & 31]).join("");
const now = () => Date.now();

function tx<T>(fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

// ---------- rows ----------

function rows(accountUuid: string, kind: Kind): Row[] {
  return db.prepare("SELECT * FROM iam_resources WHERE account_id = ? AND type = ? ORDER BY lower(name)").all(accountUuid, kind) as Row[];
}
function rowByName(accountUuid: string, kind: Kind, name: string): Row | null {
  return (db.prepare("SELECT * FROM iam_resources WHERE account_id = ? AND type = ? AND lower(name) = lower(?)").get(accountUuid, kind, name) as Row | undefined) ?? null;
}
function must(accountUuid: string, kind: Kind, name: string): Row {
  const r = rowByName(accountUuid, kind, name);
  if (!r) throw new IamError(`The ${kind === "provider" ? "identity provider" : kind} ${name} cannot be found.`, 404, "NoSuchEntity");
  return r;
}
const data = <T>(r: Row) => JSON.parse(r.data) as T;
function save(r: Row, d: unknown) {
  db.prepare("UPDATE iam_resources SET data = ? WHERE id = ?").run(JSON.stringify(d), r.id);
}
function insert(account: IamAccount, kind: Kind, name: string, path: string, arn: string, d: unknown): Row {
  if (rowByName(account.id, kind, name)) throw new IamError(`A ${kind} with the name ${name} already exists.`, 409, "EntityAlreadyExists", { name: "This name is already in use." });
  const r: Row = { id: newIamId(kind), account_id: account.id, type: kind, name, path, arn, data: JSON.stringify(d), created_at: now() };
  db.prepare("INSERT INTO iam_resources (id, account_id, type, name, path, arn, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(r.id, r.account_id, r.type, r.name, r.path, r.arn, r.data, r.created_at);
  return r;
}

// ---------- validation ----------

function checkName(name: unknown, max: number, field = "name"): string {
  if (typeof name !== "string" || !name.trim()) throw new IamError("Enter a name.", 400, "ValidationError", { [field]: "Enter a name." });
  if (name.length > max) throw new IamError(`Maximum ${max} characters.`, 400, "ValidationError", { [field]: `Maximum ${max} characters.` });
  if (!IAM_NAME.test(name)) throw new IamError("Use alphanumeric and '+=,.@-_' characters.", 400, "ValidationError", { [field]: "Use alphanumeric and '+=,.@-_' characters." });
  return name;
}
function checkPath(path: unknown): string {
  const p = typeof path === "string" && path ? path : "/";
  if (!/^\/([\x21-\x7e]*\/)?$/.test(p) || p.length > 512) throw new IamError("Path must start and end with /.", 400, "ValidationError", { path: "Path must start and end with /." });
  return p;
}
function checkTags(tags: unknown): IamTag[] {
  const list = Array.isArray(tags) ? (tags as IamTag[]) : [];
  if (list.length > MAX_TAGS) throw new IamError(`You can add up to ${MAX_TAGS} tags.`);
  const keys = new Set<string>();
  for (const t of list) {
    if (typeof t?.key !== "string" || !t.key || t.key.length > 128) throw new IamError("Tag keys must be 1-128 characters.", 400, "ValidationError", { tags: "Tag keys must be 1-128 characters." });
    if (typeof t.value !== "string" || t.value.length > 256) throw new IamError("Tag values must be at most 256 characters.");
    if (t.key.toLowerCase().startsWith("aws:")) throw new IamError("Tag keys can't start with aws:.");
    if (keys.has(t.key)) throw new IamError(`Duplicate tag key ${t.key}.`);
    keys.add(t.key);
  }
  return list.map((t) => ({ key: t.key, value: t.value }));
}
function checkDoc(text: unknown, kind: "identity" | "trust", limit: number): string {
  if (typeof text !== "string") throw new IamError("Enter a policy document.", 400, "MalformedPolicyDocument", { document: "Enter a policy document." });
  try {
    parsePolicyDocument(text, kind, limit);
  } catch (e) {
    if (e instanceof PolicyError) throw new IamError(e.errors.join("\n"), 400, "MalformedPolicyDocument", { document: e.errors.join("\n") });
    throw e;
  }
  return text;
}

const arnFor = (account: IamAccount, kind: string, path: string, name: string) => `arn:aws:iam::${account.accountId}:${kind}${path}${name}`;

// ---------- managed policies (AWS + customer) ----------

const AWS_BY_ARN = new Map(AWS_MANAGED_POLICIES.map((p) => [managedPolicyArn(p), p]));

/** Every policy ARN attached anywhere, with how it's used. */
function attachmentIndex(accountUuid: string) {
  const policy = new Map<string, number>();
  const boundary = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string | null) => k && m.set(k, (m.get(k) ?? 0) + 1);
  for (const r of rows(accountUuid, "user")) {
    const d = data<UserData>(r);
    d.policies.forEach((p) => bump(policy, p));
    bump(boundary, d.boundary);
  }
  for (const r of rows(accountUuid, "group")) data<GroupData>(r).policies.forEach((p) => bump(policy, p));
  for (const r of rows(accountUuid, "role")) {
    const d = data<RoleData>(r);
    d.policies.forEach((p) => bump(policy, p));
    bump(boundary, d.boundary);
  }
  return { policy, boundary };
}

function usedAs(arn: string, idx: ReturnType<typeof attachmentIndex>): ManagedPolicyView["usedAs"] {
  const p = idx.policy.has(arn), b = idx.boundary.has(arn);
  return p && b ? "Permissions policy, Permissions boundary" : p ? "Permissions policy" : b ? "Permissions boundary" : "None";
}

export function listPolicies(account: IamAccount): ManagedPolicyView[] {
  const idx = attachmentIndex(account.id);
  const aws = AWS_MANAGED_POLICIES.map((p): ManagedPolicyView => {
    const arn = managedPolicyArn(p);
    return {
      id: `ANPA${createHash("sha1").update(arn).digest("hex").slice(0, 17).toUpperCase()}`,
      name: p.name, arn, path: p.path, type: p.type, description: p.description,
      createdAt: AWS_POLICY_EPOCH, updatedAt: AWS_POLICY_EPOCH,
      attachmentCount: (idx.policy.get(arn) ?? 0) + (idx.boundary.get(arn) ?? 0), usedAs: usedAs(arn, idx),
      defaultVersionId: "v1", document: pretty({ Version: "2012-10-17", Statement: p.statements }), tags: [],
    };
  });
  const mine = rows(account.id, "policy").map((r) => policyView(r, idx));
  return [...aws, ...mine].sort((a, b) => a.name.localeCompare(b.name));
}

function policyView(r: Row, idx = attachmentIndex(r.account_id)): ManagedPolicyView {
  const d = data<PolicyData>(r);
  return {
    id: r.id, name: r.name, arn: r.arn, path: r.path, type: "Customer managed", description: d.description,
    createdAt: r.created_at, updatedAt: d.updatedAt, attachmentCount: (idx.policy.get(r.arn) ?? 0) + (idx.boundary.get(r.arn) ?? 0),
    usedAs: usedAs(r.arn, idx), defaultVersionId: d.defaultVersion,
    document: d.versions.find((v) => v.id === d.defaultVersion)?.document ?? "", tags: d.tags,
  };
}

export function getPolicy(account: IamAccount, arn: string): ManagedPolicyView | null {
  return listPolicies(account).find((p) => p.arn === arn || p.name === arn) ?? null;
}

/** Default-version document of any policy ARN (AWS or this account's). */
function policyDocument(accountUuid: string, arn: string): PolicyDocument | null {
  const aws = AWS_BY_ARN.get(arn);
  if (aws) return { Version: "2012-10-17", Statement: aws.statements };
  const r = db.prepare("SELECT * FROM iam_resources WHERE account_id = ? AND type = 'policy' AND arn = ?").get(accountUuid, arn) as Row | undefined;
  if (!r) return null;
  const d = data<PolicyData>(r);
  return JSON.parse(d.versions.find((v) => v.id === d.defaultVersion)!.document);
}

function requirePolicyArn(accountUuid: string, arn: unknown): string {
  if (typeof arn !== "string" || !policyDocument(accountUuid, arn)) throw new IamError(`Policy ${String(arn)} does not exist or is not attachable.`, 404, "NoSuchEntity");
  return arn;
}

export function createPolicy(account: IamAccount, input: { name: unknown; description?: unknown; document: unknown; path?: unknown; tags?: unknown }) {
  const name = checkName(input.name, 128);
  const description = typeof input.description === "string" ? input.description : "";
  if (description.length > 1000) throw new IamError("Maximum 1,000 characters.", 400, "ValidationError", { description: "Maximum 1,000 characters." });
  const document = checkDoc(input.document, "identity", POLICY_LIMITS.managed);
  const path = checkPath(input.path);
  const tags = checkTags(input.tags);
  return tx(() => {
    const t = now();
    const r = insert(account, "policy", name, path, `arn:aws:iam::${account.accountId}:policy${path}${name}`, {
      description, versions: [{ id: "v1", document, createdAt: t }], defaultVersion: "v1", tags, updatedAt: t,
    } satisfies PolicyData);
    return policyView(r);
  });
}

function customerPolicy(account: IamAccount, arn: string): Row {
  const r = db.prepare("SELECT * FROM iam_resources WHERE account_id = ? AND type = 'policy' AND arn = ?").get(account.id, arn) as Row | undefined;
  if (!r) throw new IamError(AWS_BY_ARN.has(arn) ? "AWS managed policies can't be changed." : `Policy ${arn} was not found.`, AWS_BY_ARN.has(arn) ? 400 : 404, AWS_BY_ARN.has(arn) ? "InvalidInput" : "NoSuchEntity");
  return r;
}

export function listPolicyVersions(account: IamAccount, arn: string): PolicyVersionView[] {
  const aws = AWS_BY_ARN.get(arn);
  if (aws) return [{ versionId: "v1", isDefault: true, createdAt: AWS_POLICY_EPOCH, document: pretty({ Version: "2012-10-17", Statement: aws.statements }) }];
  const d = data<PolicyData>(customerPolicy(account, arn));
  return d.versions.map((v) => ({ versionId: v.id, isDefault: v.id === d.defaultVersion, createdAt: v.createdAt, document: v.document })).reverse();
}

/** Saving edits creates a new default version, like the console; the oldest non-default is pruned at 5. */
export function createPolicyVersion(account: IamAccount, arn: string, document: unknown, setDefault = true) {
  const doc = checkDoc(document, "identity", POLICY_LIMITS.managed);
  return tx(() => {
    const r = customerPolicy(account, arn);
    const d = data<PolicyData>(r);
    if (d.versions.length >= MAX_VERSIONS) {
      const oldest = d.versions.find((v) => v.id !== d.defaultVersion);
      d.versions = d.versions.filter((v) => v !== oldest);
    }
    const next = `v${Math.max(...d.versions.map((v) => Number(v.id.slice(1))), 0) + 1}`;
    d.versions.push({ id: next, document: doc, createdAt: now() });
    if (setDefault) d.defaultVersion = next;
    d.updatedAt = now();
    save(r, d);
    return policyView(r);
  });
}

export function setDefaultPolicyVersion(account: IamAccount, arn: string, versionId: string) {
  const r = customerPolicy(account, arn);
  const d = data<PolicyData>(r);
  if (!d.versions.some((v) => v.id === versionId)) throw new IamError(`Version ${versionId} was not found.`, 404, "NoSuchEntity");
  d.defaultVersion = versionId;
  d.updatedAt = now();
  save(r, d);
}

export function deletePolicyVersion(account: IamAccount, arn: string, versionId: string) {
  const r = customerPolicy(account, arn);
  const d = data<PolicyData>(r);
  if (d.defaultVersion === versionId) throw new IamError("You can't delete the default version. Set another version as default first.", 409, "DeleteConflict");
  d.versions = d.versions.filter((v) => v.id !== versionId);
  save(r, d);
}

export function updatePolicyMeta(account: IamAccount, arn: string, input: { description?: unknown; tags?: unknown }) {
  const r = customerPolicy(account, arn);
  const d = data<PolicyData>(r);
  if (input.description !== undefined) d.description = String(input.description).slice(0, 1000);
  if (input.tags !== undefined) d.tags = checkTags(input.tags);
  save(r, d);
}

/** The console detaches the policy from every entity first, as the IAM console's Delete does. */
export function deletePolicy(account: IamAccount, arn: string) {
  tx(() => {
    const r = customerPolicy(account, arn);
    for (const kind of ["user", "group", "role"] as const)
      for (const e of rows(account.id, kind)) {
        const d = data<{ policies: string[]; boundary?: string | null }>(e);
        if (d.policies.includes(arn) || d.boundary === arn) {
          d.policies = d.policies.filter((p) => p !== arn);
          if (d.boundary === arn) d.boundary = null;
          save(e, d);
        }
      }
    db.prepare("DELETE FROM iam_resources WHERE id = ?").run(r.id);
  });
}

export function entitiesForPolicy(account: IamAccount, arn: string) {
  const out: { type: "User" | "Group" | "Role"; name: string; attachedAs: "Permissions policy" | "Permissions boundary" }[] = [];
  for (const [kind, label] of [["user", "User"], ["group", "Group"], ["role", "Role"]] as const)
    for (const e of rows(account.id, kind)) {
      const d = data<{ policies: string[]; boundary?: string | null }>(e);
      if (d.policies.includes(arn)) out.push({ type: label, name: e.name, attachedAs: "Permissions policy" });
      if (d.boundary === arn) out.push({ type: label, name: e.name, attachedAs: "Permissions boundary" });
    }
  return out;
}

// ---------- attachments (shared by users, groups, roles) ----------

type Attachable = "user" | "group" | "role";

export function attachPolicy(account: IamAccount, kind: Attachable, name: string, arn: string) {
  tx(() => {
    const r = must(account.id, kind, name);
    const d = data<{ policies: string[] }>(r);
    requirePolicyArn(account.id, arn);
    if (d.policies.includes(arn)) return;
    if (d.policies.length >= MAX_MANAGED) throw new IamError(`Cannot exceed quota for PoliciesPer${kind[0].toUpperCase()}${kind.slice(1)}: ${MAX_MANAGED}.`, 409, "LimitExceeded");
    d.policies.push(arn);
    save(r, d);
  });
}

export function detachPolicy(account: IamAccount, kind: Attachable, name: string, arn: string) {
  const r = must(account.id, kind, name);
  const d = data<{ policies: string[] }>(r);
  if (!d.policies.includes(arn)) throw new IamError(`Policy ${arn} is not attached to ${name}.`, 404, "NoSuchEntity");
  d.policies = d.policies.filter((p) => p !== arn);
  save(r, d);
}

const INLINE_LIMIT: Record<Attachable, number> = { user: POLICY_LIMITS.userInline, group: POLICY_LIMITS.groupInline, role: POLICY_LIMITS.roleInline };

export function putInlinePolicy(account: IamAccount, kind: Attachable, name: string, policyName: unknown, document: unknown) {
  const pn = checkName(policyName, 128, "policyName");
  const doc = checkDoc(document, "identity", INLINE_LIMIT[kind]);
  tx(() => {
    const r = must(account.id, kind, name);
    const d = data<{ inline: InlinePolicy[] }>(r);
    d.inline = [...d.inline.filter((p) => p.name !== pn), { name: pn, document: doc }];
    save(r, d);
  });
}

export function deleteInlinePolicy(account: IamAccount, kind: Attachable, name: string, policyName: string) {
  const r = must(account.id, kind, name);
  const d = data<{ inline: InlinePolicy[] }>(r);
  if (!d.inline.some((p) => p.name === policyName)) throw new IamError(`Inline policy ${policyName} was not found.`, 404, "NoSuchEntity");
  d.inline = d.inline.filter((p) => p.name !== policyName);
  save(r, d);
}

export function setBoundary(account: IamAccount, kind: "user" | "role", name: string, arn: string | null) {
  const r = must(account.id, kind, name);
  const d = data<{ boundary: string | null }>(r);
  d.boundary = arn === null ? null : requirePolicyArn(account.id, arn);
  save(r, d);
}

export function setTags(account: IamAccount, kind: "user" | "role", name: string, tags: unknown) {
  const r = must(account.id, kind, name);
  const d = data<{ tags: IamTag[] }>(r);
  d.tags = checkTags(tags);
  save(r, d);
}

// ---------- users ----------

function userView(r: Row): UserView {
  const d = data<UserData>(r);
  return {
    id: r.id, name: r.name, arn: r.arn, path: r.path, createdAt: r.created_at, groups: d.groups,
    attachedPolicies: d.policies, inlinePolicies: d.inline, boundary: d.boundary, tags: d.tags,
    consolePassword: !!d.password, lastActivity: d.lastActivity, accessKeyCount: listAccessKeys(r.account_id, { type: "user", userName: r.name }).length,
  };
}

export const listUsers = (account: IamAccount) => rows(account.id, "user").map(userView);
export const getUser = (account: IamAccount, name: string) => userView(must(account.id, "user", name));

export function createUser(account: IamAccount, input: { name: unknown; path?: unknown; groups?: unknown; policies?: unknown; boundary?: unknown; tags?: unknown; consolePassword?: unknown }) {
  const name = checkName(input.name, 64);
  const path = checkPath(input.path);
  const tags = checkTags(input.tags);
  const groups = Array.isArray(input.groups) ? input.groups.map(String) : [];
  const policies = Array.isArray(input.policies) ? input.policies.map(String) : [];
  if (policies.length > MAX_MANAGED) throw new IamError(`A user can have at most ${MAX_MANAGED} managed policies.`, 409, "LimitExceeded");
  let password: string | null = null;
  if (typeof input.consolePassword === "string" && input.consolePassword) {
    if (input.consolePassword.length < 8) throw new IamError("Passwords must be at least 8 characters.", 400, "ValidationError", { consolePassword: "Use at least 8 characters." });
    password = createHash("sha256").update(`rivan-iam:${input.consolePassword}`).digest("hex");
  }
  return tx(() => {
    for (const g of groups) must(account.id, "group", g);
    policies.forEach((p) => requirePolicyArn(account.id, p));
    const boundary = typeof input.boundary === "string" && input.boundary ? requirePolicyArn(account.id, input.boundary) : null;
    const r = insert(account, "user", name, path, arnFor(account, "user", path, name), { groups, policies, inline: [], boundary, tags, password, lastActivity: null } satisfies UserData);
    return userView(r);
  });
}

export function deleteUser(account: IamAccount, name: string) {
  tx(() => {
    const r = must(account.id, "user", name);
    db.prepare("DELETE FROM access_keys WHERE account_id = ? AND owner_type = 'user' AND owner_name = ?").run(account.id, r.name);
    db.prepare("DELETE FROM iam_resources WHERE id = ?").run(r.id);
  });
}

export function setUserGroups(account: IamAccount, name: string, groups: string[]) {
  tx(() => {
    const r = must(account.id, "user", name);
    for (const g of groups) must(account.id, "group", g);
    const d = data<UserData>(r);
    d.groups = [...new Set(groups.map((g) => must(account.id, "group", g).name))];
    save(r, d);
  });
}

export function setConsolePassword(account: IamAccount, name: string, password: string | null) {
  const r = must(account.id, "user", name);
  const d = data<UserData>(r);
  if (password !== null && password.length < 8) throw new IamError("Passwords must be at least 8 characters.");
  d.password = password === null ? null : createHash("sha256").update(`rivan-iam:${password}`).digest("hex");
  save(r, d);
}

export const userAccessKeys = (account: IamAccount, name: string) => (must(account.id, "user", name), listAccessKeys(account.id, { type: "user", userName: must(account.id, "user", name).name }));
export const createUserAccessKey = (account: IamAccount, name: string) => createAccessKey(account.id, { type: "user", userName: must(account.id, "user", name).name });
export const setUserAccessKeyStatus = (account: IamAccount, name: string, keyId: string, status: AccessKeyStatus) =>
  setAccessKeyStatus(account.id, keyId, status, { type: "user", userName: must(account.id, "user", name).name });
export const deleteUserAccessKey = (account: IamAccount, name: string, keyId: string) =>
  deleteAccessKey(account.id, keyId, { type: "user", userName: must(account.id, "user", name).name });

export function touchUser(accountUuid: string, name: string) {
  const r = rowByName(accountUuid, "user", name);
  if (!r) return;
  const d = data<UserData>(r);
  d.lastActivity = now();
  save(r, d);
}

// ---------- groups ----------

function groupView(r: Row): GroupView {
  const d = data<GroupData>(r);
  const members = rows(r.account_id, "user").filter((u) => data<UserData>(u).groups.some((g) => g.toLowerCase() === r.name.toLowerCase())).map((u) => u.name);
  return { id: r.id, name: r.name, arn: r.arn, path: r.path, createdAt: r.created_at, members, attachedPolicies: d.policies, inlinePolicies: d.inline };
}

export const listGroups = (account: IamAccount) => rows(account.id, "group").map(groupView);
export const getGroup = (account: IamAccount, name: string) => groupView(must(account.id, "group", name));

export function createGroup(account: IamAccount, input: { name: unknown; path?: unknown; users?: unknown; policies?: unknown }) {
  const name = checkName(input.name, 128);
  const path = checkPath(input.path);
  const users = Array.isArray(input.users) ? input.users.map(String) : [];
  const policies = Array.isArray(input.policies) ? input.policies.map(String) : [];
  if (policies.length > MAX_MANAGED) throw new IamError(`A group can have at most ${MAX_MANAGED} managed policies.`, 409, "LimitExceeded");
  return tx(() => {
    policies.forEach((p) => requirePolicyArn(account.id, p));
    const r = insert(account, "group", name, path, arnFor(account, "group", path, name), { policies, inline: [] } satisfies GroupData);
    for (const u of users) {
      const ur = must(account.id, "user", u);
      const d = data<UserData>(ur);
      if (!d.groups.includes(name)) d.groups.push(name);
      save(ur, d);
    }
    return groupView(r);
  });
}

export function setGroupMembers(account: IamAccount, name: string, users: string[]) {
  tx(() => {
    const g = must(account.id, "group", name);
    const wanted = new Set(users.map((u) => must(account.id, "user", u).name.toLowerCase()));
    for (const ur of rows(account.id, "user")) {
      const d = data<UserData>(ur);
      const has = d.groups.some((x) => x.toLowerCase() === g.name.toLowerCase());
      if (wanted.has(ur.name.toLowerCase()) && !has) d.groups.push(g.name);
      else if (!wanted.has(ur.name.toLowerCase()) && has) d.groups = d.groups.filter((x) => x.toLowerCase() !== g.name.toLowerCase());
      else continue;
      save(ur, d);
    }
  });
}

export function deleteGroup(account: IamAccount, name: string) {
  tx(() => {
    const g = must(account.id, "group", name);
    for (const ur of rows(account.id, "user")) {
      const d = data<UserData>(ur);
      if (d.groups.some((x) => x.toLowerCase() === g.name.toLowerCase())) {
        d.groups = d.groups.filter((x) => x.toLowerCase() !== g.name.toLowerCase());
        save(ur, d);
      }
    }
    db.prepare("DELETE FROM iam_resources WHERE id = ?").run(g.id);
  });
}

// ---------- roles and instance profiles ----------

/** Stored documents keep the author's text; views show them indented like the console. */
const tidy = (text: string) => {
  try {
    return pretty(JSON.parse(text));
  } catch {
    return text;
  }
};

function roleView(r: Row): RoleView {
  const d = data<RoleData>(r);
  const profile = rows(r.account_id, "instance-profile").find((p) => data<ProfileData>(p).roles.includes(r.name));
  return {
    id: r.id, name: r.name, arn: r.arn, path: r.path, description: d.description, createdAt: r.created_at, trustPolicy: tidy(d.trust),
    trustedEntities: trustedEntitiesLabel(d.trust, d.serviceLinked), serviceLinked: d.serviceLinked, maxSessionDuration: d.maxSession,
    attachedPolicies: d.policies, inlinePolicies: d.inline, boundary: d.boundary, tags: d.tags, lastActivity: d.lastActivity,
    instanceProfileArn: profile?.arn ?? null,
  };
}

export const listRoles = (account: IamAccount) => rows(account.id, "role").map(roleView);
export const getRole = (account: IamAccount, name: string) => roleView(must(account.id, "role", name));
export const getRoleById = (accountUuid: string, id: string) => {
  const r = db.prepare("SELECT * FROM iam_resources WHERE id = ? AND account_id = ? AND type = 'role'").get(id, accountUuid) as Row | undefined;
  return r ? roleView(r) : null;
};

const trustsEc2 = (trust: string) =>
  statementsOf(JSON.parse(trust) as PolicyDocument).some((s) => s.Principal && s.Principal !== "*" && [s.Principal.Service].flat().includes("ec2.amazonaws.com"));

export function createRole(account: IamAccount, input: { name: unknown; path?: unknown; description?: unknown; trustPolicy: unknown; policies?: unknown; boundary?: unknown; tags?: unknown; maxSessionDuration?: unknown; autoProfile?: boolean }) {
  const name = checkName(input.name, 64);
  const path = checkPath(input.path);
  const description = typeof input.description === "string" ? input.description : "";
  if (description.length > 1000) throw new IamError("Maximum 1000 characters.", 400, "ValidationError", { description: "Maximum 1000 characters." });
  const trust = checkDoc(input.trustPolicy, "trust", POLICY_LIMITS.trust);
  const tags = checkTags(input.tags);
  const policies = Array.isArray(input.policies) ? input.policies.map(String) : [];
  if (policies.length > MAX_MANAGED) throw new IamError(`A role can have at most ${MAX_MANAGED} managed policies.`, 409, "LimitExceeded");
  const maxSession = Number(input.maxSessionDuration ?? 3600);
  if (!Number.isInteger(maxSession) || maxSession < 3600 || maxSession > 43200) throw new IamError("Maximum session duration must be 1 to 12 hours.", 400, "ValidationError", { maxSessionDuration: "Use 1 to 12 hours." });
  return tx(() => {
    policies.forEach((p) => requirePolicyArn(account.id, p));
    const boundary = typeof input.boundary === "string" && input.boundary ? requirePolicyArn(account.id, input.boundary) : null;
    const r = insert(account, "role", name, path, arnFor(account, "role", path, name), {
      description, trust, maxSession, policies, inline: [], boundary, tags, serviceLinked: false, lastActivity: null, revokedBefore: null,
    } satisfies RoleData);
    // The IAM console creates an instance profile of the same name for EC2 roles.
    if (input.autoProfile !== false && trustsEc2(trust) && !rowByName(account.id, "instance-profile", name))
      insert(account, "instance-profile", name, path, arnFor(account, "instance-profile", path, name), { roles: [name] } satisfies ProfileData);
    return roleView(r);
  });
}

export function updateRole(account: IamAccount, name: string, input: { description?: unknown; maxSessionDuration?: unknown; trustPolicy?: unknown }) {
  const r = must(account.id, "role", name);
  const d = data<RoleData>(r);
  if (d.serviceLinked && input.trustPolicy !== undefined) throw new IamError("You can't edit the trust policy of a service-linked role.", 400, "UnmodifiableEntity");
  if (input.description !== undefined) d.description = String(input.description).slice(0, 1000);
  if (input.maxSessionDuration !== undefined) {
    const n = Number(input.maxSessionDuration);
    if (!Number.isInteger(n) || n < 3600 || n > 43200) throw new IamError("Maximum session duration must be 1 to 12 hours.");
    d.maxSession = n;
  }
  if (input.trustPolicy !== undefined) d.trust = checkDoc(input.trustPolicy, "trust", POLICY_LIMITS.trust);
  save(r, d);
  return roleView(r);
}

export function deleteRole(account: IamAccount, name: string) {
  tx(() => {
    const r = must(account.id, "role", name);
    const inUse = db.prepare("SELECT id FROM ec2_resources WHERE account_id = ? AND type = 'instance' AND state NOT IN ('terminated') AND json_extract(data, '$.iamRole') = ?").get(account.id, r.name);
    if (inUse) throw new IamError(`Role ${r.name} is attached to instance ${(inUse as { id: string }).id}. Remove it from the instance first.`, 409, "DeleteConflict");
    for (const p of rows(account.id, "instance-profile")) {
      const pd = data<ProfileData>(p);
      if (pd.roles.includes(r.name)) db.prepare("DELETE FROM iam_resources WHERE id = ?").run(p.id);
    }
    db.prepare("DELETE FROM iam_sessions WHERE account_id = ? AND role_id = ?").run(account.id, r.id);
    db.prepare("DELETE FROM iam_resources WHERE id = ?").run(r.id);
  });
}

/** "Revoke active sessions": credentials issued before now stop working. */
export function revokeRoleSessions(account: IamAccount, name: string) {
  const r = must(account.id, "role", name);
  const d = data<RoleData>(r);
  d.revokedBefore = now();
  save(r, d);
  db.prepare("DELETE FROM iam_sessions WHERE account_id = ? AND role_id = ?").run(account.id, r.id);
}

export type InstanceProfileView = { id: string; name: string; arn: string; path: string; createdAt: number; roles: string[] };
const profileView = (p: Row): InstanceProfileView => ({ id: p.id, name: p.name, arn: p.arn, path: p.path, createdAt: p.created_at, roles: data<ProfileData>(p).roles });

export function listInstanceProfiles(account: IamAccount) {
  return rows(account.id, "instance-profile").map(profileView);
}

export const getInstanceProfile = (account: IamAccount, name: string) => profileView(must(account.id, "instance-profile", name));

export function createInstanceProfile(account: IamAccount, input: { name: unknown; path?: unknown }) {
  const name = checkName(input.name, 128);
  const path = checkPath(input.path);
  return tx(() => profileView(insert(account, "instance-profile", name, path, arnFor(account, "instance-profile", path, name), { roles: [] } satisfies ProfileData)));
}

/** An instance profile holds at most one role, as in AWS. */
export function addRoleToInstanceProfile(account: IamAccount, profileName: string, roleName: string) {
  tx(() => {
    const p = must(account.id, "instance-profile", profileName);
    const role = must(account.id, "role", roleName);
    const d = data<ProfileData>(p);
    if (d.roles.length) throw new IamError("Cannot exceed quota for InstanceSessionsPerInstanceProfile: 1", 409, "LimitExceeded");
    d.roles = [role.name];
    save(p, d);
  });
}

export function removeRoleFromInstanceProfile(account: IamAccount, profileName: string, roleName: string) {
  const p = must(account.id, "instance-profile", profileName);
  const d = data<ProfileData>(p);
  if (!d.roles.some((r) => r.toLowerCase() === roleName.toLowerCase()))
    throw new IamError(`Role ${roleName} is not in instance profile ${p.name}.`, 404, "NoSuchEntity");
  d.roles = [];
  save(p, d);
}

export function deleteInstanceProfile(account: IamAccount, name: string) {
  const p = must(account.id, "instance-profile", name);
  if (data<ProfileData>(p).roles.length) throw new IamError("Cannot delete entity, must remove roles from instance profile first.", 409, "DeleteConflict");
  db.prepare("DELETE FROM iam_resources WHERE id = ?").run(p.id);
}

/** Instance profile name → its role (for EC2). */
export function roleForInstanceProfile(accountUuid: string, profileName: string) {
  const p = rowByName(accountUuid, "instance-profile", profileName);
  const roleName = p ? data<ProfileData>(p).roles[0] : null;
  const r = roleName ? rowByName(accountUuid, "role", roleName) : null;
  return r ? roleView(r) : null;
}

const SERVICE_LINKED: Record<string, { name: string; service: string; policy: string; description: string }> = {
  rds: { name: "AWSServiceRoleForRDS", service: "rds.amazonaws.com", policy: "arn:aws:iam::aws:policy/aws-service-role/AmazonRDSServiceRolePolicy", description: "Allows Amazon RDS to manage AWS resources on your behalf" },
  eks: { name: "AWSServiceRoleForAmazonEKS", service: "eks.amazonaws.com", policy: "arn:aws:iam::aws:policy/AmazonEKSServiceRolePolicy", description: "Allows Amazon EKS to call AWS services on your behalf." },
};

/** Created the first time an account uses the service, as AWS does. Never throws. */
export function ensureServiceLinkedRole(account: IamAccount, service: keyof typeof SERVICE_LINKED) {
  const spec = SERVICE_LINKED[service];
  try {
    if (rowByName(account.id, "role", spec.name)) return;
    const path = `/aws-service-role/${spec.service}/`;
    insert(account, "role", spec.name, path, arnFor(account, "role", path, spec.name), {
      description: spec.description, trust: serviceTrustPolicy(spec.service), maxSession: 3600, policies: [spec.policy], inline: [],
      boundary: null, tags: [], serviceLinked: true, lastActivity: null, revokedBefore: null,
    } satisfies RoleData);
  } catch (e) {
    console.error("Could not create service-linked role", e instanceof Error ? e.message : e);
  }
}

export function markRoleUsed(accountUuid: string, roleId: string, region: string) {
  const r = db.prepare("SELECT * FROM iam_resources WHERE id = ? AND account_id = ?").get(roleId, accountUuid) as Row | undefined;
  if (!r) return;
  const d = data<RoleData>(r);
  d.lastActivity = { at: now(), region };
  save(r, d);
}

// ---------- identity providers ----------

function providerView(r: Row): ProviderView {
  const d = data<ProviderData>(r);
  return { id: r.id, name: r.name, arn: r.arn, type: d.kind, createdAt: r.created_at, audiences: d.audiences, thumbprints: d.thumbprints };
}
export const listProviders = (account: IamAccount) => rows(account.id, "provider").map(providerView);

export function createProvider(account: IamAccount, input: { kind: unknown; url?: unknown; name?: unknown; audiences?: unknown; metadata?: unknown }) {
  if (input.kind === "OpenID Connect") {
    let url: URL;
    try {
      url = new URL(String(input.url));
      if (url.protocol !== "https:") throw new Error();
    } catch {
      throw new IamError("Enter an https:// provider URL.", 400, "ValidationError", { url: "Enter an https:// provider URL." });
    }
    const name = (url.host + url.pathname).replace(/\/$/, "");
    const audiences = (Array.isArray(input.audiences) ? input.audiences : [input.audiences]).map((a) => String(a ?? "").trim()).filter(Boolean);
    if (!audiences.length) throw new IamError("Add at least one audience.", 400, "ValidationError", { audiences: "Add at least one audience." });
    return providerView(insert(account, "provider", name, "/", `arn:aws:iam::${account.accountId}:oidc-provider/${name}`, {
      kind: "OpenID Connect", url: url.href, audiences, thumbprints: [createHash("sha1").update(url.host).digest("hex")],
    } satisfies ProviderData));
  }
  if (input.kind === "SAML") {
    const name = checkName(input.name, 128);
    const metadata = String(input.metadata ?? "");
    if (!/<(\w+:)?EntityDescriptor[\s>]/.test(metadata)) throw new IamError("Upload a SAML metadata document (EntityDescriptor XML).", 400, "ValidationError", { metadata: "Upload a SAML metadata document." });
    return providerView(insert(account, "provider", name, "/", `arn:aws:iam::${account.accountId}:saml-provider/${name}`, { kind: "SAML", audiences: [], thumbprints: [], metadata } satisfies ProviderData));
  }
  throw new IamError("Choose OpenID Connect or SAML.");
}

export function deleteProvider(account: IamAccount, name: string) {
  db.prepare("DELETE FROM iam_resources WHERE id = ?").run(must(account.id, "provider", name).id);
}

// ---------- account settings ----------

const DEFAULT_SETTINGS: IamAccountSettings = { alias: null, passwordPolicy: null, stsRegions: {}, rootCredentialsManagement: false, analyzer: null };

export function getSettings(account: IamAccount): IamAccountSettings {
  const r = db.prepare("SELECT data FROM iam_account_settings WHERE account_id = ?").get(account.id) as { data: string } | undefined;
  return { ...DEFAULT_SETTINGS, ...(r ? JSON.parse(r.data) : {}) };
}

export function updateSettings(account: IamAccount, patch: Partial<IamAccountSettings>) {
  const next = { ...getSettings(account), ...patch };
  if (patch.alias !== undefined && patch.alias !== null) {
    if (!/^[a-z0-9](([a-z0-9]|-(?!-))*[a-z0-9])?$/.test(patch.alias) || patch.alias.length < 3 || patch.alias.length > 63)
      throw new IamError("Use 3-63 lowercase letters, numbers and hyphens.", 400, "ValidationError", { alias: "Use 3-63 lowercase letters, numbers and hyphens." });
    if (/^\d{12}$/.test(patch.alias)) throw new IamError("An alias can't be a 12-digit number.", 400, "ValidationError", { alias: "An alias can't be a 12-digit number." });
    const taken = (db.prepare("SELECT account_id, data FROM iam_account_settings WHERE account_id != ?").all(account.id) as { data: string }[]).some((x) => JSON.parse(x.data).alias === patch.alias);
    if (taken) throw new IamError("That alias already exists. Pick another.", 409, "EntityAlreadyExists", { alias: "That alias already exists." });
  }
  const pp = next.passwordPolicy;
  if (pp && (pp.minimumLength < 6 || pp.minimumLength > 128)) throw new IamError("Minimum length must be 6-128.", 400, "ValidationError", { minimumLength: "Use 6-128." });
  db.prepare("INSERT INTO iam_account_settings (account_id, data) VALUES (?, ?) ON CONFLICT(account_id) DO UPDATE SET data = excluded.data").run(account.id, JSON.stringify(next));
  return next;
}

export function iamCounts(account: IamAccount) {
  const n = (kind: Kind) => (db.prepare("SELECT COUNT(*) AS n FROM iam_resources WHERE account_id = ? AND type = ?").get(account.id, kind) as { n: number }).n;
  return { users: n("user"), groups: n("group"), roles: n("role"), policies: n("policy"), providers: n("provider") };
}

// ---------- principals and evaluation inputs ----------

export type Principal =
  | { type: "root"; accountUuid: string; accountId: string; arn: string }
  | { type: "user"; accountUuid: string; accountId: string; arn: string; name: string }
  | { type: "role"; accountUuid: string; accountId: string; arn: string; roleId: string; roleName: string; sessionName: string; issuedAt: number; sessionPolicy: string | null };

/** Identity policies and boundary for a principal, or null for root (full access). */
export function principalPolicies(p: Principal): { identity: NamedPolicy[]; boundary: NamedPolicy | null; session: NamedPolicy | null } | null {
  if (p.type === "root") return null;
  const docs: NamedPolicy[] = [];
  const managed = (arn: string, via: string) => {
    const doc = policyDocument(p.accountUuid, arn);
    if (doc) docs.push({ source: `${arn.split("/").pop()}${via}`, doc });
  };
  const inline = (list: InlinePolicy[], via: string) => list.forEach((i) => docs.push({ source: `${i.name} (inline${via})`, doc: JSON.parse(i.document) }));
  let boundaryArn: string | null = null;
  if (p.type === "user") {
    const r = rowByName(p.accountUuid, "user", p.name);
    if (!r) return { identity: [], boundary: null, session: null };
    const d = data<UserData>(r);
    d.policies.forEach((a) => managed(a, ""));
    inline(d.inline, "");
    for (const g of d.groups) {
      const gr = rowByName(p.accountUuid, "group", g);
      if (!gr) continue;
      const gd = data<GroupData>(gr);
      gd.policies.forEach((a) => managed(a, ` via group ${gr.name}`));
      inline(gd.inline, `, group ${gr.name}`);
    }
    boundaryArn = d.boundary;
  } else {
    const r = db.prepare("SELECT * FROM iam_resources WHERE id = ? AND account_id = ?").get(p.roleId, p.accountUuid) as Row | undefined;
    if (!r) return { identity: [], boundary: null, session: null };
    const d = data<RoleData>(r);
    d.policies.forEach((a) => managed(a, ""));
    inline(d.inline, "");
    boundaryArn = d.boundary;
    if (d.revokedBefore && p.issuedAt < d.revokedBefore)
      docs.push({ source: "AWSRevokeOlderSessions", doc: { Version: "2012-10-17", Statement: [{ Effect: "Deny", Action: "*", Resource: "*" }] } });
  }
  const bdoc = boundaryArn ? policyDocument(p.accountUuid, boundaryArn) : null;
  return {
    identity: docs,
    boundary: bdoc ? { source: `${boundaryArn!.split("/").pop()} (permissions boundary)`, doc: bdoc } : null,
    session: p.type === "role" && p.sessionPolicy ? { source: "session policy", doc: JSON.parse(p.sessionPolicy) } : null,
  };
}

// ---------- STS sessions ----------

export type SessionCredentials = { accessKeyId: string; secretAccessKey: string; sessionToken: string; expiration: number };
type SessionRow = { access_key_id: string; account_id: string; role_id: string; session_name: string; secret_ciphertext: string; token_hash: string; source: string; created_at: number; expires_at: number };

const SESSION_KEY = /^ASIA[A-Z2-7]{16}$/;
const tokenHash = (t: string) => createHash("sha256").update(t).digest("hex");

export function createRoleSession(account: IamAccount, roleId: string, sessionName: string, durationSeconds: number, source: string, sessionPolicy: string | null = null): SessionCredentials {
  const role = getRoleById(account.id, roleId);
  if (!role) throw new IamError("The role was not found.", 404, "NoSuchEntity");
  if (!/^[\w+=,.@-]{2,64}$/.test(sessionName)) throw new IamError("RoleSessionName must be 2-64 characters of [\\w+=,.@-].");
  if (durationSeconds < 900 || durationSeconds > role.maxSessionDuration)
    throw new IamError(`The requested DurationSeconds exceeds the MaxSessionDuration set for this role (900-${role.maxSessionDuration}).`);
  let accessKeyId = "";
  do accessKeyId = "ASIA" + [...randomBytes(16)].map((b) => B32[b & 31]).join("");
  while (db.prepare("SELECT 1 FROM iam_sessions WHERE access_key_id = ?").get(accessKeyId));
  const secretAccessKey = randomBytes(30).toString("base64");
  const payload = { r: role.id, s: sessionName, p: sessionPolicy };
  const sessionToken = `IQoJb3JpZ2luX2Vj${randomBytes(48).toString("base64")}${Buffer.from(JSON.stringify(payload)).toString("base64")}`;
  const created = now();
  const expiration = created + durationSeconds * 1000;
  db.prepare(
    `INSERT INTO iam_sessions (access_key_id, account_id, role_id, session_name, secret_ciphertext, token_hash, source, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(accessKeyId, account.id, role.id, sessionName, sealSecret(accessKeyId, JSON.stringify({ secretAccessKey, sessionPolicy })), tokenHash(sessionToken), source, created, expiration);
  db.prepare("DELETE FROM iam_sessions WHERE expires_at < ?").run(created - 3600_000);
  return { accessKeyId, secretAccessKey, sessionToken, expiration };
}

/** Session key + token → credentials and principal; expired, revoked or wrong token → null. */
export function resolveSession(accessKeyId: string, sessionToken: string | null, at = now()) {
  if (!SESSION_KEY.test(accessKeyId) || !sessionToken) return null;
  const s = db.prepare("SELECT s.*, a.account_id AS public_id FROM iam_sessions s JOIN accounts a ON a.id = s.account_id WHERE access_key_id = ?").get(accessKeyId) as (SessionRow & { public_id: string }) | undefined;
  if (!s || s.expires_at <= at || s.token_hash !== tokenHash(sessionToken)) return null;
  const role = getRoleById(s.account_id, s.role_id);
  if (!role) return null;
  const opened = JSON.parse(openSecret(accessKeyId, s.secret_ciphertext)) as { secretAccessKey: string; sessionPolicy: string | null };
  const principal: Principal = {
    type: "role", accountUuid: s.account_id, accountId: s.public_id, roleId: role.id, roleName: role.name, sessionName: s.session_name,
    arn: `arn:aws:sts::${s.public_id}:assumed-role/${role.name}/${s.session_name}`, issuedAt: s.created_at, sessionPolicy: opened.sessionPolicy,
  };
  return { secretAccessKey: opened.secretAccessKey, principal, expiresAt: s.expires_at };
}

/** Principal behind a long-term access key's owner. */
export function principalForKey(k: { accountUuid: string; accountId: string; principalArn: string }): Principal {
  const m = /:user\/(.+)$/.exec(k.principalArn);
  if (!m) return { type: "root", accountUuid: k.accountUuid, accountId: k.accountId, arn: k.principalArn };
  const name = m[1].split("/").pop()!;
  const r = rowByName(k.accountUuid, "user", name);
  return { type: "user", accountUuid: k.accountUuid, accountId: k.accountId, arn: r?.arn ?? k.principalArn, name };
}

/** Error → JSON response for console routes. */
export function iamErrorResponse(e: unknown) {
  if (e instanceof IamError) return Response.json({ error: e.message, code: e.code, fields: e.fields }, { status: e.status });
  console.error("IAM request failed", e);
  return Response.json({ error: "IAM request failed." }, { status: 500 });
}
