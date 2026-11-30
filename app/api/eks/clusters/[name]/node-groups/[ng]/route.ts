import { eksContext, eksRespond, isResponse, readBody } from "@/lib/eks-api";
import { deleteNodeGroup, describeNodeGroup, updateNodeGroup } from "@/lib/eks-store";
import type { EksUpdateNodeGroupInput } from "@/lib/eks-types";

type Route = RouteContext<"/api/eks/clusters/[name]/node-groups/[ng]">;

export async function GET(req: Request, route: Route) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const { name, ng } = await route.params;
  return eksRespond("eks-ng-describe", async () => ({ nodeGroup: await describeNodeGroup(ctx.account, ctx.region, name, ng) }));
}

export async function PATCH(req: Request, route: Route) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const { name, ng } = await route.params;
  const input = await readBody<EksUpdateNodeGroupInput>(req);
  return eksRespond("eks-ng-update", () => updateNodeGroup(ctx.account, ctx.region, name, ng, input));
}

export async function DELETE(req: Request, route: Route) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const { name, ng } = await route.params;
  return eksRespond("eks-ng-delete", async () => {
    await deleteNodeGroup(ctx.account, ctx.region, name, ng);
    return { ok: true };
  });
}
