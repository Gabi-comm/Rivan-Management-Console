import { notFound } from "next/navigation";
import { InstanceDetailHeader } from "@/components/ec2/InstanceDetailHeader";
import { InstanceDetails } from "@/components/ec2/InstanceDetails";
import { Breadcrumbs } from "@/components/vpc/ui";
import { getInstanceView, launchOptions } from "@/lib/ec2-store";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export async function generateMetadata({ params }: PageProps<"/console/ec2/instances/[id]">) {
  const { id } = await params;
  return { title: id };
}

export default async function InstanceDetailPage({
  params,
}: PageProps<"/console/ec2/instances/[id]">) {
  const { id } = await params;
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const instance = getInstanceView(account, id);
  if (!instance) notFound();
  const options = launchOptions(account, region);

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "EC2", href: "/console/ec2" },
          { label: "Instances", href: "/console/ec2/instances" },
          { label: instance.id },
        ]}
      />
      <div className="space-y-5 px-4 pb-10 pt-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 break-all text-2xl font-bold">
            Instance summary for {instance.id}
            {instance.name && ` (${instance.name})`}
          </h1>
          <div className="ml-auto">
            <InstanceDetailHeader
              instance={instance}
              securityGroups={options.securityGroups}
              region={region}
            />
          </div>
        </div>

        <InstanceDetails instance={instance} />
      </div>
    </div>
  );
}
