import { CreateNodeGroupWizard } from "@/components/eks/CreateNodeGroupWizard";
import { clusterHref } from "@/components/eks/format";
import { loadEksNetworkOptions } from "@/components/eks/network-options";
import { Breadcrumbs } from "@/components/vpc/ui";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  return { title: `Add node group - ${decodeURIComponent(name)}` };
}

export default async function CreateNodeGroupPage({
  params,
}: {
  params: Promise<{ name: string }>;
}) {
  const { name: rawName } = await params;
  const clusterName = decodeURIComponent(rawName);
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const network = loadEksNetworkOptions(account.id, region);

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "EKS", href: "/console/eks" },
          { label: "Clusters", href: "/console/eks" },
          { label: clusterName, href: clusterHref(clusterName) },
          { label: "Add node group" },
        ]}
      />
      <CreateNodeGroupWizard
        clusterName={clusterName}
        region={region}
        accountId={account.accountId}
        network={network}
      />
    </div>
  );
}
