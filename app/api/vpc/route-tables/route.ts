import { readJson, respond } from "@/lib/api-helpers";
import { refreshAfterVpcChange } from "@/lib/ec2-runtime";
import { getResource } from "@/lib/vpc-store";
import { createRouteTable, deleteRouteTables } from "@/lib/route-table-store";
import { getAccount } from "@/lib/session";
import type { Tag } from "@/lib/vpc-plan";

/** Create a route table: { vpcId, tags } (a Name tag sets its name). */
export async function POST(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const body = await readJson<{ vpcId?: string; tags?: Tag[] }>(req);
  if (!body) return Response.json({ error: "Invalid request." }, { status: 400 });
  return respond("create-route-table", () => ({ id: createRouteTable(account, String(body.vpcId ?? ""), body.tags ?? []) }));
}

/** Delete route tables: { ids: [...] } */
export async function DELETE(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const body = await readJson<{ ids?: string[] }>(req);
  const ids = Array.isArray(body?.ids) ? body.ids.map(String) : [];
  if (!ids.length) return Response.json({ error: "Choose route tables to delete." }, { status: 400 });
  const region = getResource(account.id, ids[0])?.region;
  return refreshAfterVpcChange(account, region, respond("delete-route-tables", () => deleteRouteTables(account.id, ids)));
}
