import { CreateBucketForm } from "@/components/s3/CreateBucketForm";
import { Breadcrumbs } from "@/components/vpc/ui";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Create bucket" };

export default async function CreateBucketPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "Amazon S3", href: "/console/s3" },
          { label: "General purpose buckets", href: "/console/s3" },
          { label: "Create bucket" },
        ]}
      />
      <CreateBucketForm defaultRegion={region} />
    </div>
  );
}
