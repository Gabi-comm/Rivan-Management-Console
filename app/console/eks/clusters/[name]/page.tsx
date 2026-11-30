import { ClusterDetail } from "@/components/eks/ClusterDetail";
import { loadEksNetworkOptions } from "@/components/eks/network-options";
import { Breadcrumbs } from "@/components/vpc/ui";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  return { title: `${decodeURIComponent(name)} - Amazon EKS` };
}

export default async function EksClusterDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ name: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { name: rawName } = await params;
  const sp = await searchParams;
  const clusterName = decodeURIComponent(rawName);
  const initialTab = typeof sp.tab === "string" ? sp.tab : "overview";

  const account = await requireAccount();
  const region = parentRegion(account.region);
  const network = loadEksNetworkOptions(account.id, region);

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "EKS", href: "/console/eks" },
          { label: "Clusters", href: "/console/eks" },
          { label: clusterName },
        ]}
      />
      <ClusterDetail
        clusterName={clusterName}
        initialTab={initialTab}
        region={region}
        network={network}
      />
    </div>
  );
}
