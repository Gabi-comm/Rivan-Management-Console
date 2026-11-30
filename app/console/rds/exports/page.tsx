import { ExportsManager, type SnapshotOption } from "@/components/rds/ExportsManager";
import { RdsPage } from "@/components/rds/RdsStaticPages";
import { engineLabel, list } from "@/lib/rds";
import { listExportTasks } from "@/lib/rds-exports";
import { bucketNamesForAccount } from "@/lib/s3-store";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Exports in Amazon S3" };

export default async function ExportsPage({ searchParams }: PageProps<"/console/rds/exports">) {
  const sp = await searchParams;
  const initialSnapshotId = typeof sp.snapshot === "string" ? sp.snapshot : undefined;

  const account = await requireAccount();
  const region = parentRegion(account.region);
  const exports = listExportTasks(account, region);
  const snapshots: SnapshotOption[] = list(account.id, region, "rds-snapshot").map((s) => ({
    id: s.id,
    name: s.name,
    engine: engineLabel(s),
    state: s.state,
    kind: s.data.kind === "system" ? "System" : "Manual",
  }));
  const buckets = bucketNamesForAccount(account);

  return (
    <RdsPage crumb="Exports in Amazon S3">
      <ExportsManager
        exports={exports}
        snapshots={snapshots}
        buckets={buckets}
        region={region}
        initialSnapshotId={initialSnapshotId}
      />
    </RdsPage>
  );
}
