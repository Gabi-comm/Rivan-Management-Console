import { NETWORK_TYPES, type NetworkType } from "@/lib/network-specs";
import { createSnapshot } from "@/lib/rds";
import { AgentError } from "@/lib/rds-agent";
import { getAccount } from "@/lib/session";
import { createNetworkResource } from "@/lib/vpc-network";
import { parentRegion } from "@/lib/vpc-plan";
import { VpcInputError } from "@/lib/vpc-store";
import { runtimeRefreshRegion } from "@/lib/ec2-runtime";

/** Create any resource from the spec-driven list pages (VPC and RDS): { type, values }. */
export async function POST(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { type?: string; values?: unknown } | null;
  if (!body || !NETWORK_TYPES.includes(body.type as NetworkType)) {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  const values = body.values && typeof body.values === "object" ? (body.values as Record<string, unknown>) : {};
  const region = parentRegion(account.region);
  try {
    if (body.type === "rds-snapshot") {
      return Response.json(await createSnapshot(account, region, String(values.instanceId ?? ""), String(values.name ?? ""), "manual"));
    }
    const created = createNetworkResource(account, region, body.type as NetworkType, values);
    // A gateway endpoint adds routes to the chosen route tables; transit gateway attachments
    // and firewall endpoints change what the routers and firewalls carry.
    if (["endpoint", "tgw-attachment", "vpc-endpoint-association", "firewall"].includes(String(body.type))) await runtimeRefreshRegion(account, region);
    return Response.json(created);
  } catch (err) {
    if (err instanceof VpcInputError) {
      return Response.json({ error: Object.values(err.errors)[0], errors: err.errors }, { status: 400 });
    }
    if (err instanceof AgentError) return Response.json({ error: err.message }, { status: 502 });
    console.error("[create-network-resource]", err);
    return Response.json({ error: "Couldn't create the resource." }, { status: 500 });
  }
}
