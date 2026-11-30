"use client";

import Link from "next/link";
import type { S3Metrics, S3Overview } from "@/lib/s3-types";
import { LineChart } from "@/components/charts/LineChart";
import { Panel } from "@/components/vpc/ui";
import { RefreshButton } from "@/components/vpc/VpcList";
import { btnPrimary } from "@/components/vpc/styles";
import {
  bucketHref,
  CHART_COLORS,
  formatBytes,
  formatHourly,
  formatMonthly,
  formatNumber,
  regionLabel,
  scaleByteSeries,
  storageClassLabel,
} from "./format";

export function StorageLensDashboard({
  overview,
  metrics,
}: {
  overview: S3Overview;
  metrics: S3Metrics;
}) {
  const quotaPct = overview.quotaBytes > 0 ? Math.min(100, (overview.totalBytes / overview.quotaBytes) * 100) : 0;

  const byTime = new Map<number, { bytes: number; objects: number }>();
  for (const b of metrics.buckets) {
    for (const p of b.points) {
      const prev = byTime.get(p.t) ?? { bytes: 0, objects: 0 };
      byTime.set(p.t, { bytes: prev.bytes + p.bytes, objects: prev.objects + p.objects });
    }
  }
  const aggPoints = [...byTime.entries()]
    .sort(([a], [b]) => a - b)
    .map(([t, v]) => ({ t, bytes: v.bytes, objects: v.objects }));

  const scaledTotal = scaleByteSeries([
    { label: "Total storage", color: CHART_COLORS[0], points: aggPoints.map((p) => ({ t: p.t, bytes: p.bytes })) },
  ]);

  const maxRegionBytes = Math.max(1, ...overview.byRegion.map((r) => r.bytes));
  const maxClassBytes = Math.max(1, ...overview.byStorageClass.map((c) => c.bytes));

  const req = overview.requests24h ?? {
    get: 0,
    put: 0,
    delete: 0,
    list: 0,
    head: 0,
    bytesDownloaded: 0,
    bytesUploaded: 0,
  };
  const totalRequests24h = req.get + req.put + req.delete + req.list + req.head;
  const mpu = overview.incompleteMultipartUploads ?? { uploads: 0, bytes: 0 };
  const reqBreakdown = [
    { label: "GET requests", count: req.get, color: CHART_COLORS[0] },
    { label: "PUT requests", count: req.put, color: CHART_COLORS[1] },
    { label: "LIST requests", count: req.list, color: CHART_COLORS[2] },
    { label: "HEAD requests", count: req.head, color: CHART_COLORS[3] },
    { label: "DELETE requests", count: req.delete, color: CHART_COLORS[4] },
  ];
  const maxReqCount = Math.max(1, ...reqBreakdown.map((r) => r.count));

  return (
    <div className="space-y-5 px-4 pb-10 pt-3 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold">S3 Storage Lens dashboard</h1>
          <p className="mt-0.5 text-sm text-[#414d5c]">
            Account-wide visibility into object storage usage, activity metrics, incomplete multipart uploads, and
            trends.
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <RefreshButton />
          <Link href="/console/s3/buckets/create" className={btnPrimary}>
            Create bucket
          </Link>
        </div>
      </div>

      {/* Summary KPIs */}
      <Panel title="Summary">
        <div className="mt-1 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <StatCard
            label="Total storage"
            value={formatBytes(overview.totalBytes)}
            sub={`Quota: ${formatBytes(overview.quotaBytes)} (${quotaPct.toFixed(1)}% used)`}
          />
          <StatCard
            label="Total object count"
            value={formatNumber(overview.objects)}
            sub={`Avg size: ${overview.objects > 0 ? formatBytes(overview.totalBytes / overview.objects) : "0 B"}`}
          />
          <StatCard
            label="Buckets"
            value={String(overview.buckets)}
            sub={`Across ${overview.byRegion.length} ${overview.byRegion.length === 1 ? "Region" : "Regions"}`}
          />
          <StatCard
            label="Incomplete multipart"
            value={formatBytes(mpu.bytes)}
            sub={`${formatNumber(mpu.uploads)} in-progress upload${mpu.uploads === 1 ? "" : "s"}`}
          />
          <StatCard
            label="Estimated storage cost"
            value={formatHourly(overview.hourlyRate)}
            sub={`${formatMonthly(overview.hourlyRate)} · Max object ${formatBytes(overview.maxObjectBytes)}`}
          />
        </div>
      </Panel>

      {/* Activity metrics (last 24 hours) */}
      <Panel title="Activity metrics (last 24 hours)">
        <div className="mt-1 grid gap-4 lg:grid-cols-3">
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-1">
            <StatCard
              label="Total requests (24h)"
              value={formatNumber(totalRequests24h)}
              sub="All GET, PUT, DELETE, LIST, and HEAD operations"
            />
            <StatCard
              label="Bytes downloaded (24h)"
              value={formatBytes(req.bytesDownloaded)}
              sub="Data read across all buckets"
            />
            <StatCard
              label="Bytes uploaded (24h)"
              value={formatBytes(req.bytesUploaded)}
              sub="Data written across all buckets"
            />
          </div>

          <div className="rounded-xl border border-line bg-[#f9f9fa] p-4 lg:col-span-2">
            <h3 className="text-sm font-bold text-[#0f141a]">Requests by operation (last 24 hours)</h3>
            <div className="mt-3 space-y-3">
              {reqBreakdown.map((item) => {
                const pct = totalRequests24h > 0 ? (item.count / totalRequests24h) * 100 : 0;
                const width = item.count > 0 ? Math.max(3, (item.count / maxReqCount) * 100) : 0;
                return (
                  <div key={item.label}>
                    <div className="flex items-baseline justify-between text-xs sm:text-sm">
                      <span className="font-medium text-[#0f141a]">{item.label}</span>
                      <span className="text-xs text-muted">
                        <b className="text-[#0f141a]">{formatNumber(item.count)}</b> ({pct.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="mt-1 h-2.5 w-full overflow-hidden rounded-full bg-[#e9ebed]">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${width}%`, backgroundColor: item.color }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            {mpu.uploads > 0 && (
              <p className="mt-4 rounded-lg border border-[#d4a017] bg-[#fffce9] px-3 py-2 text-xs text-[#664900]">
                <b>Cost optimization tip:</b> {mpu.uploads} incomplete multipart upload
                {mpu.uploads === 1 ? "" : "s"} ({formatBytes(mpu.bytes)}) are counting toward your storage quota.
                Configure a lifecycle rule to abort incomplete multipart uploads automatically.
              </p>
            )}
          </div>
        </div>
      </Panel>

      {/* Distribution bars */}
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Storage by AWS Region">
          {overview.byRegion.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">No buckets yet.</p>
          ) : (
            <div className="mt-2 space-y-3">
              {overview.byRegion.map((r, idx) => {
                const pctOfTotal = overview.totalBytes > 0 ? (r.bytes / overview.totalBytes) * 100 : 0;
                const barWidth = r.bytes > 0 ? Math.max(4, (r.bytes / maxRegionBytes) * 100) : 0;
                return (
                  <div key={r.region}>
                    <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                      <span className="font-medium text-[#0f141a]">{regionLabel(r.region)}</span>
                      <span className="text-xs text-muted">
                        {r.buckets} {r.buckets === 1 ? "bucket" : "buckets"} ·{" "}
                        <b className="text-[#0f141a]">{formatBytes(r.bytes)}</b> ({pctOfTotal.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="mt-1 h-2.5 w-full overflow-hidden rounded-full bg-[#e9ebed]">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${barWidth}%`,
                          backgroundColor: CHART_COLORS[idx % CHART_COLORS.length],
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>

        <Panel title="Storage by storage class">
          {(() => {
            const activeClasses = overview.byStorageClass.filter((c) => c.objects > 0 || c.bytes > 0);
            if (activeClasses.length === 0) {
              return <p className="py-6 text-center text-sm text-muted">No objects stored yet.</p>;
            }
            return (
              <div className="mt-2 space-y-3">
                {activeClasses.map((c, idx) => {
                  const pctOfTotal = overview.totalBytes > 0 ? (c.bytes / overview.totalBytes) * 100 : 0;
                  const barWidth = c.bytes > 0 ? Math.max(4, (c.bytes / maxClassBytes) * 100) : 0;
                  return (
                    <div key={c.storageClass}>
                      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                        <span className="font-medium text-[#0f141a]">{storageClassLabel(c.storageClass)}</span>
                        <span className="text-xs text-muted">
                          {formatNumber(c.objects)} {c.objects === 1 ? "object" : "objects"} ·{" "}
                          <b className="text-[#0f141a]">{formatBytes(c.bytes)}</b> ({pctOfTotal.toFixed(1)}%)
                        </span>
                      </div>
                      <div className="mt-1 h-2.5 w-full overflow-hidden rounded-full bg-[#e9ebed]">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${barWidth}%`,
                            backgroundColor: CHART_COLORS[(idx + 1) % CHART_COLORS.length],
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </Panel>
      </div>

      {/* Trends */}
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Total storage trend">
          <LineChart
            series={scaledTotal.series}
            unit={scaledTotal.unit}
            utc
            xAxis="date"
            integerY={scaledTotal.unit === " B"}
            height={200}
            empty="Not enough daily data points yet. Storage trends populate as daily metrics accumulate."
          />
        </Panel>

        <Panel title="Total objects trend">
          <LineChart
            series={[
              {
                label: "Total objects",
                color: CHART_COLORS[1],
                points: aggPoints.map((p) => ({ t: p.t, v: p.objects })),
              },
            ]}
            utc
            xAxis="date"
            integerY
            height={200}
            empty="Not enough daily data points yet. Object count trends populate as daily metrics accumulate."
          />
        </Panel>
      </div>

      {/* Top buckets */}
      <Panel title="Top buckets by storage" count={`(${overview.largestBuckets.length})`}>
        {overview.largestBuckets.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted">No buckets created yet.</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[600px] text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd] text-left">
                  <th className="py-2 pr-4 font-bold">Bucket name</th>
                  <th className="py-2 pr-4 font-bold">AWS Region</th>
                  <th className="py-2 pr-4 font-bold">Objects</th>
                  <th className="py-2 pr-4 font-bold">Total size</th>
                  <th className="py-2 font-bold">Share of account</th>
                </tr>
              </thead>
              <tbody>
                {overview.largestBuckets.map((b) => {
                  const pct = overview.totalBytes > 0 ? (b.bytes / overview.totalBytes) * 100 : 0;
                  return (
                    <tr key={b.name} className="border-b border-line last:border-0">
                      <td className="whitespace-nowrap py-2.5 pr-4">
                        <Link
                          href={bucketHref(b.name)}
                          className="font-semibold text-link underline hover:text-[#065299]"
                        >
                          {b.name}
                        </Link>
                      </td>
                      <td className="whitespace-nowrap py-2.5 pr-4">{regionLabel(b.region)}</td>
                      <td className="whitespace-nowrap py-2.5 pr-4">{formatNumber(b.objects)}</td>
                      <td className="whitespace-nowrap py-2.5 pr-4 font-medium">{formatBytes(b.bytes)}</td>
                      <td className="py-2.5">
                        <div className="flex items-center gap-2">
                          <div className="h-2 w-24 overflow-hidden rounded-full bg-[#e9ebed]">
                            <div
                              className="h-full rounded-full bg-link"
                              style={{ width: `${Math.min(100, pct)}%` }}
                            />
                          </div>
                          <span className="text-xs text-muted">{pct.toFixed(1)}%</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

function StatCard({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-xl border border-line bg-[#f9f9fa] px-4 py-3">
      <div className="text-xs font-bold uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-1 text-2xl font-bold text-[#0f141a]">{value}</div>
      <div className="mt-0.5 text-xs text-muted">{sub}</div>
    </div>
  );
}
