import { notFound } from "next/navigation";
import { DbDetail } from "@/components/rds/DbDetail";
import { Breadcrumbs } from "@/components/vpc/ui";
import { syncInstances } from "@/lib/rds";
import { RDS_SIMULATED, agent } from "@/lib/rds-agent";
import { dbDetail, dbRow } from "@/lib/rds-views";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Database" };

export default async function DatabasePage({ params }: PageProps<"/console/rds/databases/[id]">) {
  const { id } = await params;
  const account = await requireAccount();
  const r = (await syncInstances(account, parentRegion(account.region))).find((x) => x.id === id);
  if (!r) notFound();
  const latest = RDS_SIMULATED ? {} : await agent.latestMetrics().catch(() => ({}));
  const cpu = (latest as Record<string, { cpu: number } | null>)[r.id]?.cpu ?? null;
  return (
    <div>
      <Breadcrumbs items={[{ label: "RDS", href: "/console/rds" }, { label: "Databases", href: "/console/rds/databases" }, { label: r.name }]} />
      <DbDetail data={{ row: dbRow(account.id, r, cpu), ...(await dbDetail(account.id, r)) }} />
    </div>
  );
}
