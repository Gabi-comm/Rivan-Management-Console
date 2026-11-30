import { ClusterList } from "@/components/eks/ClusterList";
import { Breadcrumbs } from "@/components/vpc/ui";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Amazon EKS" };

export default async function EksClustersPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);

  return (
    <div>
      <Breadcrumbs items={[{ label: "EKS" }, { label: "Clusters" }]} />
      <ClusterList region={region} />
    </div>
  );
}
