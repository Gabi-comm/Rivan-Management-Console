import { notFound } from "next/navigation";
import { SubnetActions, SubnetDetailsGrid, SubnetTabs } from "@/components/vpc/SubnetDetails";
import { Breadcrumbs, Panel } from "@/components/vpc/ui";
import { listSubnetViews } from "@/lib/network-views";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export async function generateMetadata({ params }: PageProps<"/console/vpc/subnets/[id]">) {
  return { title: (await params).id };
}

export default async function SubnetPage({ params, searchParams }: PageProps<"/console/vpc/subnets/[id]">) {
  const { id } = await params;
  const { tab } = await searchParams;
  const account = await requireAccount();
  const s = listSubnetViews(account.id, parentRegion(account.region), account.accountId).find((x) => x.id === id);
  if (!s) notFound();
  return (
    <div>
      <Breadcrumbs items={[{ label: "VPC", href: "/console/vpc" }, { label: "Subnets", href: "/console/vpc/subnets" }, { label: s.id }]} />
      <div className="space-y-5 px-4 pb-10 pt-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 break-all text-2xl font-bold">
            {s.id}
            {s.name && ` / ${s.name}`}
          </h1>
          <div className="ml-auto">
            <SubnetActions selected={[s]} />
          </div>
        </div>
        <Panel title="Details">
          <SubnetDetailsGrid s={s} />
        </Panel>
        <SubnetTabs s={s} withDetails={false} initialTab={typeof tab === "string" ? tab : undefined} />
      </div>
    </div>
  );
}
