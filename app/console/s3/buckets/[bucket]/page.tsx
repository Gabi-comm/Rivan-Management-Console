import { notFound } from "next/navigation";
import { BucketDetail } from "@/components/s3/BucketDetail";
import { formatS3Error, isBucketOwner } from "@/components/s3/format";
import { Breadcrumbs } from "@/components/vpc/ui";
import {
  bucketNamesForAccount,
  getBucketView,
  listObjects,
  s3GatewayEndpoints,
  s3Metrics,
} from "@/lib/s3-store";
import type { ListObjectsResult } from "@/lib/s3-types";
import { requireAccount } from "@/lib/session";
import { listResources } from "@/lib/vpc-store";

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

  const isOwner = isBucketOwner(bucket, account.accountId);
  const tab = isOwner && typeof sp.tab === "string" ? sp.tab : "objects";
  const prefix = typeof sp.prefix === "string" ? sp.prefix : "";
  const versions = sp.versions === "1";

  let initialObjects: ListObjectsResult = {
    bucket: bucket.name,
    prefix,
    folders: [],
    objects: [],
    nextToken: null,
  };
  let initialListError: string | null = null;
  try {
    initialObjects = listObjects(account, bucket.name, { prefix, versions, limit: 100 });
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 403) {
      initialListError = formatS3Error(403, (err as Error).message);
    } else {
      throw err;
    }
  }
  const buckets = bucketNamesForAccount(account);
  const bucketMetric = isOwner ? s3Metrics(account).buckets.find((b) => b.name === bucket.name) : undefined;
  const endpoints = isOwner ? s3GatewayEndpoints(account, bucket.region) : [];
  const vpcs = isOwner
    ? listResources(account.id, bucket.region, "vpc").map((v) => ({
        id: v.id,
        name: v.name,
        region: v.region,
      }))
    : [];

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
        currentAccountId={account.accountId}
        initialTab={tab}
        initialObjects={initialObjects}
        initialListError={initialListError}
        initialVersions={versions}
        buckets={buckets}
        vpcs={vpcs}
        metricPoints={bucketMetric?.points ?? []}
        endpoints={endpoints}
      />
    </div>
  );
}
