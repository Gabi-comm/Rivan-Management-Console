import { body, entityPatch, iamRoute } from "@/lib/iam-api";
import * as iam from "@/lib/iam-store";

export const runtime = "nodejs";

type Ctx = RouteContext<"/api/iam/users/[name]">;

export async function GET(_req: Request, ctx: Ctx) {
  const { name } = await ctx.params;
  return iamRoute((a) => ({
    user: iam.getUser(a, name),
    keys: iam.userAccessKeys(a, name),
  }));
}

export async function PATCH(req: Request, ctx: Ctx) {
  const { name } = await ctx.params;
  return iamRoute(async (a) => entityPatch(a, "user", name, await body(req)));
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const { name } = await ctx.params;
  return iamRoute((a) => iam.deleteUser(a, name));
}
