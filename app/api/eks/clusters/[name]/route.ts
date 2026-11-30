import { eksContext, eksRespond, isResponse, readBody } from "@/lib/eks-api";
import { deleteCluster, describeCluster, getAvailability, getLimits, updateCluster } from "@/lib/eks-store";
import type { EksUpdateClusterInput } from "@/lib/eks-types";

export async function GET(req: Request, route: RouteContext<"/api/eks/clusters/[name]">) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const { name } = await route.params;
  return eksRespond("eks-describe", async () => ({
    ...(await describeCluster(ctx.account, ctx.region, name, ctx.view)),
    availability: await getAvailability(),
    limits: getLimits(ctx.account.id),
  }));
}

export async function PATCH(req: Request, route: RouteContext<"/api/eks/clusters/[name]">) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const { name } = await route.params;
  const input = await readBody<EksUpdateClusterInput>(req);
  return eksRespond("eks-update", () => updateCluster(ctx.account, ctx.region, name, input, ctx.view));
}

export async function DELETE(req: Request, route: RouteContext<"/api/eks/clusters/[name]">) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const { name } = await route.params;
  return eksRespond("eks-delete", async () => {
    await deleteCluster(ctx.account, ctx.region, name);
    return { ok: true };
  });
}
