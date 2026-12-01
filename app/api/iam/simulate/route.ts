import { body, iamRoute } from "@/lib/iam-api";
import { evaluate } from "@/lib/iam-policy";
import * as iam from "@/lib/iam-store";
import type { SimulationResult } from "@/lib/iam-types";

export const runtime = "nodejs";

/** Policy simulator: runs the real evaluator for a user or role against actions and a resource. */
export async function POST(req: Request) {
  return iamRoute(async (a) => {
    const b = await body(req);
    const kind = b.principalType === "role" ? "role" : "user";
    const name = String(b.principalName ?? "");
    let principal: iam.Principal;
    if (kind === "user") {
      const u = iam.getUser(a, name);
      principal = { type: "user", accountUuid: a.id, accountId: a.accountId, arn: u.arn, name: u.name };
    } else {
      const r = iam.getRole(a, name);
      principal = { type: "role", accountUuid: a.id, accountId: a.accountId, arn: r.arn, roleId: r.id, roleName: r.name, sessionName: "simulator", issuedAt: Date.now(), sessionPolicy: null };
    }
    const sets = iam.principalPolicies(principal)!;
    const actions = (Array.isArray(b.actions) ? b.actions : [b.actions]).map(String).filter(Boolean);
    if (!actions.length) throw new iam.IamError("Select at least one action.");
    const resource = typeof b.resource === "string" && b.resource.trim() ? b.resource.trim() : "*";
    const context: Record<string, string | boolean> = {
      "aws:username": kind === "user" ? name : "",
      "aws:PrincipalArn": principal.arn,
      "aws:PrincipalAccount": a.accountId,
      "aws:SecureTransport": true,
      "aws:MultiFactorAuthPresent": b.mfa === true,
    };
    if (typeof b.sourceIp === "string" && b.sourceIp) context["aws:SourceIp"] = b.sourceIp;
    const results: SimulationResult[] = actions.map((action) => {
      const r = evaluate({ action, resource, context, identity: sets.identity, boundary: sets.boundary, session: sets.session });
      return { action, resource, decision: r.decision, matchedStatements: r.matched };
    });
    return { principal: principal.arn, results };
  });
}
