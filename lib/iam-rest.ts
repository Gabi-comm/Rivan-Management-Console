import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { createAccessKey, deleteAccessKey, listAccessKeys, markAccessKeyUsed, setAccessKeyStatus, type AccessKeyStatus, type AccessKeyView } from "./access-keys";
import { db } from "./db";
import { authorizeIam, deniedMessage, globalContext, markPrincipalUsed, principalOf, type AuthzDecision } from "./iam-auth";
import { arr, statementsOf } from "./iam-policy-doc";
import { decide, parsePolicyDocument, POLICY_LIMITS, PolicyError } from "./iam-policy";
import * as iam from "./iam-store";
import type { GroupView, ManagedPolicyView, PolicyDocument, RoleView, UserView } from "./iam-types";
import type { RestRequest } from "./s3-rest";
import type { RestResult } from "./s3-rest-types";
import { readSmallBody, S3RestError, verifySigV4 } from "./s3-sigv4";
import { toXml, type XmlObject, type XmlValue } from "./s3-xml";

/**
 * AWS Query-protocol APIs for IAM and STS (`aws iam …`, `aws sts …`): form-encoded
 * Action= requests signed with SigV4 (service "iam" / "sts"), XML responses.
 * Every call is authorized against the caller's IAM policies, like AWS.
 */

const IAM_NS = "https://iam.amazonaws.com/doc/2010-05-08/";
const STS_NS = "https://sts.amazonaws.com/doc/2011-06-15/";

export const isIamHost = (host: string) => /^(iam\.rivan\.internal|iam\.amazonaws\.com)(:\d+)?$/i.test(host);
export const isStsHost = (host: string) => /^(sts\.rivan\.internal|sts(\.[a-z0-9-]+)?\.amazonaws\.com)(:\d+)?$/i.test(host);

class QueryError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }
}

const isoDate = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const encodeDoc = (text: string) => encodeURIComponent(text);
const policyName = (arn: string) => arn.split("/").pop() ?? arn;
const members = (items: XmlValue[]): XmlObject => ({ member: items });

/** member.N lists: Prefix.member.1, Prefix.member.2 … */
function list(p: URLSearchParams, prefix: string): string[] {
  const out: string[] = [];
  for (let i = 1; p.has(`${prefix}.member.${i}`); i++) out.push(p.get(`${prefix}.member.${i}`)!);
  return out;
}
function tagsParam(p: URLSearchParams) {
  const out: { key: string; value: string }[] = [];
  for (let i = 1; p.has(`Tags.member.${i}.Key`); i++) out.push({ key: p.get(`Tags.member.${i}.Key`)!, value: p.get(`Tags.member.${i}.Value`) ?? "" });
  return out;
}
function required(p: URLSearchParams, name: string): string {
  const v = p.get(name);
  if (!v) throw new QueryError("ValidationError", `1 validation error detected: Value null at '${name.charAt(0).toLowerCase()}${name.slice(1)}' failed to satisfy constraint: Member must not be null`);
  return v;
}
const xmlTags = (tags: { key: string; value: string }[]) => (tags.length ? members(tags.map((t) => ({ Key: t.key, Value: t.value }))) : undefined);

// ---------- serializers (field names match the AWS API) ----------

const userXml = (u: UserView): XmlObject => ({
  Path: u.path, UserName: u.name, UserId: u.id, Arn: u.arn, CreateDate: isoDate(u.createdAt),
  PasswordLastUsed: u.lastActivity ? isoDate(u.lastActivity) : undefined,
  PermissionsBoundary: u.boundary ? { PermissionsBoundaryType: "Policy", PermissionsBoundaryArn: u.boundary } : undefined,
  Tags: xmlTags(u.tags),
});
const groupXml = (g: GroupView): XmlObject => ({ Path: g.path, GroupName: g.name, GroupId: g.id, Arn: g.arn, CreateDate: isoDate(g.createdAt) });
const roleXml = (r: RoleView): XmlObject => ({
  Path: r.path, RoleName: r.name, RoleId: r.id, Arn: r.arn, CreateDate: isoDate(r.createdAt),
  AssumeRolePolicyDocument: encodeDoc(r.trustPolicy), Description: r.description || undefined, MaxSessionDuration: r.maxSessionDuration,
  PermissionsBoundary: r.boundary ? { PermissionsBoundaryType: "Policy", PermissionsBoundaryArn: r.boundary } : undefined,
  Tags: xmlTags(r.tags),
  RoleLastUsed: r.lastActivity ? { LastUsedDate: isoDate(r.lastActivity.at), Region: r.lastActivity.region } : {},
});
const policyXml = (p: ManagedPolicyView): XmlObject => ({
  PolicyName: p.name, PolicyId: p.id, Arn: p.arn, Path: p.path, DefaultVersionId: p.defaultVersionId,
  AttachmentCount: p.attachmentCount, PermissionsBoundaryUsageCount: p.usedAs.includes("boundary") ? 1 : 0, IsAttachable: true,
  Description: p.description || undefined, CreateDate: isoDate(p.createdAt), UpdateDate: isoDate(p.updatedAt), Tags: xmlTags(p.tags),
});
const profileXml = (account: iam.IamAccount, p: iam.InstanceProfileView): XmlObject => ({
  Path: p.path, InstanceProfileName: p.name, InstanceProfileId: p.id, Arn: p.arn, CreateDate: isoDate(p.createdAt),
  Roles: members(p.roles.map((r) => roleXml(iam.getRole(account, r)))),
});
const keyXml = (k: AccessKeyView, userName?: string): XmlObject => ({ UserName: userName, AccessKeyId: k.accessKeyId, Status: k.status, CreateDate: isoDate(k.createdAt) });

