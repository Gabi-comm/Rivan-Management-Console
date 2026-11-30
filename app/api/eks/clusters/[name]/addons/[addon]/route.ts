import { eksContext, eksRespond, isResponse } from "@/lib/eks-api";
import { removeAddon } from "@/lib/eks-store";

export async function DELETE(req: Request, route: RouteContext<"/api/eks/clusters/[name]/addons/[addon]">) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const { name, addon } = await route.params;
  return eksRespond("eks-addon-remove", () => removeAddon(ctx.account, ctx.region, name, addon));
}
