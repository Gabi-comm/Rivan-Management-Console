import { readJson, respond } from "@/lib/api-helpers";
import { refreshAfterVpcChange } from "@/lib/ec2-runtime";
import { getResource } from "@/lib/vpc-store";
import { getAccount } from "@/lib/session";
import { updateSubnet, type SubnetOp } from "@/lib/subnet-store";

/** Subnet edits: tags, settings, route table, network ACL, flow logs, reservations, sharing. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/vpc/subnets/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = await readJson<SubnetOp>(req);
  if (!body || typeof body.op !== "string") return Response.json({ error: "Invalid request." }, { status: 400 });
  const region = getResource(account.id, id)?.region;
  return refreshAfterVpcChange(account, region, respond("update-subnet", () => updateSubnet(account.id, id, body)));
}
