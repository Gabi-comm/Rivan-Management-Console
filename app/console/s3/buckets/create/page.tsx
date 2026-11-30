import { CreateBucketForm } from "@/components/s3/CreateBucketForm";
import { Breadcrumbs } from "@/components/vpc/ui";
import { bucketNamesForAccount } from "@/lib/s3-store";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Create bucket" };

export default async function CreateBucketPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const existingBuckets = bucketNamesForAccount(account);

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "Amazon S3", href: "/console/s3" },
          { label: "General purpose buckets", href: "/console/s3" },
          { label: "Create bucket" },
        ]}
      />
      <CreateBucketForm
        defaultRegion={region}
        accountId={account.accountId}
        existingBuckets={existingBuckets}
      />
    </div>
  );
}
