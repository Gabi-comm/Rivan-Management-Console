import { getAccount } from "@/lib/session";
import { refreshAfterVpcChange } from "@/lib/ec2-runtime";
import { VpcInputError, deleteVpc, getResource, updateVpc, type VpcOp } from "@/lib/vpc-store";

/** Delete a VPC and everything inside it (subnets, route tables, gateways, endpoints…). */
export async function DELETE(_req: Request, ctx: RouteContext<"/api/vpc/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  try {
    if (!deleteVpc(account.id, id)) return Response.json({ error: "VPC not found." }, { status: 404 });
    return Response.json({ ok: true });
  } catch (err) {
    if (err instanceof VpcInputError) return Response.json({ error: Object.values(err.errors)[0] }, { status: 400 });
    console.error("[delete-vpc]", err);
    return Response.json({ error: "Couldn't delete the VPC." }, { status: 500 });
  }
}

/** Edit a VPC: tags, DNS settings, CIDRs, flow logs, internet monitor. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/vpc/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => null)) as VpcOp | null;
  if (!body || typeof body !== "object" || typeof body.op !== "string") {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  try {
    updateVpc(account.id, id, body);
    return refreshAfterVpcChange(account, getResource(account.id, id)?.region, Response.json({ ok: true }));
  } catch (err) {
    if (err instanceof VpcInputError) {
      const status = err.errors.vpc ? 404 : 400;
      return Response.json({ error: Object.values(err.errors)[0], errors: err.errors }, { status });
    }
    console.error("[update-vpc]", err);
    return Response.json({ error: "Couldn't update the VPC." }, { status: 500 });
  }
}
