import "server-only";
import { AccessKeyError } from "./access-keys";
import type { Account } from "./accounts";
import { getAccount } from "./session";
import * as iam from "./iam-store";

const noStore = { "Cache-Control": "no-store" };

/** Runs a console IAM handler for the signed-in account and maps errors to AWS-style JSON. */
export async function iamRoute(fn: (account: Account) => unknown | Promise<unknown>, status = 200): Promise<Response> {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const out = await fn(account);
    if (out instanceof Response) return out;
    return Response.json(out ?? { ok: true }, { status, headers: noStore });
  } catch (e) {
    if (e instanceof AccessKeyError) return Response.json({ error: e.message }, { status: 400 });
    return iam.iamErrorResponse(e);
  }
}

export async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === "object" ? (b as Record<string, unknown>) : {};
  } catch {
    throw new iam.IamError("Request body must be JSON.");
  }
}

const str = (v: unknown, field: string) => {
  if (typeof v !== "string" || !v) throw new iam.IamError(`${field} is required.`);
  return v;
};

/** PATCH operations shared by users, groups and roles. */
export function entityPatch(account: Account, kind: "user" | "group" | "role", name: string, b: Record<string, unknown>) {
  switch (b.op) {
    case "attach": {
      const arns = Array.isArray(b.arns) ? b.arns.map(String) : [str(b.arn, "arn")];
      for (const a of arns) iam.attachPolicy(account, kind, name, a);
      return { ok: true };
    }
    case "detach": {
      const arns = Array.isArray(b.arns) ? b.arns.map(String) : [str(b.arn, "arn")];
      for (const a of arns) iam.detachPolicy(account, kind, name, a);
      return { ok: true };
    }
    case "putInline":
      return iam.putInlinePolicy(account, kind, name, b.policyName, b.document);
    case "deleteInline":
      return iam.deleteInlinePolicy(account, kind, name, str(b.policyName, "policyName"));
    case "boundary":
      if (kind === "group") break;
      return iam.setBoundary(account, kind, name, typeof b.arn === "string" && b.arn ? b.arn : null);
    case "tags":
      if (kind === "group") break;
      return iam.setTags(account, kind, name, b.tags);
  }
  if (kind === "role")
    switch (b.op) {
      case "update":
        return iam.updateRole(account, name, b);
      case "revokeSessions":
        return iam.revokeRoleSessions(account, name);
    }
  if (kind === "user")
    switch (b.op) {
      case "groups":
        return iam.setUserGroups(account, name, Array.isArray(b.groups) ? b.groups.map(String) : []);
      case "password":
        return iam.setConsolePassword(account, name, typeof b.password === "string" && b.password ? b.password : null);
      case "createKey":
        return iam.createUserAccessKey(account, name);
      case "keyStatus":
        return iam.setUserAccessKeyStatus(account, name, str(b.accessKeyId, "accessKeyId"), b.status === "Inactive" ? "Inactive" : "Active");
      case "deleteKey":
        return iam.deleteUserAccessKey(account, name, str(b.accessKeyId, "accessKeyId"));
    }
  if (kind === "group" && b.op === "members") return iam.setGroupMembers(account, name, Array.isArray(b.users) ? b.users.map(String) : []);
  throw new iam.IamError(`Unknown operation ${String(b.op)}.`);
}
