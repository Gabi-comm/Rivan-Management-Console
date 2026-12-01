import { body, entityPatch, iamRoute } from "@/lib/iam-api";
import * as iam from "@/lib/iam-store";

export const runtime = "nodejs";

type Ctx = RouteContext<"/api/iam/groups/[name]">;

export async function GET(_req: Request, ctx: Ctx) {
  const { name } = await ctx.params;
  return iamRoute((a) => ({
    group: iam.getGroup(a, name),
  }));
}

export async function PATCH(req: Request, ctx: Ctx) {
  const { name } = await ctx.params;
  return iamRoute(async (a) => entityPatch(a, "group", name, await body(req)));
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const { name } = await ctx.params;
  return iamRoute((a) => iam.deleteGroup(a, name));
}