// ---------- request handling ----------

type Call = {
  p: URLSearchParams;
  account: iam.IamAccount;
  caller: iam.Principal;
  need: (action: string, resource: string) => void;
  region: string;
};

export async function handleIamRest(req: RestRequest, now = Date.now()): Promise<RestResult> {
  const sts = isStsHost(req.headers.host ?? "");
  const ns = sts ? STS_NS : IAM_NS;
  const requestId = randomUUID();
  const xml = (body: string, status = 200): RestResult => ({ status, headers: { "Content-Type": "text/xml", "x-amzn-RequestId": requestId, "Cache-Control": "no-store" }, body });
  try {
    const bytes = await readSmallBody(req.body, 1024 * 1024);
    const hash = createHash("sha256").update(bytes).digest("hex");
    const auth = verifySigV4(req, now, undefined, sts ? "sts" : "iam", hash);
    if (auth.kind !== "signed") throw new QueryError("MissingAuthenticationToken", "Request is missing Authentication Token", 403);
    if (!auth.presigned && (auth.payload.type !== "sha256" || auth.payload.hash !== hash)) throw new QueryError("SignatureDoesNotMatch", "Invalid payload hash.", 403);
    const p = new URLSearchParams(req.rawQuery);
    if (req.method === "POST") for (const [k, v] of new URLSearchParams(bytes.toString("utf8"))) p.set(k, v);
    const action = p.get("Action");
    if (!action) throw new QueryError("MissingAction", "Missing Action");
    markAccessKeyUsed(auth.key.accessKeyId, sts ? "sts" : "iam", auth.region, now);
    const caller = principalOf(auth.key);
    markPrincipalUsed(caller, auth.region);
    const account = { id: auth.key.accountUuid, accountId: auth.key.accountId };
    const info = { ip: req.ip, secure: req.protocol === "https", region: auth.region, userAgent: req.headers["user-agent"] };
    const need = (iamAction: string, resource: string) => {
      const decision = authorizeIam(caller, iamAction, resource, info);
      if (decision !== "allowed") throw new QueryError("AccessDenied", deniedMessage(caller, iamAction, resource, decision), 403);
    };
    const call: Call = { p, account, caller, need, region: auth.region };
    const result = sts ? stsAction(action, call, info) : iamAction(action, call);
    const body: XmlObject = { ...(result ? { [`${action}Result`]: result } : {}), ResponseMetadata: { RequestId: requestId } };
    return xml(toXml(`${action}Response`, body, ns));
  } catch (raw) {
    const e = toQueryError(raw);
    if (!e) {
      console.error(`${sts ? "STS" : "IAM"} query request failed`, raw);
      return xml(errorXml(ns, "ServiceFailure", "Internal failure.", requestId, "Receiver"), 500);
    }
    return xml(errorXml(ns, e.code, e.message, requestId), e.status);
  }
}

function toQueryError(e: unknown): QueryError | null {
  if (e instanceof QueryError) return e;
  if (e instanceof iam.IamError) return new QueryError(e.code === "ValidationError" ? "ValidationError" : e.code, e.message, e.code === "NoSuchEntity" ? 404 : e.status);
  if (e instanceof PolicyError) return new QueryError("MalformedPolicyDocument", e.message);
  if (e instanceof S3RestError) {
    const code = ({ InvalidAccessKeyId: "InvalidClientTokenId", InvalidToken: "InvalidClientTokenId", AuthorizationHeaderMalformed: "IncompleteSignature" } as Record<string, string>)[e.code] ?? e.code;
    const message = code === "InvalidClientTokenId" ? "The security token included in the request is invalid." : e.message;
    return new QueryError(code, message, e.status);
  }
  if (e instanceof SyntaxError || e instanceof URIError) return new QueryError("MalformedInput", "The request could not be parsed.");
  return null;
}

const errorXml = (ns: string, code: string, message: string, requestId: string, type = "Sender") =>
  toXml("ErrorResponse", { Error: { Type: type, Code: code, Message: message }, RequestId: requestId }, ns);

// ---------- STS ----------

function stsAction(action: string, c: Call, info: { ip: string; secure: boolean; region: string; userAgent?: string }): XmlObject | null {
  const { caller } = c;
  switch (action) {
    case "GetCallerIdentity":
      return {
        UserId: caller.type === "root" ? caller.accountId : caller.type === "user" ? iam.getUser(c.account, caller.name).id : `${caller.roleId}:${caller.sessionName}`,
        Account: caller.accountId,
        Arn: caller.arn,
      };
    case "AssumeRole":
      return assumeRole(c, info);
    case "GetSessionToken":
    case "AssumeRoleWithWebIdentity":
    case "AssumeRoleWithSAML":
    case "GetFederationToken":
      throw new QueryError("InvalidAction", `${action} is not available in Rivan STS. Use AssumeRole.`);
    default:
      throw new QueryError("InvalidAction", `Could not find operation ${action} for version 2011-06-15`);
  }
}

