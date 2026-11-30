import { eksContext, eksRespond, isResponse } from "@/lib/eks-api";
import { getCatalog } from "@/lib/eks-store";

export async function GET(req: Request) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  return eksRespond("eks-catalog", () => getCatalog(ctx.account, ctx.region));
}
