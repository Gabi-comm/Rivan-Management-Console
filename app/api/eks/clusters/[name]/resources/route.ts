import { eksContext, eksRespond, isResponse } from "@/lib/eks-api";
import { getResources } from "@/lib/eks-store";

export async function GET(req: Request, route: RouteContext<"/api/eks/clusters/[name]/resources">) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const { name } = await route.params;
  return eksRespond("eks-resources", () => getResources(ctx.account, ctx.region, name));
}
