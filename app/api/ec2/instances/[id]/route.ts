import { getAccount } from "@/lib/session";
import { getInstanceView, updateInstance } from "@/lib/ec2-store";
import { runtimeRefresh, runtimeStatus } from "@/lib/ec2-runtime";
import type { InstanceOp } from "@/lib/ec2-types";
import { ec2Error, readBody } from "../../response";

export async function PATCH(req: Request, ctx: RouteContext<"/api/ec2/instances/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = await readBody(req);
  if (!body) return Response.json({ error: "Invalid request." }, { status: 400 });
  try {
    updateInstance(account, id, body as unknown as InstanceOp);
    await runtimeRefresh(account, [id]);
    return Response.json({ ok: true });
  }
  catch (err) { return ec2Error(err); }
}

/** How to reach the instance: container state and published ports, or simulated. */
export async function GET(_req: Request, ctx: RouteContext<"/api/ec2/instances/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const view = getInstanceView(account, id);
  if (!view) return Response.json({ error: "Instance not found." }, { status: 404 });
  return Response.json({ instance: view, runtime: await runtimeStatus(account, view) }, { headers: { "Cache-Control": "no-store" } });
}
