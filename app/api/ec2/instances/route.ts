import { getAccount } from "@/lib/session";
import { changeInstanceState, launchInstances } from "@/lib/ec2-store";
import type { LaunchInput } from "@/lib/ec2-plan";
import type { InstanceStateAction } from "@/lib/ec2-types";
import { parentRegion } from "@/lib/vpc-plan";
import { ec2Error, readBody } from "../response";

export async function POST(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const body = await readBody(req);
  if (!body) return Response.json({ error: "Invalid request." }, { status: 400 });
  try { return Response.json(launchInstances(account, parentRegion(account.region), body as unknown as LaunchInput)); }
  catch (err) { return ec2Error(err); }
}

export async function PATCH(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const body = await readBody(req);
  if (!body) return Response.json({ error: "Invalid request." }, { status: 400 });
  try { changeInstanceState(account, body.ids as string[], body.action as InstanceStateAction); return Response.json({ ok: true }); }
  catch (err) { return ec2Error(err); }
}
