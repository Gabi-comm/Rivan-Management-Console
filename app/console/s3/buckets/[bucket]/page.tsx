import { notFound } from "next/navigation";
import { BucketDetail } from "@/components/s3/BucketDetail";
import { Breadcrumbs } from "@/components/vpc/ui";
import {
  bucketNamesForAccount,
  getBucketView,
  listObjects,
  s3GatewayEndpoints,
  s3Metrics,
} from "@/lib/s3-store";
import { requireAccount } from "@/lib/session";

export async function generateMetadata({ params }: PageProps<"/console/s3/buckets/[bucket]">) {
  const { bucket } = await params;
  return { title: decodeURIComponent(bucket) };
}

export default async function BucketDetailPage({
  params,
  searchParams,
}: PageProps<"/console/s3/buckets/[bucket]">) {
  const { bucket: rawBucket } = await params;
  const sp = await searchParams;
  const bucketName = decodeURIComponent(rawBucket);

  const account = await requireAccount();
  const bucket = getBucketView(account, bucketName);
  if (!bucket) notFound();

  const tab = typeof sp.tab === "string" ? sp.tab : "objects";
  const prefix = typeof sp.prefix === "string" ? sp.prefix : "";
  const versions = sp.versions === "1";

  const initialObjects = listObjects(account, bucket.name, { prefix, versions, limit: 100 });
  const buckets = bucketNamesForAccount(account);
  const metrics = s3Metrics(account);
  const bucketMetric = metrics.buckets.find((b) => b.name === bucket.name);
  const endpoints = s3GatewayEndpoints(account, bucket.region);

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "Amazon S3", href: "/console/s3" },
          { label: "Buckets", href: "/console/s3" },
          { label: bucket.name },
        ]}
      />
      <BucketDetail
        bucket={bucket}
        initialTab={tab}
        initialObjects={initialObjects}
        initialVersions={versions}
        buckets={buckets}
        metricPoints={bucketMetric?.points ?? []}
        endpoints={endpoints}
      />
    </div>
  );
}
