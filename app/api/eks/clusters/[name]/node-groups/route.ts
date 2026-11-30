import { eksContext, eksRespond, isResponse, readBody } from "@/lib/eks-api";
import { createNodeGroup, getLimits, listNodeGroups } from "@/lib/eks-store";
import type { EksCreateNodeGroupInput } from "@/lib/eks-types";

export async function GET(req: Request, route: RouteContext<"/api/eks/clusters/[name]/node-groups">) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const { name } = await route.params;
  return eksRespond("eks-ng-list", async () => ({
    nodeGroups: await listNodeGroups(ctx.account, ctx.region, name),
    limits: getLimits(ctx.account.id),
  }));
}

export async function POST(req: Request, route: RouteContext<"/api/eks/clusters/[name]/node-groups">) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const { name } = await route.params;
  const input = await readBody<EksCreateNodeGroupInput>(req);
  return eksRespond("eks-ng-create", () => createNodeGroup(ctx.account, ctx.region, name, input));
}
