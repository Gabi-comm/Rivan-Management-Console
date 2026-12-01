import { body, entityPatch, iamRoute } from "@/lib/iam-api";
import * as iam from "@/lib/iam-store";

export const runtime = "nodejs";

type Ctx = RouteContext<"/api/iam/roles/[name]">;

export async function GET(_req: Request, ctx: Ctx) {
  const { name } = await ctx.params;
  return iamRoute((a) => ({
    role: iam.getRole(a, name),
  }));
}

export async function PATCH(req: Request, ctx: Ctx) {
  const { name } = await ctx.params;
  return iamRoute(async (a) => entityPatch(a, "role", name, await body(req)));
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const { name } = await ctx.params;
  return iamRoute((a) => iam.deleteRole(a, name));
}
