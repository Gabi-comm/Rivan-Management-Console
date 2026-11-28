import { notFound } from "next/navigation";
import { Breadcrumbs, Panel } from "@/components/vpc/ui";
import { VpcActionsMenu, VpcDetailsGrid, VpcTabs } from "@/components/vpc/VpcDetails";
import { requireAccount } from "@/lib/session";
import { bucketNamesForAccount } from "@/lib/s3-store";
import { getVpcView } from "@/lib/vpc-views";

export async function generateMetadata({ params }: PageProps<"/console/vpc/vpcs/[id]">) {
  const { id } = await params;
  return { title: id };
}

export default async function VpcPage({ params, searchParams }: PageProps<"/console/vpc/vpcs/[id]">) {
  const { id } = await params;
  const { tab } = await searchParams;
  const account = await requireAccount();
  const vpc = getVpcView(account.id, id);
  if (!vpc) notFound();
  const s3Buckets = bucketNamesForAccount(account);

  return (
    <div>
      <Breadcrumbs items={[{ label: "VPC", href: "/console/vpc" }, { label: "Your VPCs", href: "/console/vpc/vpcs" }, { label: vpc.id }]} />
      <div className="space-y-5 px-4 pb-10 pt-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 break-all text-2xl font-bold">
            {vpc.id}
            {vpc.name && ` / ${vpc.name}`}
          </h1>
          <div className="ml-auto">
            <VpcActionsMenu vpc={vpc} />
          </div>
        </div>
        <Panel title="Details">
          <VpcDetailsGrid vpc={vpc} />
        </Panel>
        <VpcTabs vpc={vpc} initialTab={typeof tab === "string" ? tab : "map"} s3Buckets={s3Buckets} />
      </div>
    </div>
  );
}
