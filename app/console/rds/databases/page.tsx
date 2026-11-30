import { DatabaseList, type DbRow } from "@/components/rds/DatabaseList";
import { Breadcrumbs } from "@/components/vpc/ui";
import { engineLabel, recommendationsFor, syncInstances } from "@/lib/rds";
import { RDS_SIMULATED, agent } from "@/lib/rds-agent";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Databases" };

export default async function DatabasesPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const instances = await syncInstances(account, region);
  const metrics = RDS_SIMULATED ? {} : await agent.latestMetrics().catch(() => ({}));
  const recs = recommendationsFor(account.id, region);
  const rows: DbRow[] = instances.map((r) => ({
    id: r.id,
    identifier: r.name,
    state: r.state,
    engine: engineLabel(r),
    az: String(r.data.az ?? region),
    region,
    size: String(r.data.instanceClass),
    recommendations: recs.filter((x) => x.id === r.id).length,
    cpu: (metrics as Record<string, { cpu: number } | null>)[r.id]?.cpu ?? null,
    vpcId: r.vpcId,
    deletionProtection: !!r.data.deletionProtection,
    backupRetention: Number(r.data.backupRetention ?? 0),
  }));
  return (
    <div>
      <Breadcrumbs items={[{ label: "RDS", href: "/console/rds" }, { label: "Databases" }]} />
      <DatabaseList rows={rows} simulated={RDS_SIMULATED} />
    </div>
  );
}
