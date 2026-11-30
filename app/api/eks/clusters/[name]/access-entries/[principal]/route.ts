import { eksContext, eksRespond, isResponse } from "@/lib/eks-api";
import { deleteAccessEntry, describeAccessEntry } from "@/lib/eks-store";
type Context = { params: Promise<{ name: string; principal: string }> };
export async function GET(req: Request, ctx: Context) {
  const c = await eksContext(req); if (isResponse(c)) return c;
  return eksRespond("eks-access-describe", async () => { const p = await ctx.params; return { accessEntry: describeAccessEntry(c.account, c.region, p.name, p.principal) }; });
}
export async function DELETE(req: Request, ctx: Context) {
  const c = await eksContext(req); if (isResponse(c)) return c;
  return eksRespond("eks-access-delete", async () => { const p = await ctx.params; await deleteAccessEntry(c.account, c.region, p.name, p.principal); return { ok: true }; });
}
