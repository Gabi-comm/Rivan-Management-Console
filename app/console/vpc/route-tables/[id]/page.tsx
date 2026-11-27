import { notFound } from "next/navigation";
import { RouteTableActions, RouteTableDetailsGrid, RouteTableTabs } from "@/components/vpc/RouteTableDetails";
import { Breadcrumbs, Panel } from "@/components/vpc/ui";
import { listRouteTableViews } from "@/lib/network-views";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export async function generateMetadata({ params }: PageProps<"/console/vpc/route-tables/[id]">) {
  return { title: (await params).id };
}

export default async function RouteTablePage({ params, searchParams }: PageProps<"/console/vpc/route-tables/[id]">) {
  const { id } = await params;
  const { tab } = await searchParams;
  const account = await requireAccount();
  const r = listRouteTableViews(account.id, parentRegion(account.region), account.accountId).find((x) => x.id === id);
  if (!r) notFound();
  return (
    <div>
      <Breadcrumbs items={[{ label: "VPC", href: "/console/vpc" }, { label: "Route tables", href: "/console/vpc/route-tables" }, { label: r.id }]} />
      <div className="space-y-5 px-4 pb-10 pt-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 break-all text-2xl font-bold">
            {r.id}
            {r.name && ` / ${r.name}`}
          </h1>
          <div className="ml-auto">
            <RouteTableActions selected={[r]} />
          </div>
        </div>
        <Panel title="Details">
          <RouteTableDetailsGrid r={r} />
        </Panel>
        <RouteTableTabs r={r} withDetails={false} initialTab={typeof tab === "string" ? tab : undefined} />
      </div>
    </div>
  );
}
