import { CreateSubnetForm } from "@/components/vpc/CreateSubnetForm";
import { Breadcrumbs } from "@/components/vpc/ui";
import { listSubnetViews, vpcOptions } from "@/lib/network-views";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Create subnet" };

export default async function CreateSubnetPage({ searchParams }: PageProps<"/console/vpc/subnets/create">) {
  const { vpc } = await searchParams;
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const subnets = listSubnetViews(account.id, region, account.accountId);
  const vpcs = vpcOptions(account.id, region).map((v) => ({
    ...v,
    subnetCidrs: subnets.filter((s) => s.vpcId === v.id).map((s) => s.cidr),
  }));
  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "VPC", href: "/console/vpc" },
          { label: "Subnets", href: "/console/vpc/subnets" },
          { label: "Create subnet" },
        ]}
      />
      <CreateSubnetForm region={region} vpcs={vpcs} initialVpc={typeof vpc === "string" ? vpc : undefined} />
    </div>
  );
}
