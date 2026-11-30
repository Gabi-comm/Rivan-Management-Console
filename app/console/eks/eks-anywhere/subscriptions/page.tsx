import { Breadcrumbs } from "@/components/vpc/ui";
import { EnterpriseSubscriptionsList } from "@/components/eks/EnterpriseSubscriptionsList";
import { listSubscriptions } from "@/lib/eks-anywhere-store";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Enterprise Subscriptions — Amazon EKS Anywhere" };

export default async function EksAnywhereSubscriptionsPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const subscriptions = listSubscriptions(account.id);

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "EKS", href: "/console/eks" },
          { label: "Amazon EKS Anywhere" },
          { label: "Enterprise Subscriptions" },
        ]}
      />
      <EnterpriseSubscriptionsList region={region} initialSubscriptions={subscriptions} />
    </div>
  );
}
