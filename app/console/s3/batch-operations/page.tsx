import { BatchJobsList } from "@/components/s3/BatchJobsList";
import { Breadcrumbs } from "@/components/vpc/ui";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "Batch Operations — Amazon S3" };

export default async function BatchOperationsPage() {
  await requireAccount();
  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "Amazon S3", href: "/console/s3" },
          { label: "Batch Operations" },
        ]}
      />
      <BatchJobsList />
    </div>
  );
}
