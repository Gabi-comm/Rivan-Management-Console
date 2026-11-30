import { notFound } from "next/navigation";
import { UploadClient } from "@/components/s3/UploadClient";
import { bucketHref, isBucketOwner } from "@/components/s3/format";
import { Breadcrumbs } from "@/components/vpc/ui";
import { getBucketView, s3Overview } from "@/lib/s3-store";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "Upload" };

export default async function BucketUploadPage({
  params,
  searchParams,
}: PageProps<"/console/s3/buckets/[bucket]/upload">) {
  const { bucket: rawBucket } = await params;
  const sp = await searchParams;
  const bucketName = decodeURIComponent(rawBucket);
  const initialPrefix = typeof sp.prefix === "string" ? sp.prefix : "";

  const account = await requireAccount();
  const bucket = getBucketView(account, bucketName);
  if (!bucket) notFound();
  const overview = s3Overview(account);

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "Amazon S3", href: "/console/s3" },
          { label: "Buckets", href: "/console/s3" },
          { label: bucket.name, href: bucketHref(bucket.name, { prefix: initialPrefix || undefined }) },
          { label: "Upload" },
        ]}
      />
      <UploadClient
        bucket={bucket}
        isOwner={isBucketOwner(bucket, account.accountId)}
        initialPrefix={initialPrefix}
        maxObjectBytes={overview.maxObjectBytes}
        maxPartBytes={overview.maxPartBytes}
        quotaBytes={overview.quotaBytes}
        usedBytes={overview.totalBytes}
        quotaSnapshot={{ usedBytes: overview.totalBytes }}
      />
    </div>
  );
}
