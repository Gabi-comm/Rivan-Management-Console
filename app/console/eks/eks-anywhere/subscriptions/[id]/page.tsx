import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Breadcrumbs } from "@/components/vpc/ui";
import { btn } from "@/components/vpc/styles";
import { EksSection } from "@/components/eks/EksUi";
import { EnterpriseSubscriptionDetail } from "@/components/eks/EnterpriseSubscriptionDetail";
import { getSubscription } from "@/lib/eks-anywhere-store";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "Subscription details — Amazon EKS Anywhere" };

export default async function EksAnywhereSubscriptionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const account = await requireAccount();
  const { id } = await params;
  const decodedId = decodeURIComponent(id);
  const subscription = getSubscription(account.id, decodedId);

  if (!subscription) {
    return (
      <div>
        <Breadcrumbs
          items={[
            { label: "EKS", href: "/console/eks" },
            { label: "Amazon EKS Anywhere" },
            { label: "Enterprise Subscriptions", href: "/console/eks/eks-anywhere/subscriptions" },
            { label: decodedId },
          ]}
        />
        <div className="px-4 pb-12 pt-4 sm:px-6">
          <EksSection title="Subscription not found">
            <p className="text-sm text-[#414d5c]">
              No EKS Anywhere Enterprise Subscription with ID{" "}
              <code className="font-mono text-xs">{decodedId}</code> exists in this account.
            </p>
            <div className="mt-4">
              <Link href="/console/eks/eks-anywhere/subscriptions" className={btn}>
                <ArrowLeft size={14} aria-hidden /> Back to Enterprise Subscriptions
              </Link>
            </div>
          </EksSection>
        </div>
      </div>
    );
  }

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "EKS", href: "/console/eks" },
          { label: "Amazon EKS Anywhere" },
          { label: "Enterprise Subscriptions", href: "/console/eks/eks-anywhere/subscriptions" },
          { label: subscription.name },
        ]}
      />
      <EnterpriseSubscriptionDetail initialSubscription={subscription} />
    </div>
  );
}
