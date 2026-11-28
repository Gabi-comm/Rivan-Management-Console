import { VolumeList } from "@/components/ec2/VolumeList";
import { Breadcrumbs } from "@/components/vpc/ui";
import { listVolumeViews } from "@/lib/ec2-store";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Volumes" };

export default async function VolumesPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const volumes = listVolumeViews(account, region);

  return (
    <div>
      <Breadcrumbs items={[{ label: "EC2", href: "/console/ec2" }, { label: "Volumes" }]} />
      <div className="px-4 pb-10 pt-4 sm:px-6">
        <VolumeList volumes={volumes} />
      </div>
    </div>
  );
}
