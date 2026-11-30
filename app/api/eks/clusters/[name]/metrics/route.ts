import { eksContext, eksRespond, isResponse } from "@/lib/eks-api";
import { getMetrics } from "@/lib/eks-store";

export async function GET(req: Request, route: RouteContext<"/api/eks/clusters/[name]/metrics">) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const { name } = await route.params;
  const minutes = Number(new URL(req.url).searchParams.get("minutes")) || 180;
  return eksRespond("eks-metrics", () => getMetrics(ctx.account, ctx.region, name, minutes));
}
