import { LaunchWizard } from "@/components/ec2/LaunchWizard";
import { Breadcrumbs } from "@/components/vpc/ui";
import { launchOptions } from "@/lib/ec2-store";
import { REGIONS } from "@/lib/regions";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Launch an instance" };

export default async function LaunchInstancePage({
  searchParams,
}: PageProps<"/console/ec2/instances/launch">) {
  const sp = await searchParams;
  const initialAmiId = typeof sp.ami === "string" ? sp.ami : undefined;
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const regionName = REGIONS.find((r) => r.code === region)?.name ?? region;
  const options = launchOptions(account, region);

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "EC2", href: "/console/ec2" },
          { label: "Instances", href: "/console/ec2/instances" },
          { label: "Launch an instance" },
        ]}
      />
      <LaunchWizard
        options={options}
        initialAmiId={initialAmiId}
        regionName={regionName}
      />
    </div>
  );
}
