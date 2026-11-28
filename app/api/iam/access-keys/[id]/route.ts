import { accessKeyErrorResponse, deleteAccessKey, setAccessKeyStatus } from "@/lib/access-keys";
import { getAccount } from "@/lib/session";

export const runtime = "nodejs";

/** Activate or deactivate: body { status: "Active" | "Inactive" }. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/iam/access-keys/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const { id } = await ctx.params;
    const body = (await req.json().catch(() => ({}))) as { status?: unknown };
    return Response.json(setAccessKeyStatus(account.id, id, body.status as "Active"));
  } catch (e) {
    return accessKeyErrorResponse(e);
  }
}

export async function DELETE(_req: Request, ctx: RouteContext<"/api/iam/access-keys/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const { id } = await ctx.params;
    deleteAccessKey(account.id, id);
    return Response.json({ ok: true });
  } catch (e) {
    return accessKeyErrorResponse(e);
  }
}
