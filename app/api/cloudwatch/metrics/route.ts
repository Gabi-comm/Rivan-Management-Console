import { list } from "@/lib/rds";
import { RDS_SIMULATED, agent, type MetricPoint } from "@/lib/rds-agent";
import { getAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

/**
 * DB instance metrics for the console's charts: ?id=<db id>&minutes=180 for one instance,
 * or just ?minutes=… for every instance in the Region.
 */
export async function GET(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const minutes = Math.min(1440, Math.max(5, Number(url.searchParams.get("minutes")) || 180));
  const only = url.searchParams.get("id");
  const instances = list(account.id, parentRegion(account.region), "rds-instance").filter((r) => !only || r.id === only);
  const out: Record<string, MetricPoint[]> = {};
  if (!RDS_SIMULATED) {
    await Promise.all(
      instances.map(async (r) => {
        out[r.id] = r.data.simulated ? [] : await agent.metrics(r.id, minutes).catch(() => []);
      }),
    );
  }
  return Response.json({ simulated: RDS_SIMULATED, metrics: out });
}
