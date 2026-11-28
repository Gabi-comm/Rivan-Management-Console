import { StorageLensDashboard } from "@/components/s3/StorageLensDashboard";
import { Breadcrumbs } from "@/components/vpc/ui";
import { s3Metrics, s3Overview } from "@/lib/s3-store";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "S3 Storage Lens" };

export default async function StorageLensPage() {
  const account = await requireAccount();
  const overview = s3Overview(account);
  const metrics = s3Metrics(account);

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "Amazon S3", href: "/console/s3" },
          { label: "Storage Lens dashboard" },
        ]}
      />
      <StorageLensDashboard overview={overview} metrics={metrics} />
    </div>
  );
}
