import { CreateVpcForm } from "@/components/vpc/CreateVpcForm";
import { Breadcrumbs } from "@/components/vpc/ui";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Create VPC" };

export default async function CreateVpcPage() {
  const account = await requireAccount();
  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "VPC", href: "/console/vpc" },
          { label: "Your VPCs", href: "/console/vpc/vpcs" },
          { label: "Create VPC" },
        ]}
      />
      <CreateVpcForm region={parentRegion(account.region)} />
    </div>
  );
}
