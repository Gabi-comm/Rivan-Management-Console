import { notFound } from "next/navigation";
import { ObjectOverview } from "@/components/s3/ObjectOverview";
import { bucketHref } from "@/components/s3/format";
import { Breadcrumbs } from "@/components/vpc/ui";
import {
  bucketNamesForAccount,
  getBucketView,
  getObjectView,
  listObjectVersions,
} from "@/lib/s3-store";
import { requireAccount } from "@/lib/session";

export async function generateMetadata({
  searchParams,
}: PageProps<"/console/s3/buckets/[bucket]/object">) {
  const sp = await searchParams;
  const key = typeof sp.key === "string" ? sp.key : "";
  const title = key ? key.split("/").pop() || key : "Object";
  return { title };
}

export default async function ObjectDetailPage({
  params,
  searchParams,
}: PageProps<"/console/s3/buckets/[bucket]/object">) {
  const { bucket: rawBucket } = await params;
  const sp = await searchParams;
  const bucketName = decodeURIComponent(rawBucket);
  const key = typeof sp.key === "string" ? sp.key : "";
  const rawVersionId = typeof sp.versionId === "string" && sp.versionId ? sp.versionId : undefined;
  const versionId: string | null | undefined =
    rawVersionId === undefined ? undefined : rawVersionId === "null" ? null : rawVersionId;

  if (!key) notFound();

  const account = await requireAccount();
  const bucket = getBucketView(account, bucketName);
  if (!bucket) notFound();

  const object = getObjectView(account, bucket.name, key, versionId);
  if (!object) notFound();

  const versions = listObjectVersions(account, bucket.name, key);
  const buckets = bucketNamesForAccount(account);

  // Build folder breadcrumbs for nested keys
  const segments = key.split("/").filter(Boolean);
  const folderCrumbs = segments.slice(0, -1).map((seg, i) => ({
    label: seg,
    href: bucketHref(bucket.name, { prefix: `${segments.slice(0, i + 1).join("/")}/` }),
  }));

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "Amazon S3", href: "/console/s3" },
          { label: "Buckets", href: "/console/s3" },
          { label: bucket.name, href: bucketHref(bucket.name) },
          ...folderCrumbs,
          { label: segments.at(-1) ?? key },
        ]}
      />
      <ObjectOverview
        bucket={bucket}
        object={object}
        versions={versions}
        buckets={buckets}
        explicitVersion={versionId !== undefined}
      />
    </div>
  );
}
