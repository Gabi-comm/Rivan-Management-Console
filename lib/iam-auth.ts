import "server-only";
import { resolveAccessKey, type ResolvedAccessKey } from "./access-keys";
import { evaluate } from "./iam-policy";
import { markRoleUsed, principalForKey, principalPolicies, resolveSession, touchUser, type Principal } from "./iam-store";
import type { PolicyContext } from "./s3-policy";

/**
 * Credentials for SigV4: long-term AKIA keys (root or IAM user) and temporary
 * ASIA keys from STS, which only resolve together with their session token.
 */
export function resolveCredentials(accessKeyId: string, sessionToken?: string | null): ResolvedAccessKey | null {
  if (typeof accessKeyId !== "string") return null;
  if (accessKeyId.startsWith("ASIA")) {
    const s = resolveSession(accessKeyId, sessionToken ?? null);
    if (!s || s.principal.type !== "role") return null;
    const p = s.principal;
    return {
      accessKeyId,
      accountUuid: p.accountUuid,
      accountId: p.accountId,
      secretAccessKey: s.secretAccessKey,
      principalArn: p.arn,
      session: { roleId: p.roleId, roleName: p.roleName, sessionName: p.sessionName, issuedAt: p.issuedAt, expiresAt: s.expiresAt, sessionPolicy: p.sessionPolicy },
    };
  }
  return resolveAccessKey(accessKeyId);
}

export function principalOf(key: ResolvedAccessKey): Principal {
  const s = key.session;
  if (!s) return principalForKey(key);
  return {
    type: "role", accountUuid: key.accountUuid, accountId: key.accountId, arn: key.principalArn,
    roleId: s.roleId, roleName: s.roleName, sessionName: s.sessionName, issuedAt: s.issuedAt, sessionPolicy: s.sessionPolicy,
  };
}

export type RequestInfo = { ip?: string; secure?: boolean; region?: string; userAgent?: string; context?: PolicyContext };

/** Global condition keys AWS sets on every request. */
export function globalContext(p: Principal, info: RequestInfo = {}, at = Date.now()): PolicyContext {
  const principalArn = p.type === "role" ? `arn:aws:iam::${p.accountId}:role/${p.roleName}` : p.arn;
  return {
    "aws:PrincipalArn": principalArn,
    "aws:PrincipalAccount": p.accountId,
    "aws:PrincipalType": p.type === "root" ? "Account" : p.type === "user" ? "User" : "AssumedRole",
    "aws:username": p.type === "user" ? p.name : undefined,
    "aws:userid": p.type === "role" ? `${p.roleId}:${p.sessionName}` : p.type === "user" ? p.name : p.accountId,
    "aws:CurrentTime": new Date(at).toISOString(),
    "aws:EpochTime": Math.floor(at / 1000),
    "aws:MultiFactorAuthPresent": false,
    "aws:SecureTransport": info.secure ?? false,
    "aws:SourceIp": info.ip,
    "aws:RequestedRegion": info.region,
    "aws:UserAgent": info.userAgent,
    "aws:TokenIssueTime": p.type === "role" ? new Date(p.issuedAt).toISOString() : undefined,
    ...info.context,
  };
}

export type AuthzDecision = "allowed" | "explicitDeny" | "implicitDeny";

/**
 * IAM identity-based evaluation for one action on one resource. The root user is
 * always allowed; IAM users and role sessions need an Allow from their policies
 * (inside the permissions boundary and session policy) and no explicit Deny.
 */
export function authorizeIam(principal: Principal, action: string, resource: string, info: RequestInfo = {}): AuthzDecision {
  const policies = principalPolicies(principal);
  if (!policies) return "allowed";
  return evaluate({ action, resource, context: globalContext(principal, info), ...policies }).decision;
}

/** Record activity for "Last activity" columns and the unused-access analyzer. */
export function markPrincipalUsed(principal: Principal, region: string) {
  try {
    if (principal.type === "user") touchUser(principal.accountUuid, principal.name);
    else if (principal.type === "role") markRoleUsed(principal.accountUuid, principal.roleId, region);
  } catch (e) {
    console.error("Could not record IAM activity", e instanceof Error ? e.message : e);
  }
}

/** AWS-style message for an AccessDenied from IAM APIs (iam, sts, eks). */
export function deniedMessage(principal: Principal, action: string, resource: string, decision: AuthzDecision) {
  return `User: ${principal.arn} is not authorized to perform: ${action} on resource: ${resource} because ${
    decision === "explicitDeny" ? "an explicit deny in an identity-based policy" : "no identity-based policy allows the " + action + " action"
  }`;
}
