import { getAccount } from "@/lib/session";
import { changeInstanceState, getInstanceView, launchInstances } from "@/lib/ec2-store";
import { runtimeLaunch, runtimeState } from "@/lib/ec2-runtime";
import type { LaunchInput } from "@/lib/ec2-plan";
import type { InstanceStateAction } from "@/lib/ec2-types";
import { parentRegion } from "@/lib/vpc-plan";
import { ec2Error, readBody } from "../response";

export async function POST(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const body = await readBody(req);
  if (!body) return Response.json({ error: "Invalid request." }, { status: 400 });
  try {
    const result = launchInstances(account, parentRegion(account.region), body as unknown as LaunchInput);
    await runtimeLaunch(account, result.instanceIds);
    return Response.json(result);
  }
  catch (err) { return ec2Error(err); }
}

export async function PATCH(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const body = await readBody(req);
  if (!body) return Response.json({ error: "Invalid request." }, { status: 400 });
  try {
    const ids = Array.isArray(body.ids) ? (body.ids as unknown[]).filter((id): id is string => typeof id === "string") : [];
    const before = ids.map((id) => getInstanceView(account, id)).filter((v) => v !== null);
    changeInstanceState(account, body.ids as string[], body.action as InstanceStateAction);
    await runtimeState(account, before, body.action as InstanceStateAction);
    return Response.json({ ok: true });
  }
  catch (err) { return ec2Error(err); }
}
