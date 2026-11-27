import { readJson, respond } from "@/lib/api-helpers";
import { getAccount } from "@/lib/session";
import { createSubnets, deleteSubnets, type NewSubnet } from "@/lib/subnet-store";

/** Create one or more subnets in a VPC. */
export async function POST(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const body = await readJson<{ vpcId?: string; subnets?: NewSubnet[] }>(req);
  if (!body) return Response.json({ error: "Invalid request." }, { status: 400 });
  return respond("create-subnets", () => ({ ids: createSubnets(account, String(body.vpcId ?? ""), body.subnets ?? []) }));
}

/** Delete subnets: { ids: [...] } */
export async function DELETE(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const body = await readJson<{ ids?: string[] }>(req);
  const ids = Array.isArray(body?.ids) ? body.ids.map(String) : [];
  if (!ids.length) return Response.json({ error: "Choose subnets to delete." }, { status: 400 });
  return respond("delete-subnets", () => deleteSubnets(account.id, ids));
}
