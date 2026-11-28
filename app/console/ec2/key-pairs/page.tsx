import { KeyPairList } from "@/components/ec2/KeyPairList";
import { Breadcrumbs } from "@/components/vpc/ui";
import { listKeyPairViews } from "@/lib/ec2-store";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Key pairs" };

export default async function KeyPairsPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const keyPairs = listKeyPairViews(account, region);

  return (
    <div>
      <Breadcrumbs items={[{ label: "EC2", href: "/console/ec2" }, { label: "Key pairs" }]} />
      <div className="px-4 pb-10 pt-4 sm:px-6">
        <KeyPairList keyPairs={keyPairs} />
      </div>
    </div>
  );
}
