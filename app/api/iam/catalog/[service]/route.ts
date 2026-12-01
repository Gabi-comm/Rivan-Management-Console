import { getService } from "@/lib/iam-catalog";
import { iamRoute } from "@/lib/iam-api";
import { IamError } from "@/lib/iam-store";

export const runtime = "nodejs";

/** Actions (with access level), resource types and condition keys of one service. */
export async function GET(_req: Request, ctx: RouteContext<"/api/iam/catalog/[service]">) {
  const { service } = await ctx.params;
  return iamRoute(() => {
    const s = getService(service);
    if (!s) throw new IamError(`Service ${service} was not found.`, 404, "NoSuchEntity");
    return { prefix: service, ...s };
  });
}
