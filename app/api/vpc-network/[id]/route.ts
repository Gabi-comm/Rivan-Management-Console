import { deleteSnapshot, restoreSnapshot } from "@/lib/rds";
import { AgentError } from "@/lib/rds-agent";
import { getAccount } from "@/lib/session";
import { deleteNetworkResource, runNetworkAction } from "@/lib/vpc-network";
import { VpcInputError, getResource } from "@/lib/vpc-store";
import { runtimeRefreshRegion } from "@/lib/ec2-runtime";

/**
 * Resources whose changes reach running instances: security groups and Elastic IPs (published
 * ports and rules), network ACLs, gateways and endpoints (route targets), prefix lists (rules).
 */
const AFFECTS_INSTANCES = [
  "sg", "eip", "nacl", "igw", "nat", "endpoint", "prefix-list", "pcx",
  // Routers and firewalls: peering, transit gateways and Network Firewall carry traffic.
  "tgw", "tgw-attachment", "tgw-route-table", "firewall", "firewall-policy", "nfw-rule-group", "vpc-endpoint-association",
];
const affectsInstances = (accountUuid: string, id: string) => {
  const r = getResource(accountUuid, id);
  return r && AFFECTS_INSTANCES.includes(r.type) ? r.region : null;
};

function errorResponse(err: unknown, what: string) {
  if (err instanceof VpcInputError) {
    const status = err.errors.resource ? 404 : 400;
    return Response.json({ error: Object.values(err.errors)[0], errors: err.errors }, { status });
  }
  if (err instanceof AgentError) return Response.json({ error: err.message }, { status: 502 });
  console.error(`[${what}]`, err);
  return Response.json({ error: "Something went wrong. Try again." }, { status: 500 });
}

const isSnapshot = (accountUuid: string, id: string) => (getResource(accountUuid, id)?.type as string) === "rds-snapshot";

/** Run one of the resource's Actions-menu items: { action, values }. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/vpc-network/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => null)) as { action?: unknown; values?: unknown } | null;
  if (!body || typeof body.action !== "string") return Response.json({ error: "Invalid request." }, { status: 400 });
  const values = body.values && typeof body.values === "object" ? (body.values as Record<string, unknown>) : {};
  try {
    if (body.action === "restore" && isSnapshot(account.id, id)) {
      const r = await restoreSnapshot(account, id, {
        identifier: String(values.identifier ?? ""),
        engine: "",
        instanceClass: String(values.instanceClass ?? "db.t3.micro"),
        password: String(values.password ?? ""),
        subnetGroupId: String(values.subnetGroupId ?? ""),
        public: values.public === true,
      });
      return Response.json({ ok: true, message: `Restoring to new DB instance (${r.id}).` });
    }
    const message = await runNetworkAction(account, id, body.action, values);
    const region = affectsInstances(account.id, id);
    if (region) await runtimeRefreshRegion(account, region);
    return Response.json({ ok: true, message: message ?? null });
  } catch (err) {
    return errorResponse(err, "network-action");
  }
}

/** Delete the resource (release, for an Elastic IP). */
export async function DELETE(_req: Request, ctx: RouteContext<"/api/vpc-network/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  try {
    const region = affectsInstances(account.id, id);
    if (isSnapshot(account.id, id)) await deleteSnapshot(account, id);
    else deleteNetworkResource(account.id, id);
    if (region) await runtimeRefreshRegion(account, region);
    return Response.json({ ok: true });
  } catch (err) {
    return errorResponse(err, "delete-network-resource");
  }
}
