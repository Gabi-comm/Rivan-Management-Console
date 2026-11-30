import { engineLabel, list } from "@/lib/rds";
import type { InsightInstance } from "@/lib/cloudwatch";
import { RDS_SIMULATED, agent, type MetricPoint } from "@/lib/rds-agent";
import { getAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";


/** Built-in alarm: CPU above 80% or memory above 90% for the last 5 samples, or a failed instance. */
function alarmOf(state: string, points: MetricPoint[]): Pick<InsightInstance, "alarm" | "alarmReason"> {
  if (state === "failed" || state === "incompatible-parameters") return { alarm: "ALARM", alarmReason: `Instance is ${state}.` };
  const last = points.slice(-5);
  if (last.length < 3) return { alarm: "INSUFFICIENT_DATA", alarmReason: "Not enough data points yet." };
  const cpu = last.reduce((s, p) => s + p.cpu, 0) / last.length;
  const mem = last.reduce((s, p) => s + p.memPct, 0) / last.length;
  if (cpu > 80) return { alarm: "ALARM", alarmReason: `CPU averaged ${cpu.toFixed(0)}% over the last ${last.length} minutes (threshold 80%).` };
  if (mem > 90) return { alarm: "ALARM", alarmReason: `Memory averaged ${mem.toFixed(0)}% (threshold 90%).` };
  return { alarm: "OK", alarmReason: "CPU and memory are under their thresholds." };
}

/**
 * DB instance metrics for the console's charts: ?id=<db id>&minutes=180 for one instance,
 * or just ?minutes=… for every instance in the Region.
 */
export async function GET(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const minutes = Math.min(10080, Math.max(5, Number(url.searchParams.get("minutes")) || 180));
  const only = url.searchParams.get("id");
  const rows = list(account.id, parentRegion(account.region), "rds-instance").filter((r) => !only || r.id === only);
  const metrics: Record<string, MetricPoint[]> = {};
  await Promise.all(
    rows.map(async (r) => {
      metrics[r.id] = RDS_SIMULATED || r.data.simulated ? [] : await agent.metrics(r.id, Math.min(minutes, 1440)).catch(() => []);
    }),
  );
  const instances: InsightInstance[] = rows.map((r) => {
    const pts = metrics[r.id] ?? [];
    return {
      id: r.id,
      identifier: r.name,
      engine: String(r.data.engine),
      engineLabel: engineLabel(r),
      engineVersion: String(r.data.engineVersion),
      instanceClass: String(r.data.instanceClass),
      role: "Instance",
      state: r.state,
      simulated: RDS_SIMULATED || !!r.data.simulated,
      load: pts.at(-1)?.cpu ?? null,
      ...alarmOf(r.state, pts),
    };
  });
  return Response.json({ simulated: RDS_SIMULATED, instances, metrics });
}
