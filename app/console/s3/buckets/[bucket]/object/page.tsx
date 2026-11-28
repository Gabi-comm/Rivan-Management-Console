import Link from "next/link";
import { notFound } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import { ObjectOverview } from "@/components/s3/ObjectOverview";
import { bucketHref, formatS3Error } from "@/components/s3/format";
import { btn } from "@/components/vpc/styles";
import { Breadcrumbs } from "@/components/vpc/ui";
import {
  bucketNamesForAccount,
  getBucketView,
  getObjectView,
  listObjectVersions,
} from "@/lib/s3-store";
import type { ObjectView } from "@/lib/s3-types";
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

  const segments = key.split("/").filter(Boolean);
  const folderCrumbs = segments.slice(0, -1).map((seg, i) => ({
    label: seg,
    href: bucketHref(bucket.name, { prefix: `${segments.slice(0, i + 1).join("/")}/` }),
  }));

  let object: ObjectView | null = null;
  let accessDeniedMsg: string | null = null;
  try {
    object = getObjectView(account, bucket.name, key, versionId);
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 403) {
      accessDeniedMsg = formatS3Error(403, (err as Error).message);
    } else {
      throw err;
    }
  }

  if (accessDeniedMsg) {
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
        <div className="max-w-3xl px-4 pb-10 pt-6 sm:px-6">
          <div
            role="alert"
            className="flex items-start gap-3 rounded-2xl border-2 border-[#db0000] bg-[#fff7f7] p-5 text-sm text-[#8c0000]"
          >
            <ShieldAlert size={20} className="mt-0.5 shrink-0" aria-hidden />
            <div>
              <h1 className="text-base font-bold">Access denied</h1>
              <p className="mt-1">{accessDeniedMsg}</p>
              <Link href={bucketHref(bucket.name)} className={`${btn} mt-4`}>
                Back to bucket
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!object) notFound();

  let versions: ObjectView[] = [];
  try {
    versions = listObjectVersions(account, bucket.name, key);
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 403) {
      versions = [object];
    } else {
      throw err;
    }
  }
  const buckets = bucketNamesForAccount(account);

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
        currentAccountId={account.accountId}
        object={object}
        versions={versions}
        buckets={buckets}
        explicitVersion={versionId !== undefined}
      />
    </div>
  );
}
