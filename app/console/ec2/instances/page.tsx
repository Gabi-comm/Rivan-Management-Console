import { InstanceList } from "@/components/ec2/InstanceList";
import { Breadcrumbs } from "@/components/vpc/ui";
import { launchOptions, listInstanceViews } from "@/lib/ec2-store";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Instances" };

export default async function InstancesPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const instances = listInstanceViews(account, region);
  const options = launchOptions(account, region);

  return (
    <div>
      <Breadcrumbs items={[{ label: "EC2", href: "/console/ec2" }, { label: "Instances" }]} />
      <div className="mt-4">
        <InstanceList
          instances={instances}
          securityGroups={options.securityGroups}
          region={region}
        />
      </div>
    </div>
  );
}
