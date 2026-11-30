import { CreateDatabaseForm, type CreateOptions } from "@/components/rds/CreateDatabaseForm";
import { Breadcrumbs } from "@/components/vpc/ui";
import { list } from "@/lib/rds";
import { requireAccount } from "@/lib/session";
import { getResource } from "@/lib/vpc-store";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Create database" };

export default async function CreateDatabasePage({ searchParams }: { searchParams: Promise<{ mode?: string }> }) {
  const { mode } = await searchParams;
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const subnetGroups = list(account.id, region, "rds-subnet-group").map((g) => ({
    id: g.id,
    label: `${g.name} (${String(g.vpcId)})`,
    vpcId: g.vpcId,
    azs: [...new Set(((g.data.subnetIds as string[]) ?? []).map((s) => String(getResource(account.id, s)?.data.az)).filter((a) => a !== "undefined"))],
  }));
  const subnets = list(account.id, region, "subnet");
  const hasNetwork =
    subnetGroups.length > 0 ||
    list(account.id, region, "vpc").some((v) => new Set(subnets.filter((s) => s.vpcId === v.id).map((s) => s.data.az)).size >= 2);
  const options: CreateOptions = {
    region,
    hasNetwork,
    subnetGroups,
    securityGroups: list(account.id, region, "sg").map((g) => ({ id: g.id, label: `${g.id} | ${String(g.data.groupName ?? g.name)}`, vpcId: g.vpcId })),
    paramGroups: list(account.id, region, "rds-param-group").map((p) => ({ id: p.id, label: p.name, family: String(p.data.family) })),
    optionGroups: list(account.id, region, "rds-option-group").map((o) => ({ id: o.id, label: o.name, engine: String(o.data.engine), major: String(o.data.major) })),
  };
  return (
    <div>
      <Breadcrumbs items={[{ label: "RDS", href: "/console/rds" }, { label: "Databases", href: "/console/rds/databases" }, { label: "Create database" }]} />
      <CreateDatabaseForm options={options} initialMode={mode === "easy" ? "easy" : "standard"} />
    </div>
  );
}
