import { BatchJobDetail } from "@/components/s3/BatchJobDetail";
import { Breadcrumbs } from "@/components/vpc/ui";
import { requireAccount } from "@/lib/session";

export async function generateMetadata({ params }: PageProps<"/console/s3/batch-operations/[id]">) {
  const { id } = await params;
  return { title: `Batch job ${decodeURIComponent(id)}` };
}

export default async function BatchJobDetailPage({
  params,
}: PageProps<"/console/s3/batch-operations/[id]">) {
  await requireAccount();
  const { id } = await params;
  const jobId = decodeURIComponent(id);

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "Amazon S3", href: "/console/s3" },
          { label: "Batch Operations", href: "/console/s3/batch-operations" },
          { label: jobId },
        ]}
      />
      <BatchJobDetail jobId={jobId} />
    </div>
  );
}
