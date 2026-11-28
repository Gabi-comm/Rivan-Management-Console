import { AutomatedBackups, type BackupRow } from "@/components/rds/AutomatedBackups";
import { Breadcrumbs } from "@/components/vpc/ui";
import { engineLabel, list, syncInstances } from "@/lib/rds";
import { when } from "@/lib/rds-views";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Automated backups" };

export default async function AutomatedBackupsPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const instances = await syncInstances(account, region);
  const system = list(account.id, region, "rds-snapshot").filter((s) => s.data.kind === "system").sort((a, b) => a.createdAt - b.createdAt);

  const current: BackupRow[] = instances
    .filter((r) => Number(r.data.backupRetention ?? 0) > 0)
    .map((r) => {
      const snaps = system.filter((s) => s.data.instanceId === r.id);
      return {
        instanceId: r.id, instance: r.name, engine: engineLabel(r), zone: String(r.data.az), retention: Number(r.data.backupRetention),
        earliest: snaps[0] ? when(snaps[0].createdAt) : "First backup runs within a day",
        latest: snaps.at(-1) ? when(snaps.at(-1)!.createdAt) : "–",
        retained: false, count: snaps.length,
      };
    });
  const live = new Set(instances.map((r) => r.id));
  const retainedIds = [...new Set(system.filter((s) => s.data.retained && !live.has(String(s.data.instanceId))).map((s) => String(s.data.instanceId)))];
  const retained: BackupRow[] = retainedIds.map((id) => {
    const snaps = system.filter((s) => s.data.instanceId === id);
    return {
      instanceId: id, instance: String(snaps[0].data.instanceName), engine: `${String(snaps[0].data.engine)} ${String(snaps[0].data.engineVersion)}`,
      zone: region, retention: 0, earliest: when(snaps[0].createdAt), latest: when(snaps.at(-1)!.createdAt), retained: true, count: snaps.length,
    };
  });
  const subnetGroups = list(account.id, region, "rds-subnet-group").map((g) => ({ id: g.id, label: `${g.name} (${String(g.vpcId)})` }));
  return (
    <div>
      <Breadcrumbs items={[{ label: "RDS", href: "/console/rds" }, { label: "Automated backups" }]} />
      <AutomatedBackups current={current} retained={retained} subnetGroups={subnetGroups} />
    </div>
  );
}
