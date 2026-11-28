import { CreateBatchJobForm } from "@/components/s3/CreateBatchJobForm";
import { Breadcrumbs } from "@/components/vpc/ui";
import { bucketNamesForAccount } from "@/lib/s3-store";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Create Batch Operations job" };

export default async function CreateBatchJobPage({
  searchParams,
}: PageProps<"/console/s3/batch-operations/create">) {
  const sp = await searchParams;
  const account = await requireAccount();
  const buckets = bucketNamesForAccount(account);
  const defaultRegion = parentRegion(account.region);
  const initialOperation = typeof sp.operation === "string" ? sp.operation : undefined;
  const initialBucket = typeof sp.bucket === "string" ? sp.bucket : undefined;

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "Amazon S3", href: "/console/s3" },
          { label: "Batch Operations", href: "/console/s3/batch-operations" },
          { label: "Create job" },
        ]}
      />
      <CreateBatchJobForm
        defaultRegion={defaultRegion}
        buckets={buckets}
        initialOperation={initialOperation}
        initialBucket={initialBucket}
      />
    </div>
  );
}
