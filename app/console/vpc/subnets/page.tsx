import { Breadcrumbs } from "@/components/vpc/ui";
import { SubnetList } from "@/components/vpc/SubnetList";
import { listSubnetViews } from "@/lib/network-views";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Subnets" };

export default async function SubnetsPage({ searchParams }: PageProps<"/console/vpc/subnets">) {
  const sp = await searchParams;
  const account = await requireAccount();
  const subnets = listSubnetViews(account.id, parentRegion(account.region), account.accountId);
  const vpc = typeof sp.vpc === "string" ? sp.vpc : undefined;
  const id = typeof sp.id === "string" ? sp.id : undefined;
  return (
    <div>
      <Breadcrumbs items={[{ label: "VPC", href: "/console/vpc" }, { label: "Subnets" }]} />
      <SubnetList key={`${vpc}-${id}`} subnets={subnets} vpcFilter={vpc} initialId={id} />
    </div>
  );
}
