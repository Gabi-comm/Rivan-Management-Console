import { BucketList } from "@/components/s3/BucketList";
import { Breadcrumbs } from "@/components/vpc/ui";
import { listBucketViews, s3Overview } from "@/lib/s3-store";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "Amazon S3" };

export default async function S3BucketsPage() {
  const account = await requireAccount();
  const buckets = listBucketViews(account);
  const overview = s3Overview(account);

  return (
    <div>
      <Breadcrumbs items={[{ label: "Amazon S3" }, { label: "General purpose buckets" }]} />
      <BucketList buckets={buckets} overview={overview} currentAccountId={account.accountId} />
    </div>
  );
}