/** Role ARN → the owning account and the role, across accounts like AWS. */
function roleByArn(arn: string) {
  const m = /^arn:aws:iam::(\d{12}):role\/(?:.*\/)?([\w+=,.@-]+)$/.exec(arn);
  if (!m) throw new QueryError("ValidationError", "RoleArn is not a valid role ARN.");
  const acct = db.prepare("SELECT id FROM accounts WHERE account_id = ?").get(m[1]) as { id: string } | undefined;
  if (!acct) throw new QueryError("AccessDenied", `Not authorized to perform sts:AssumeRole on ${arn}`, 403);
  const owner = { id: acct.id, accountId: m[1] };
  try {
    return { owner, role: iam.getRole(owner, m[2]) };
  } catch {
    throw new QueryError("AccessDenied", `User: … is not authorized to perform: sts:AssumeRole on resource: ${arn}`, 403);
  }
}

/** Does the trust policy name this caller? "explicit" = names its ARN, "account" = names its account. */
function trustDecision(role: RoleView, caller: iam.Principal, ctx: ReturnType<typeof globalContext>): { decision: AuthzDecision; named: boolean } {
  const doc = JSON.parse(role.trustPolicy) as PolicyDocument;
  const callerArns = caller.type === "role" ? [caller.arn, `arn:aws:iam::${caller.accountId}:role/${caller.roleName}`] : [caller.arn];
  const accountForms = [`arn:aws:iam::${caller.accountId}:root`, caller.accountId];
  let named = false;
  const matching = statementsOf(doc).filter((s) => {
    if (!s.Principal) return false;
    const aws = s.Principal === "*" ? ["*"] : arr((s.Principal as { AWS?: string | string[] }).AWS);
    if (aws.some((a) => callerArns.includes(a))) {
      if (s.Effect === "Allow") named = true;
      return true;
    }
    return aws.includes("*") || aws.some((a) => accountForms.includes(a));
  });
  const { decision } = decide([{ source: "trust policy", doc: { Version: "2012-10-17", Statement: matching } }], "sts:AssumeRole", role.arn, ctx, true);
  return { decision: decision === "Deny" ? "explicitDeny" : decision === "Allow" ? "allowed" : "implicitDeny", named };
}

function assumeRole(c: Call, info: { ip: string; secure: boolean; region: string; userAgent?: string }): XmlObject {
  const { p, caller } = c;
  const roleArn = required(p, "RoleArn");
  const sessionName = required(p, "RoleSessionName");
  if (caller.type === "root") throw new QueryError("AccessDenied", "Roles may not be assumed by root accounts.", 403);
  const duration = Number(p.get("DurationSeconds") ?? 3600);
  if (!Number.isInteger(duration)) throw new QueryError("ValidationError", "DurationSeconds must be a number.");
  if (caller.type === "role" && duration > 3600) throw new QueryError("ValidationError", "The requested DurationSeconds exceeds the 1 hour session limit for roles assumed by role chaining.");
  const sessionPolicy = p.get("Policy");
  if (sessionPolicy) parsePolicyDocument(sessionPolicy, "identity", POLICY_LIMITS.managed);
  if (list(p, "PolicyArns").length) throw new QueryError("ValidationError", "PolicyArns session policies are not supported in Rivan STS; pass an inline Policy.");

  const { owner, role } = roleByArn(roleArn);
  const ctx = globalContext(caller, info);
  const denied = (why: string) => new QueryError("AccessDenied", `User: ${caller.arn} is not authorized to perform: sts:AssumeRole on resource: ${role.arn}${why}`, 403);
  if (role.serviceLinked) throw denied(" because a service-linked role can only be assumed by its service");
  const trust = trustDecision(role, caller, ctx);
  if (trust.decision !== "allowed") throw denied(trust.decision === "explicitDeny" ? " because of an explicit deny in the role's trust policy" : "");
  // A trust policy that names only the account delegates to IAM: the caller's identity policy must allow it.
  // Cross-account always needs both sides.
  const identity = authorizeIam(caller, "sts:AssumeRole", role.arn, info);
  if (identity === "explicitDeny" || (identity === "implicitDeny" && (!trust.named || owner.id !== caller.accountUuid)))
    throw denied(identity === "explicitDeny" ? " with an explicit deny in an identity-based policy" : "");

  const creds = iam.createRoleSession(owner, role.id, sessionName, duration, `sts:${caller.arn}`, sessionPolicy || null);
  iam.markRoleUsed(owner.id, role.id, c.region);
  return {
    Credentials: { AccessKeyId: creds.accessKeyId, SecretAccessKey: creds.secretAccessKey, SessionToken: creds.sessionToken, Expiration: isoDate(creds.expiration) },
    AssumedRoleUser: { AssumedRoleId: `${role.id}:${sessionName}`, Arn: `arn:aws:sts::${owner.accountId}:assumed-role/${role.name}/${sessionName}` },
    PackedPolicySize: sessionPolicy ? Math.min(100, Math.ceil((sessionPolicy.length / 2048) * 100)) : undefined,
  };
}

// ---------- IAM ----------

