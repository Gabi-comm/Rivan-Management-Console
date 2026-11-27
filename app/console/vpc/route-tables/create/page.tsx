import { CreateRouteTableForm } from "@/components/vpc/RouteTableDetails";
import { Breadcrumbs } from "@/components/vpc/ui";
import { vpcOptions } from "@/lib/network-views";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Create route table" };

export default async function CreateRouteTablePage({ searchParams }: PageProps<"/console/vpc/route-tables/create">) {
  const { vpc } = await searchParams;
  const account = await requireAccount();
  const vpcs = vpcOptions(account.id, parentRegion(account.region)).map(({ id, name }) => ({ id, name }));
  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "VPC", href: "/console/vpc" },
          { label: "Route tables", href: "/console/vpc/route-tables" },
          { label: "Create route table" },
        ]}
      />
      <CreateRouteTableForm vpcs={vpcs} initialVpc={typeof vpc === "string" ? vpc : undefined} />
    </div>
  );
}
