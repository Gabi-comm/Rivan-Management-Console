import { getAccount } from "@/lib/session";
import { updateInstance } from "@/lib/ec2-store";
import type { InstanceOp } from "@/lib/ec2-types";
import { ec2Error, readBody } from "../../response";

export async function PATCH(req: Request, ctx: RouteContext<"/api/ec2/instances/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = await readBody(req);
  if (!body) return Response.json({ error: "Invalid request." }, { status: 400 });
  try { updateInstance(account, id, body as unknown as InstanceOp); return Response.json({ ok: true }); }
  catch (err) { return ec2Error(err); }
}