type Attachable = "user" | "group" | "role";

function iamAction(action: string, c: Call): XmlObject | null {
  const { p, account, need, caller } = c;
  const acct = account.accountId;
  const arn = (kind: string, name: string, existing?: () => { arn: string }) => {
    try {
      return existing ? existing().arn : `arn:aws:iam::${acct}:${kind}/${name}`;
    } catch {
      return `arn:aws:iam::${acct}:${kind}/${name}`;
    }
  };
  const userArn = (n: string) => arn("user", n, () => iam.getUser(account, n));
  const groupArn = (n: string) => arn("group", n, () => iam.getGroup(account, n));
  const roleArn = (n: string) => arn("role", n, () => iam.getRole(account, n));
  const profileArn = (n: string) => arn("instance-profile", n, () => iam.getInstanceProfile(account, n));
  /** UserName parameter, or the calling IAM user (AWS's implicit self). */
  const selfUser = () => {
    const n = p.get("UserName");
    if (n) return n;
    if (caller.type === "user") return caller.name;
    return null;
  };
  const attachable = (kind: Attachable) => {
    const param = kind === "user" ? "UserName" : kind === "group" ? "GroupName" : "RoleName";
    const name = required(p, param);
    const resource = kind === "user" ? userArn(name) : kind === "group" ? groupArn(name) : roleArn(name);
    const view = kind === "user" ? iam.getUser(account, name) : kind === "group" ? iam.getGroup(account, name) : iam.getRole(account, name);
    return { name, resource, view };
  };
  const Kind = (k: Attachable) => (k === "user" ? "User" : k === "group" ? "Group" : "Role");

  for (const kind of ["user", "group", "role"] as const) {
    const K = Kind(kind);
    switch (action) {
      case `Attach${K}Policy`: {
        const t = attachable(kind);
        need(`iam:Attach${K}Policy`, t.resource);
        iam.attachPolicy(account, kind, t.view.name, required(p, "PolicyArn"));
        return null;
      }
      case `Detach${K}Policy`: {
        const t = attachable(kind);
        need(`iam:Detach${K}Policy`, t.resource);
        iam.detachPolicy(account, kind, t.view.name, required(p, "PolicyArn"));
        return null;
      }
      case `ListAttached${K}Policies`: {
        const t = attachable(kind);
        need(`iam:ListAttached${K}Policies`, t.resource);
        return { AttachedPolicies: members(t.view.attachedPolicies.map((a) => ({ PolicyName: policyName(a), PolicyArn: a }))), IsTruncated: false };
      }
      case `Put${K}Policy`: {
        const t = attachable(kind);
        need(`iam:Put${K}Policy`, t.resource);
        iam.putInlinePolicy(account, kind, t.view.name, required(p, "PolicyName"), required(p, "PolicyDocument"));
        return null;
      }
      case `Get${K}Policy`: {
        const t = attachable(kind);
        need(`iam:Get${K}Policy`, t.resource);
        const name = required(p, "PolicyName");
        const doc = t.view.inlinePolicies.find((i) => i.name === name);
        if (!doc) throw new QueryError("NoSuchEntity", `The ${kind} policy with name ${name} cannot be found.`, 404);
        return { [`${K}Name`]: t.view.name, PolicyName: doc.name, PolicyDocument: encodeDoc(doc.document) };
      }
      case `Delete${K}Policy`: {
        const t = attachable(kind);
        need(`iam:Delete${K}Policy`, t.resource);
        iam.deleteInlinePolicy(account, kind, t.view.name, required(p, "PolicyName"));
        return null;
      }
      case `List${K}Policies`: {
        const t = attachable(kind);
        need(`iam:List${K}Policies`, t.resource);
        return { PolicyNames: members(t.view.inlinePolicies.map((i) => i.name)), IsTruncated: false };
      }
    }
  }

  switch (action) {
    // ----- users -----
    case "ListUsers": {
      need("iam:ListUsers", `arn:aws:iam::${acct}:user/`);
      const prefix = p.get("PathPrefix") ?? "/";
      return { Users: members(iam.listUsers(account).filter((u) => u.path.startsWith(prefix)).map(userXml)), IsTruncated: false };
    }
    case "GetUser": {
      const name = selfUser();
      if (!name) {
        if (caller.type === "root") return { User: { UserId: acct, Arn: caller.arn, CreateDate: isoDate(Date.now()) } };
        throw new QueryError("ValidationError", "Must specify userName when calling with non-User credentials");
      }
      need("iam:GetUser", userArn(name));
      return { User: userXml(iam.getUser(account, name)) };
    }
    case "CreateUser": {
      const name = required(p, "UserName");
      need("iam:CreateUser", `arn:aws:iam::${acct}:user${p.get("Path") ?? "/"}${name}`);
      const boundary = p.get("PermissionsBoundary");
      if (boundary) need("iam:PutUserPermissionsBoundary", `arn:aws:iam::${acct}:user/${name}`);
      return { User: userXml(iam.createUser(account, { name, path: p.get("Path") ?? undefined, boundary: boundary ?? undefined, tags: tagsParam(p) })) };
    }
    case "DeleteUser": {
      const name = required(p, "UserName");
      need("iam:DeleteUser", userArn(name));
      const u = iam.getUser(account, name);
      if (u.attachedPolicies.length || u.inlinePolicies.length || u.groups.length || u.accessKeyCount || u.consolePassword)
        throw new QueryError("DeleteConflict", "Cannot delete entity, must remove access keys, login profile, groups and policies first.", 409);
      iam.deleteUser(account, u.name);
      return null;
    }
    case "TagUser":
    case "UntagUser":
    case "ListUserTags": {
      const name = required(p, "UserName");
      need(`iam:${action}`, userArn(name));
      const u = iam.getUser(account, name);
      if (action === "ListUserTags") return { Tags: members(u.tags.map((t) => ({ Key: t.key, Value: t.value }))), IsTruncated: false };
      const remove = list(p, "TagKeys");
      const next = action === "TagUser" ? [...u.tags.filter((t) => !tagsParam(p).some((n) => n.key === t.key)), ...tagsParam(p)] : u.tags.filter((t) => !remove.includes(t.key));
      iam.setTags(account, "user", u.name, next);
      return null;
    }
    case "PutUserPermissionsBoundary":
    case "DeleteUserPermissionsBoundary":
    case "PutRolePermissionsBoundary":
    case "DeleteRolePermissionsBoundary": {
      const isUser = action.includes("User");
      const name = required(p, isUser ? "UserName" : "RoleName");
      need(`iam:${action}`, isUser ? userArn(name) : roleArn(name));
      iam.setBoundary(account, isUser ? "user" : "role", name, action.startsWith("Put") ? required(p, "PermissionsBoundary") : null);
      return null;
    }
    case "CreateLoginProfile":
    case "UpdateLoginProfile":
    case "DeleteLoginProfile": {
      const name = required(p, "UserName");
      need(`iam:${action}`, userArn(name));
      const u = iam.getUser(account, name);
      if (action === "CreateLoginProfile" && u.consolePassword) throw new QueryError("EntityAlreadyExists", `Login Profile for user ${u.name} already exists.`, 409);
      if (action !== "CreateLoginProfile" && !u.consolePassword) throw new QueryError("NoSuchEntity", `Login Profile for User ${u.name} cannot be found.`, 404);
      iam.setConsolePassword(account, u.name, action === "DeleteLoginProfile" ? null : required(p, "Password"));
      return action === "CreateLoginProfile" ? { LoginProfile: { UserName: u.name, CreateDate: isoDate(Date.now()), PasswordResetRequired: p.get("PasswordResetRequired") === "true" } } : null;
    }
    case "GetLoginProfile": {
      const name = required(p, "UserName");
      need("iam:GetLoginProfile", userArn(name));
      const u = iam.getUser(account, name);
      if (!u.consolePassword) throw new QueryError("NoSuchEntity", `Login Profile for User ${u.name} cannot be found.`, 404);
      return { LoginProfile: { UserName: u.name, CreateDate: isoDate(u.createdAt), PasswordResetRequired: false } };
    }

    // ----- access keys -----
    case "CreateAccessKey":
    case "ListAccessKeys": {
      const name = selfUser();
      if (!name && caller.type === "role") throw new QueryError("ValidationError", "Must specify userName when calling with non-User credentials");
      need(`iam:${action}`, name ? userArn(name) : caller.arn);
      if (action === "ListAccessKeys")
        return { AccessKeyMetadata: members((name ? iam.userAccessKeys(account, name) : listAccessKeys(account.id)).map((k) => keyXml(k, name ?? undefined))), IsTruncated: false };
      const k = name ? iam.createUserAccessKey(account, name) : createAccessKey(account.id);
      return { AccessKey: { ...keyXml(k, name ?? undefined), SecretAccessKey: k.secretAccessKey } };
    }
    case "UpdateAccessKey":
    case "DeleteAccessKey": {
      const name = selfUser();
      const keyId = required(p, "AccessKeyId");
      need(`iam:${action}`, name ? userArn(name) : caller.arn);
      if (action === "UpdateAccessKey") {
        const status = required(p, "Status") as AccessKeyStatus;
        if (status !== "Active" && status !== "Inactive") throw new QueryError("ValidationError", "Status must be Active or Inactive.");
        if (name) iam.setUserAccessKeyStatus(account, name, keyId, status);
        else setAccessKeyStatus(account.id, keyId, status);
      } else if (name) iam.deleteUserAccessKey(account, name, keyId);
      else deleteAccessKey(account.id, keyId);
      return null;
    }
    case "GetAccessKeyLastUsed": {
      const keyId = required(p, "AccessKeyId");
      const row = db.prepare("SELECT owner_type, owner_name, last_used_at, last_used_service, last_used_region FROM access_keys WHERE account_id = ? AND access_key_id = ?").get(account.id, keyId) as
        | { owner_type: string; owner_name: string; last_used_at: number | null; last_used_service: string | null; last_used_region: string | null }
        | undefined;
      if (!row) throw new QueryError("AccessDenied", "The access key ID was not found in this account.", 403);
      need("iam:GetAccessKeyLastUsed", row.owner_type === "user" ? userArn(row.owner_name) : `arn:aws:iam::${acct}:root`);
      return {
        UserName: row.owner_type === "user" ? row.owner_name : "root",
        AccessKeyLastUsed: row.last_used_at
          ? { LastUsedDate: isoDate(row.last_used_at), ServiceName: row.last_used_service ?? "N/A", Region: row.last_used_region ?? "N/A" }
          : { ServiceName: "N/A", Region: "N/A" },
      };
    }

    // ----- groups -----
    case "ListGroups":
      need("iam:ListGroups", `arn:aws:iam::${acct}:group/`);
      return { Groups: members(iam.listGroups(account).filter((g) => g.path.startsWith(p.get("PathPrefix") ?? "/")).map(groupXml)), IsTruncated: false };
    case "GetGroup": {
      const name = required(p, "GroupName");
      need("iam:GetGroup", groupArn(name));
      const g = iam.getGroup(account, name);
      return { Group: groupXml(g), Users: members(g.members.map((m) => userXml(iam.getUser(account, m)))), IsTruncated: false };
    }
    case "CreateGroup": {
      const name = required(p, "GroupName");
      need("iam:CreateGroup", `arn:aws:iam::${acct}:group${p.get("Path") ?? "/"}${name}`);
      return { Group: groupXml(iam.createGroup(account, { name, path: p.get("Path") ?? undefined })) };
    }
    case "DeleteGroup": {
      const name = required(p, "GroupName");
      need("iam:DeleteGroup", groupArn(name));
      const g = iam.getGroup(account, name);
      if (g.members.length || g.attachedPolicies.length || g.inlinePolicies.length)
        throw new QueryError("DeleteConflict", "Cannot delete entity, must remove users and policies from group first.", 409);
      iam.deleteGroup(account, g.name);
      return null;
    }
    case "AddUserToGroup":
    case "RemoveUserFromGroup": {
      const group = required(p, "GroupName");
      const user = required(p, "UserName");
      need(`iam:${action}`, groupArn(group));
      const g = iam.getGroup(account, group);
      const u = iam.getUser(account, user);
      const groups = u.groups.filter((n) => n.toLowerCase() !== g.name.toLowerCase());
      if (action === "RemoveUserFromGroup" && groups.length === u.groups.length)
        throw new QueryError("NoSuchEntity", `User ${u.name} is not in group ${g.name}.`, 404);
      iam.setUserGroups(account, u.name, action === "AddUserToGroup" ? [...groups, g.name] : groups);
      return null;
    }
    case "ListGroupsForUser": {
      const name = required(p, "UserName");
      need("iam:ListGroupsForUser", userArn(name));
      return { Groups: members(iam.getUser(account, name).groups.map((g) => groupXml(iam.getGroup(account, g)))), IsTruncated: false };
    }

    // ----- roles -----
    case "ListRoles":
      need("iam:ListRoles", `arn:aws:iam::${acct}:role/`);
      return { Roles: members(iam.listRoles(account).filter((r) => r.path.startsWith(p.get("PathPrefix") ?? "/")).map(roleXml)), IsTruncated: false };
    case "GetRole": {
      const name = required(p, "RoleName");
      need("iam:GetRole", roleArn(name));
      return { Role: roleXml(iam.getRole(account, name)) };
    }
    case "CreateRole": {
      const name = required(p, "RoleName");
      need("iam:CreateRole", `arn:aws:iam::${acct}:role${p.get("Path") ?? "/"}${name}`);
      const boundary = p.get("PermissionsBoundary");
      if (boundary) need("iam:PutRolePermissionsBoundary", `arn:aws:iam::${acct}:role/${name}`);
      return {
        Role: roleXml(iam.createRole(account, {
          name, path: p.get("Path") ?? undefined, description: p.get("Description") ?? undefined, trustPolicy: required(p, "AssumeRolePolicyDocument"),
          maxSessionDuration: p.get("MaxSessionDuration") ?? undefined, boundary: boundary ?? undefined, tags: tagsParam(p), autoProfile: false,
        })),
      };
    }
    case "UpdateRole":
    case "UpdateRoleDescription": {
      const name = required(p, "RoleName");
      need(`iam:${action}`, roleArn(name));
      const r = iam.updateRole(account, name, { description: p.get("Description") ?? undefined, maxSessionDuration: p.get("MaxSessionDuration") ?? undefined });
      return action === "UpdateRoleDescription" ? { Role: roleXml(r) } : null;
    }
    case "UpdateAssumeRolePolicy": {
      const name = required(p, "RoleName");
      need("iam:UpdateAssumeRolePolicy", roleArn(name));
      iam.updateRole(account, name, { trustPolicy: required(p, "PolicyDocument") });
      return null;
    }
    case "DeleteRole": {
      const name = required(p, "RoleName");
      need("iam:DeleteRole", roleArn(name));
      const r = iam.getRole(account, name);
      if (r.serviceLinked) throw new QueryError("UnmodifiableEntity", "Cannot perform the operation on the protected role.", 400);
      if (r.attachedPolicies.length || r.inlinePolicies.length) throw new QueryError("DeleteConflict", "Cannot delete entity, must detach all policies first.", 409);
      if (iam.listInstanceProfiles(account).some((ip) => ip.roles.includes(r.name)))
        throw new QueryError("DeleteConflict", "Cannot delete entity, must remove roles from instance profile first.", 409);
      iam.deleteRole(account, r.name);
      return null;
    }
    case "TagRole":
    case "UntagRole":
    case "ListRoleTags": {
      const name = required(p, "RoleName");
      need(`iam:${action}`, roleArn(name));
      const r = iam.getRole(account, name);
      if (action === "ListRoleTags") return { Tags: members(r.tags.map((t) => ({ Key: t.key, Value: t.value }))), IsTruncated: false };
      const remove = list(p, "TagKeys");
      const next = action === "TagRole" ? [...r.tags.filter((t) => !tagsParam(p).some((n) => n.key === t.key)), ...tagsParam(p)] : r.tags.filter((t) => !remove.includes(t.key));
      iam.setTags(account, "role", r.name, next);
      return null;
    }

    // ----- instance profiles -----
    case "ListInstanceProfiles":
      need("iam:ListInstanceProfiles", `arn:aws:iam::${acct}:instance-profile/`);
      return { InstanceProfiles: members(iam.listInstanceProfiles(account).map((ip) => profileXml(account, ip))), IsTruncated: false };
    case "ListInstanceProfilesForRole": {
      const name = required(p, "RoleName");
      need("iam:ListInstanceProfilesForRole", roleArn(name));
      const r = iam.getRole(account, name);
      return { InstanceProfiles: members(iam.listInstanceProfiles(account).filter((ip) => ip.roles.includes(r.name)).map((ip) => profileXml(account, ip))), IsTruncated: false };
    }
    case "GetInstanceProfile": {
      const name = required(p, "InstanceProfileName");
      need("iam:GetInstanceProfile", profileArn(name));
      return { InstanceProfile: profileXml(account, iam.getInstanceProfile(account, name)) };
    }
    case "CreateInstanceProfile": {
      const name = required(p, "InstanceProfileName");
      need("iam:CreateInstanceProfile", `arn:aws:iam::${acct}:instance-profile${p.get("Path") ?? "/"}${name}`);
      return { InstanceProfile: profileXml(account, iam.createInstanceProfile(account, { name, path: p.get("Path") ?? undefined })) };
    }
    case "AddRoleToInstanceProfile":
    case "RemoveRoleFromInstanceProfile": {
      const name = required(p, "InstanceProfileName");
      const role = required(p, "RoleName");
      need(`iam:${action}`, profileArn(name));
      if (action === "AddRoleToInstanceProfile") {
        need("iam:PassRole", roleArn(role));
        iam.addRoleToInstanceProfile(account, name, role);
      } else iam.removeRoleFromInstanceProfile(account, name, role);
      return null;
    }
    case "DeleteInstanceProfile": {
      const name = required(p, "InstanceProfileName");
      need("iam:DeleteInstanceProfile", profileArn(name));
      iam.deleteInstanceProfile(account, name);
      return null;
    }

    // ----- managed policies -----
    case "ListPolicies": {
      need("iam:ListPolicies", "*");
      const scope = p.get("Scope") ?? "All";
      const onlyAttached = p.get("OnlyAttached") === "true";
      const prefix = p.get("PathPrefix") ?? "/";
      const all = iam.listPolicies(account).filter(
        (x) => (scope === "All" || (scope === "AWS") === (x.type !== "Customer managed")) && (!onlyAttached || x.attachmentCount > 0) && x.path.startsWith(prefix),
      );
      return { Policies: members(all.map(policyXml)), IsTruncated: false };
    }
    case "GetPolicy": {
      const policyArn = required(p, "PolicyArn");
      need("iam:GetPolicy", policyArn);
      const pol = iam.getPolicy(account, policyArn);
      if (!pol) throw new QueryError("NoSuchEntity", `Policy ${policyArn} does not exist or is not attachable.`, 404);
      return { Policy: policyXml(pol) };
    }
    case "CreatePolicy": {
      const name = required(p, "PolicyName");
      need("iam:CreatePolicy", `arn:aws:iam::${acct}:policy${p.get("Path") ?? "/"}${name}`);
      return {
        Policy: policyXml(iam.createPolicy(account, { name, description: p.get("Description") ?? undefined, document: required(p, "PolicyDocument"), path: p.get("Path") ?? undefined, tags: tagsParam(p) })),
      };
    }
    case "DeletePolicy": {
      const policyArn = required(p, "PolicyArn");
      need("iam:DeletePolicy", policyArn);
      const pol = iam.getPolicy(account, policyArn);
      if (!pol) throw new QueryError("NoSuchEntity", `Policy ${policyArn} was not found.`, 404);
      if (pol.attachmentCount > 0) throw new QueryError("DeleteConflict", "Cannot delete a policy attached to entities.", 409);
      if (iam.listPolicyVersions(account, policyArn).length > 1) throw new QueryError("DeleteConflict", "This policy has more than one version. Before you delete a policy, you must delete the policy's versions. The default version is deleted with the policy.", 409);
      iam.deletePolicy(account, policyArn);
      return null;
    }
    case "ListPolicyVersions": {
      const policyArn = required(p, "PolicyArn");
      need("iam:ListPolicyVersions", policyArn);
      return { Versions: members(iam.listPolicyVersions(account, policyArn).map((v) => ({ VersionId: v.versionId, IsDefaultVersion: v.isDefault, CreateDate: isoDate(v.createdAt) }))), IsTruncated: false };
    }
    case "GetPolicyVersion": {
      const policyArn = required(p, "PolicyArn");
      const versionId = required(p, "VersionId");
      need("iam:GetPolicyVersion", policyArn);
      const v = iam.listPolicyVersions(account, policyArn).find((x) => x.versionId === versionId);
      if (!v) throw new QueryError("NoSuchEntity", `Policy ${policyArn} version ${versionId} does not exist or is not attachable.`, 404);
      return { PolicyVersion: { Document: encodeDoc(v.document), VersionId: v.versionId, IsDefaultVersion: v.isDefault, CreateDate: isoDate(v.createdAt) } };
    }
    case "CreatePolicyVersion": {
      const policyArn = required(p, "PolicyArn");
      need("iam:CreatePolicyVersion", policyArn);
      if (iam.listPolicyVersions(account, policyArn).length >= 5)
        throw new QueryError("LimitExceeded", "A managed policy can have up to 5 versions. Before you create a new version, you must delete an existing version.", 409);
      iam.createPolicyVersion(account, policyArn, required(p, "PolicyDocument"), p.get("SetAsDefault") === "true");
      const v = iam.listPolicyVersions(account, policyArn)[0];
      return { PolicyVersion: { VersionId: v.versionId, IsDefaultVersion: v.isDefault, CreateDate: isoDate(v.createdAt) } };
    }
    case "SetDefaultPolicyVersion": {
      const policyArn = required(p, "PolicyArn");
      need("iam:SetDefaultPolicyVersion", policyArn);
      iam.setDefaultPolicyVersion(account, policyArn, required(p, "VersionId"));
      return null;
    }
    case "DeletePolicyVersion": {
      const policyArn = required(p, "PolicyArn");
      need("iam:DeletePolicyVersion", policyArn);
      iam.deletePolicyVersion(account, policyArn, required(p, "VersionId"));
      return null;
    }
    case "ListEntitiesForPolicy": {
      const policyArn = required(p, "PolicyArn");
      need("iam:ListEntitiesForPolicy", policyArn);
      const e = iam.entitiesForPolicy(account, policyArn);
      const of = (kind: string) => e.filter((x) => x.type === kind && x.attachedAs === "Permissions policy");
      return {
        PolicyUsers: members(of("User").map((x) => ({ UserName: x.name }))),
        PolicyGroups: members(of("Group").map((x) => ({ GroupName: x.name }))),
        PolicyRoles: members(of("Role").map((x) => ({ RoleName: x.name }))),
        IsTruncated: false,
      };
    }

    // ----- account -----
    case "ListAccountAliases": {
      need("iam:ListAccountAliases", "*");
      const alias = iam.getSettings(account).alias;
      return { AccountAliases: members(alias ? [alias] : []), IsTruncated: false };
    }
    case "CreateAccountAlias":
    case "DeleteAccountAlias": {
      need(`iam:${action}`, "*");
      iam.updateSettings(account, { alias: action === "CreateAccountAlias" ? required(p, "AccountAlias") : null });
      return null;
    }
    case "GetAccountSummary": {
      need("iam:GetAccountSummary", "*");
      const n = iam.iamCounts(account);
      const rootKeys = listAccessKeys(account.id).length;
      const entries: [string, number][] = [
        ["Users", n.users], ["UsersQuota", 5000], ["Groups", n.groups], ["GroupsQuota", 300], ["Roles", n.roles], ["RolesQuota", 1000],
        ["Policies", n.policies], ["PoliciesQuota", 1500], ["Providers", n.providers], ["InstanceProfiles", iam.listInstanceProfiles(account).length],
        ["AccountAccessKeysPresent", rootKeys ? 1 : 0], ["AccountMFAEnabled", 0], ["MFADevices", 0], ["PolicyVersionsInUseQuota", 10000],
        ["AttachedPoliciesPerUserQuota", 10], ["AttachedPoliciesPerGroupQuota", 10], ["AttachedPoliciesPerRoleQuota", 10], ["AccessKeysPerUserQuota", 2],
      ];
      return { SummaryMap: { entry: entries.map(([key, value]) => ({ key, value })) } };
    }
    case "GetAccountPasswordPolicy": {
      need("iam:GetAccountPasswordPolicy", "*");
      const pp = iam.getSettings(account).passwordPolicy;
      if (!pp) throw new QueryError("NoSuchEntity", `The Password Policy with domain name ${acct} cannot be found.`, 404);
      return {
        PasswordPolicy: {
          MinimumPasswordLength: pp.minimumLength, RequireSymbols: pp.requireSymbols, RequireNumbers: pp.requireNumbers, RequireUppercaseCharacters: pp.requireUppercase,
          RequireLowercaseCharacters: pp.requireLowercase, AllowUsersToChangePassword: pp.allowUsersToChange, ExpirePasswords: !!pp.maxAgeDays,
          MaxPasswordAge: pp.maxAgeDays ?? undefined, PasswordReusePrevention: pp.reusePrevention ?? undefined,
        },
      };
    }
    case "SimulatePrincipalPolicy":
      throw new QueryError("InvalidAction", "Use the IAM policy simulator in the Rivan console.");
    default:
      throw new QueryError("InvalidAction", `Could not find operation ${action} for version 2010-05-08`);
  }
}
