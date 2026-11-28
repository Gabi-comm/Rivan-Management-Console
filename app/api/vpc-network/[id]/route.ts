import { getAccount } from "@/lib/session";
import { deleteNetworkResource, runNetworkAction } from "@/lib/vpc-network";
import { VpcInputError } from "@/lib/vpc-store";

function errorResponse(err: unknown, what: string) {
  if (err instanceof VpcInputError) {
    const status = err.errors.resource ? 404 : 400;
    return Response.json({ error: Object.values(err.errors)[0], errors: err.errors }, { status });
  }
  console.error(`[${what}]`, err);
  return Response.json({ error: "Something went wrong. Try again." }, { status: 500 });
}

/** Run one of the resource's Actions-menu items: { action, values }. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/vpc-network/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => null)) as { action?: unknown; values?: unknown } | null;
  if (!body || typeof body.action !== "string") return Response.json({ error: "Invalid request." }, { status: 400 });
  const values = body.values && typeof body.values === "object" ? (body.values as Record<string, unknown>) : {};
  try {
    const message = await runNetworkAction(account, id, body.action, values);
    return Response.json({ ok: true, message: message ?? null });
  } catch (err) {
    return errorResponse(err, "network-action");
  }
}

/** Delete the resource (release, for an Elastic IP). */
export async function DELETE(_req: Request, ctx: RouteContext<"/api/vpc-network/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  try {
    deleteNetworkResource(account.id, id);
    return Response.json({ ok: true });
  } catch (err) {
    return errorResponse(err, "delete-network-resource");
  }
}
