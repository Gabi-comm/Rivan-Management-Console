import { eksContext, eksRespond, isResponse, readBody } from "@/lib/eks-api";
import { createCluster, getAvailability, getLimits, listClusters } from "@/lib/eks-store";
import type { EksCreateClusterInput } from "@/lib/eks-types";

export async function GET(req: Request) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  return eksRespond("eks-list", async () => ({
    clusters: await listClusters(ctx.account, ctx.region, ctx.view),
    availability: await getAvailability(),
    limits: getLimits(ctx.account.id),
  }));
}

export async function POST(req: Request) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const input = await readBody<EksCreateClusterInput>(req);
  return eksRespond("eks-create", async () => ({ cluster: await createCluster(ctx.account, ctx.region, input, ctx.view) }));
}
