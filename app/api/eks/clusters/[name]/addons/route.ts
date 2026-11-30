import { eksContext, eksRespond, isResponse, readBody } from "@/lib/eks-api";
import { installAddon, listAddons } from "@/lib/eks-store";

export async function GET(req: Request, route: RouteContext<"/api/eks/clusters/[name]/addons">) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const { name } = await route.params;
  return eksRespond("eks-addons", () => listAddons(ctx.account, ctx.region, name));
}

export async function POST(req: Request, route: RouteContext<"/api/eks/clusters/[name]/addons">) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const { name } = await route.params;
  const body = await readBody<{ name?: string }>(req);
  return eksRespond("eks-addon-install", () => installAddon(ctx.account, ctx.region, name, String(body.name ?? "")));
}
