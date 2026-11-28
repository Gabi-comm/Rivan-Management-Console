"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { BucketView, ListObjectsResult, S3MetricPoint } from "@/lib/s3-types";
import { Tabs } from "@/components/vpc/ui";
import { BucketObjectsTab } from "./BucketObjectsTab";
import {
  BucketManagementTab,
  BucketMetricsTab,
  BucketPermissionsTab,
  BucketPropertiesTab,
  type GatewayEndpointInfo,
} from "./BucketSettingsTabs";
import { AccessBadge } from "./S3Ui";
import { bucketHref, formatBytes, regionLabel } from "./format";

const TABS = [
  { id: "objects", label: "Objects" },
  { id: "properties", label: "Properties" },
  { id: "permissions", label: "Permissions" },
  { id: "metrics", label: "Metrics" },
  { id: "management", label: "Management" },
];

export function BucketDetail({
  bucket,
  initialTab,
  initialObjects,
  initialVersions,
  buckets,
  metricPoints,
  endpoints,
}: {
  bucket: BucketView;
  initialTab: string;
  initialObjects: ListObjectsResult;
  initialVersions: boolean;
  buckets: { name: string; region: string }[];
  metricPoints: S3MetricPoint[];
  endpoints: GatewayEndpointInfo[];
}) {
  const router = useRouter();
  const validTab = TABS.some((t) => t.id === initialTab) ? initialTab : "objects";
  const [tab, setTab] = useState(validTab);

  function changeTab(next: string) {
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
              {bucket.objectCount.toLocaleString()} object{bucket.objectCount === 1 ? "" : "s"} ·{" "}
              {formatBytes(bucket.sizeBytes)}
            </span>
            <span>
              Versioning:{" "}
              <b>{bucket.versioning === "Unversioned" ? "Disabled" : bucket.versioning}</b>
            </span>
          </div>
        </div>
        <div className="ml-auto">
          <AccessBadge access={bucket.access} />
        </div>
      </div>

      <Tabs tabs={TABS} active={tab} onChange={changeTab} />

      <div>
        {tab === "objects" && (
          <BucketObjectsTab
            bucket={bucket}
            initialResult={initialObjects}
            initialVersions={initialVersions}
            buckets={buckets}
          />
        )}
        {tab === "properties" && <BucketPropertiesTab bucket={bucket} />}
        {tab === "permissions" && <BucketPermissionsTab bucket={bucket} endpoints={endpoints} />}
        {tab === "metrics" && <BucketMetricsTab bucket={bucket} points={metricPoints} />}
        {tab === "management" && <BucketManagementTab bucket={bucket} />}
      </div>
    </div>
  );
}
