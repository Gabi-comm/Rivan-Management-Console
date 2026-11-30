import { eksContext, eksRespond, isResponse, readBody } from "@/lib/eks-api";
import { associateAccessPolicy, describeAccessEntry } from "@/lib/eks-store";
import { EKS_ACCESS_POLICIES, type EksAccessScope } from "@/lib/eks-types";
type Context = { params: Promise<{ name: string; principal: string }> };
export async function GET(req: Request, ctx: Context) {
  const c = await eksContext(req); if (isResponse(c)) return c;
  return eksRespond("eks-policy-list", async () => { const p = await ctx.params; return { associatedAccessPolicies: describeAccessEntry(c.account, c.region, p.name, p.principal).associatedAccessPolicies, accessPolicies: EKS_ACCESS_POLICIES }; });
}
export async function POST(req: Request, ctx: Context) {
  const c = await eksContext(req); if (isResponse(c)) return c;
  return eksRespond("eks-policy-associate", async () => { const p = await ctx.params; const b = await readBody<{ policyArn: string; accessScope: EksAccessScope }>(req); return { associatedAccessPolicy: await associateAccessPolicy(c.account, c.region, p.name, p.principal, b.policyArn, b.accessScope) }; });
}
export async function DELETE(req: Request, ctx: Context) {
  const c = await eksContext(req); if (isResponse(c)) return c;
  return eksRespond("eks-policy-delete", async () => { const p = await ctx.params; await associateAccessPolicy(c.account, c.region, p.name, p.principal, new URL(req.url).searchParams.get("policyArn") ?? "", null); return { ok: true }; });
}
