import { eksContext, eksRespond, isResponse, readBody } from "@/lib/eks-api";
import { createAccessEntry, listAccessEntries } from "@/lib/eks-store";
import type { EksCreateAccessEntryInput } from "@/lib/eks-types";
type Context = { params: Promise<{ name: string }> };
export async function GET(req: Request, ctx: Context) {
  const c = await eksContext(req); if (isResponse(c)) return c;
  return eksRespond("eks-access-list", async () => ({ accessEntries: listAccessEntries(c.account, c.region, (await ctx.params).name) }));
}
export async function POST(req: Request, ctx: Context) {
  const c = await eksContext(req); if (isResponse(c)) return c;
  return eksRespond("eks-access-create", async () => ({ accessEntry: await createAccessEntry(c.account, c.region, (await ctx.params).name, await readBody<EksCreateAccessEntryInput>(req)) }));
}
