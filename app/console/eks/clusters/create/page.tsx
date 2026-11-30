import { CreateClusterWizard } from "@/components/eks/CreateClusterWizard";
import { loadEksNetworkOptions } from "@/components/eks/network-options";
import { Breadcrumbs } from "@/components/vpc/ui";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Create cluster" };

export default async function CreateClusterPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const network = loadEksNetworkOptions(account.id, region);

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "EKS", href: "/console/eks" },
          { label: "Clusters", href: "/console/eks" },
          { label: "Create cluster" },
        ]}
      />
      <CreateClusterWizard network={network} region={region} accountId={account.accountId} />
    </div>
  );
}
