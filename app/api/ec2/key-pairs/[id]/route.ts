import { getAccount } from "@/lib/session";
import { deleteKeyPair } from "@/lib/ec2-store";
import { ec2Error } from "../../response";

export async function DELETE(_req: Request, ctx: RouteContext<"/api/ec2/key-pairs/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  try { deleteKeyPair(account.id, id); return Response.json({ ok: true }); }
  catch (err) { return ec2Error(err); }
}
