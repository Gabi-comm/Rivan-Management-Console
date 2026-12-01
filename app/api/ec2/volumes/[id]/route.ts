import { getAccount } from "@/lib/session";
import { deleteVolume } from "@/lib/ec2-store";
import { runtimeDeleteVolume } from "@/lib/ec2-runtime";
import { ec2Error } from "../../response";

export async function DELETE(_req: Request, ctx: RouteContext<"/api/ec2/volumes/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  try { deleteVolume(account.id, id); await runtimeDeleteVolume(id); return Response.json({ ok: true }); }
  catch (err) { return ec2Error(err); }
}
