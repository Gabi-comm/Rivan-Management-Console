import { AccessAnalyzerClient } from "@/components/s3/AccessAnalyzerClient";
import { Breadcrumbs } from "@/components/vpc/ui";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "IAM Access Analyzer for S3" };

export default async function AccessAnalyzerPage() {
  await requireAccount();
  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "Amazon S3", href: "/console/s3" },
          { label: "IAM Access Analyzer for S3" },
        ]}
      />
      <AccessAnalyzerClient />
    </div>
  );
}
