"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Info } from "lucide-react";
import type { BucketView, ListObjectsResult, S3MetricPoint } from "@/lib/s3-types";
import { Tabs } from "@/components/vpc/ui";
import { BucketObjectsTab } from "./BucketObjectsTab";
import {
  BucketAccessPointsTab,
  BucketManagementTab,
  BucketMetricsTab,
  BucketPermissionsTab,
  BucketPropertiesTab,
  type GatewayEndpointInfo,
} from "./BucketSettingsTabs";
import { AccessBadge } from "./S3Ui";
import { bucketHref, formatBytes, formatNumber, isBucketOwner, regionLabel } from "./format";

const TABS = [
  { id: "objects", label: "Objects" },
  { id: "properties", label: "Properties" },
  { id: "permissions", label: "Permissions" },
  { id: "metrics", label: "Metrics" },
  { id: "management", label: "Management" },
  { id: "access-points", label: "Access Points" },
];

const SHARED_TABS = [{ id: "objects", label: "Objects" }];

export function BucketDetail({
  bucket,
  currentAccountId,
  initialTab,
  initialObjects,
  initialListError = null,
  initialVersions,
  buckets,
  vpcs,
  metricPoints,
  endpoints,
}: {
  bucket: BucketView;
  currentAccountId: string;
  initialTab: string;
  initialObjects: ListObjectsResult;
  initialListError?: string | null;
  initialVersions: boolean;
  buckets: { name: string; region: string }[];
  vpcs: { id: string; name: string; region: string }[];
  metricPoints: S3MetricPoint[];
  endpoints: GatewayEndpointInfo[];
}) {
  const router = useRouter();
  const isOwner = isBucketOwner(bucket, currentAccountId);
  const isShared = !isOwner;
  const visibleTabs = isShared ? SHARED_TABS : TABS;
  const validTab = visibleTabs.some((t) => t.id === initialTab) ? initialTab : "objects";
  const [tab, setTab] = useState(validTab);
  const activeTab = isShared ? "objects" : tab;

  function changeTab(next: string) {
    if (isShared && next !== "objects") return;
    setTab(next);
    router.replace(bucketHref(bucket.name, { tab: next }), { scroll: false });
  }

  return (
    <div className="space-y-4 px-4 pb-10 pt-3 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0">
          <h1 className="break-all text-2xl font-bold">{bucket.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#414d5c]">
            <span>{regionLabel(bucket.region)}</span>
            <span>
              {formatNumber(bucket.objectCount)} object{bucket.objectCount === 1 ? "" : "s"} ·{" "}
              {formatBytes(bucket.sizeBytes)}
            </span>
            <span>
              Versioning: <b>{bucket.versioning === "Unversioned" ? "Disabled" : bucket.versioning}</b>
            </span>
            {bucket.objectLock.enabled && (
              <span className="rounded bg-[#e6f2ff] px-1.5 py-0.5 font-semibold text-link">Object Lock</span>
            )}
          </div>
        </div>
        <div className="ml-auto">
          <AccessBadge access={bucket.access} />
        </div>
      </div>

      {isShared && (
        <div
          role="note"
          className="flex items-start gap-2.5 rounded-xl border-l-4 border-link bg-[#f0f7ff] px-4 py-3 text-sm text-[#0f141a]"
        >
          <Info size={16} className="mt-0.5 shrink-0 text-link" aria-hidden />
          <div>
            <p className="font-bold">Shared with you</p>
            <p className="mt-0.5 text-xs text-[#414d5c]">
              This bucket is owned by account <code className="font-mono">{bucket.ownerId}</code>. You are viewing it
              through cross-account permissions granted by the owner&apos;s bucket policy or ACL.
            </p>
          </div>
        </div>
      )}

      <Tabs tabs={visibleTabs} active={activeTab} onChange={changeTab} />

      <div>
        {activeTab === "objects" && (
          <BucketObjectsTab
            bucket={bucket}
            isOwner={isOwner}
            initialResult={initialObjects}
            initialError={initialListError}
            initialVersions={initialVersions}
            buckets={buckets}
          />
        )}
        {!isShared && activeTab === "properties" && <BucketPropertiesTab bucket={bucket} buckets={buckets} />}
        {!isShared && activeTab === "permissions" && <BucketPermissionsTab bucket={bucket} endpoints={endpoints} />}
        {!isShared && activeTab === "metrics" && <BucketMetricsTab bucket={bucket} points={metricPoints} />}
        {!isShared && activeTab === "management" && <BucketManagementTab bucket={bucket} buckets={buckets} />}
        {!isShared && activeTab === "access-points" && (
          <BucketAccessPointsTab bucket={bucket} vpcs={vpcs} accountId={currentAccountId} />
        )}
      </div>
    </div>
  );
}
