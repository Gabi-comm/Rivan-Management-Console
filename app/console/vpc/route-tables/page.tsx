import { RouteTableList } from "@/components/vpc/RouteTableDetails";
import { Breadcrumbs } from "@/components/vpc/ui";
import { listRouteTableViews } from "@/lib/network-views";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Route tables" };

export default async function RouteTablesPage({ searchParams }: PageProps<"/console/vpc/route-tables">) {
  const sp = await searchParams;
  const account = await requireAccount();
  const tables = listRouteTableViews(account.id, parentRegion(account.region), account.accountId);
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const vpc = str(sp.vpc);
  const id = str(sp.id);
  return (
    <div>
      <Breadcrumbs items={[{ label: "VPC", href: "/console/vpc" }, { label: "Route tables" }]} />
      <RouteTableList key={`${vpc}-${id}`} tables={tables} vpcFilter={vpc} initialId={id} initialTab={str(sp.tab)} />
    </div>
  );
}
