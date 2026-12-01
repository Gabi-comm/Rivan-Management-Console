import "server-only";
import { listAccessKeys } from "./access-keys";
import { arr, statementsOf } from "./iam-policy-doc";
import { getSettings, listRoles, listUsers, type IamAccount } from "./iam-store";
import type { PolicyDocument } from "./iam-types";
import { analyzerFindings } from "./s3-analyzer";

export type ResourceFinding = {
  id: string;
  resourceType: "AWS::S3::Bucket" | "AWS::IAM::Role";
  resource: string;
  access: "Public" | "Cross-account";
  externalPrincipals: string[];
  condition: string;
  sharedThrough: string;
  status: "Active" | "Archived";
  updatedAt: number;
};

export type UnusedFinding = {
  id: string;
  type: "Unused role" | "Unused IAM user access key" | "Unused IAM user password";
  resource: string;
  resourceType: "AWS::IAM::Role" | "AWS::IAM::User";
  lastUsed: number | null;
  detail: string;
};

/** External access: S3 buckets (from the S3 analyzer) and roles whose trust policy lets other accounts or anyone assume them. */
export function resourceFindings(account: IamAccount): ResourceFinding[] {
  const s3 = analyzerFindings(account).map(
    (f): ResourceFinding => ({
      id: `s3:${f.bucket}`,
      resourceType: "AWS::S3::Bucket",
      resource: `arn:aws:s3:::${f.bucket}`,
      access: f.access === "Public" ? "Public" : "Cross-account",
      externalPrincipals: f.access === "Public" ? ["*"] : f.externalAccounts,
      condition: "-",
      sharedThrough: f.sharedThrough.join(", "),
      status: f.status,
      updatedAt: f.updatedAt,
    }),
  );
  const roles: ResourceFinding[] = [];
  for (const r of listRoles(account)) {
    if (r.serviceLinked) continue;
    let doc: PolicyDocument;
    try {
      doc = JSON.parse(r.trustPolicy);
    } catch {
      continue;
    }
    const external = new Set<string>();
    let isPublic = false;
    const conditions: string[] = [];
    for (const s of statementsOf(doc)) {
      if (s.Effect !== "Allow" || !s.Principal) continue;
      if (s.Principal === "*" || arr(s.Principal.AWS).includes("*")) {
        isPublic = !s.Condition;
        external.add("*");
      }
      if (s.Principal !== "*")
        for (const p of arr(s.Principal.AWS)) {
          const id = /^\d{12}$/.test(String(p)) ? String(p) : /::(\d{12}):/.exec(String(p))?.[1];
          if (id && id !== account.accountId) external.add(id);
        }
      if (external.size && s.Condition) conditions.push(Object.entries(s.Condition).map(([op, b]) => `${op} ${Object.keys(b).join(", ")}`).join("; "));
    }
    if (external.size)
      roles.push({
        id: `role:${r.name}`,
        resourceType: "AWS::IAM::Role",
        resource: r.arn,
        access: isPublic ? "Public" : "Cross-account",
        externalPrincipals: [...external],
        condition: conditions.join("; ") || "-",
        sharedThrough: "Trust policy",
        status: "Active",
        updatedAt: r.createdAt,
      });
  }
  return [...s3, ...roles];
}

/** Unused access: roles, access keys and passwords not used within the analyzer's tracking period. */
export function unusedFindings(account: IamAccount, now = Date.now()): { days: number; findings: UnusedFinding[] } | null {
  const analyzer = getSettings(account).analyzer;
  if (!analyzer) return null;
  const cutoff = now - analyzer.unusedAccessDays * 86400_000;
  const out: UnusedFinding[] = [];
  for (const r of listRoles(account)) {
    if (r.serviceLinked) continue;
    const last = r.lastActivity?.at ?? null;
    if ((last ?? r.createdAt) < cutoff)
      out.push({ id: `role:${r.name}`, type: "Unused role", resource: r.arn, resourceType: "AWS::IAM::Role", lastUsed: last, detail: last ? `Last used ${new Date(last).toISOString().slice(0, 10)}` : "Never used" });
  }
  for (const u of listUsers(account)) {
    for (const k of listAccessKeys(account.id, { type: "user", userName: u.name })) {
      const last = k.lastUsed?.at ?? null;
      if (k.status === "Active" && (last ?? k.createdAt) < cutoff)
        out.push({ id: `key:${k.accessKeyId}`, type: "Unused IAM user access key", resource: u.arn, resourceType: "AWS::IAM::User", lastUsed: last, detail: `${k.accessKeyId} ${last ? "" : "never used"}`.trim() });
    }
    if (u.consolePassword && (u.lastActivity ?? u.createdAt) < cutoff)
      out.push({ id: `pw:${u.name}`, type: "Unused IAM user password", resource: u.arn, resourceType: "AWS::IAM::User", lastUsed: u.lastActivity, detail: "Console password not used" });
  }
  return { days: analyzer.unusedAccessDays, findings: out };
}

/** Active IAM user access keys older than `days` (dashboard rotation recommendation). */
export function staleUserKeys(account: IamAccount, days = 90, now = Date.now()) {
  return listUsers(account)
    .flatMap((u) => listAccessKeys(account.id, { type: "user", userName: u.name }))
    .filter((k) => k.status === "Active" && now - k.createdAt > days * 86400_000);
}
