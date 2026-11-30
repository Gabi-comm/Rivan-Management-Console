import { notFound } from "next/navigation";
import { ModifyDatabaseForm } from "@/components/rds/ModifyDatabaseForm";
import { Breadcrumbs } from "@/components/vpc/ui";
import { list } from "@/lib/rds";
import { requireAccount } from "@/lib/session";
import { getResource } from "@/lib/vpc-store";

export const metadata = { title: "Modify database" };

export default async function ModifyPage({ params }: PageProps<"/console/rds/databases/[id]/modify">) {
  const { id } = await params;
  const account = await requireAccount();
  const r = getResource(account.id, id);
  if (!r || (r.type as string) !== "rds-instance") notFound();
  const d = r.data;
  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "RDS", href: "/console/rds" },
          { label: "Databases", href: "/console/rds/databases" },
          { label: r.name, href: `/console/rds/databases/${r.id}` },
          { label: "Modify" },
        ]}
      />
      <ModifyDatabaseForm
        data={{
          id: r.id,
          identifier: r.name,
          state: r.state,
          instanceClass: String(d.instanceClass),
          storageGb: Number(d.storageGb),
          public: !!d.public,
          backupRetention: Number(d.backupRetention ?? 0),
          paramGroupId: String(d.paramGroupId ?? ""),
          deletionProtection: !!d.deletionProtection,
          securityGroupIds: (d.securityGroupIds as string[]) ?? [],
          family: String(d.family),
          paramGroups: list(account.id, r.region, "rds-param-group").filter((p) => p.data.family === d.family).map((p) => ({ id: p.id, label: p.name })),
          securityGroups: list(account.id, r.region, "sg").filter((g) => g.vpcId === r.vpcId).map((g) => ({ id: g.id, label: `${g.id} | ${String(g.data.groupName ?? g.name)}` })),
        }}
      />
    </div>
  );
}
