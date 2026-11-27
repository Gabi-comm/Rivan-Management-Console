import { readJson, respond } from "@/lib/api-helpers";
import { updateRouteTable, type RouteTableOp } from "@/lib/route-table-store";
import { getAccount } from "@/lib/session";

/** Route table edits: tags, routes, subnet associations, set main, edge association. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/vpc/route-tables/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = await readJson<RouteTableOp>(req);
  if (!body || typeof body.op !== "string") return Response.json({ error: "Invalid request." }, { status: 400 });
  return respond("update-route-table", () => updateRouteTable(account.id, id, body));
}
