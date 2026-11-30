import "server-only";
import { db } from "./db";
import { dataOf } from "./s3-config";
import type { BucketRow, Account } from "./s3-store";
import type { S3RequestMetricPoint, S3RequestMetrics } from "./s3-types";

export function requestMetric(
  bucket: BucketRow,
  method: string,
  status: number,
  key: string,
  uploaded: number,
  downloaded: number,
  latency: number,
  accessPoint: string | null = null,
) {
  const now = Date.now();
  const t = Math.floor(now / 60_000) * 60_000;
  const configs = dataOf(bucket).metricsConfigs;
  const filters = new Set([
    "EntireBucket",
    ...configs
      .filter(
        (c) =>
          key.startsWith(c.filter.prefix) && (!c.filter.accessPoint || c.filter.accessPoint === accessPoint),
      )
      .map((c) => c.id),
  ]);
  const object = db
    .prepare("SELECT tags FROM s3_objects WHERE bucket = ? AND key = ? AND is_latest = 1")
    .get(bucket.name, key) as { tags: string } | undefined;
  const tags = object ? (JSON.parse(object.tags) as { key: string; value: string }[]) : [];
  for (const filter of filters) {
    const config = configs.find((c) => c.id === filter);
    if (
      filter !== "EntireBucket" &&
      config?.filter.tags.some((t) => !tags.some((v) => v.key === t.key && v.value === t.value))
    )
      continue;
    const row = db
      .prepare("SELECT data FROM s3_request_metrics WHERE bucket = ? AND filter_id = ? AND t = ?")
      .get(bucket.name, filter, t) as { data: string } | undefined;
    const point: S3RequestMetricPoint = row
      ? JSON.parse(row.data)
      : {
          t,
          allRequests: 0,
          getRequests: 0,
          putRequests: 0,
          deleteRequests: 0,
          headRequests: 0,
          listRequests: 0,
          postRequests: 0,
          bytesDownloaded: 0,
          bytesUploaded: 0,
          errors4xx: 0,
          errors5xx: 0,
          firstByteLatencyMs: 0,
          totalRequestLatencyMs: 0,
        };
    const count = point.allRequests;
    point.allRequests++;
    const field = (
      {
        GET: "getRequests",
        PUT: "putRequests",
        DELETE: "deleteRequests",
        HEAD: "headRequests",
        POST: "postRequests",
        LIST: "listRequests",
      } as const
    )[method as "GET"];
    if (field) point[field]++;
    point.bytesUploaded += uploaded;
    point.bytesDownloaded += downloaded;
    if (status >= 400 && status < 500) point.errors4xx++;
    if (status >= 500) point.errors5xx++;
    point.firstByteLatencyMs = (point.firstByteLatencyMs * count + latency) / point.allRequests;
    point.totalRequestLatencyMs = (point.totalRequestLatencyMs * count + latency) / point.allRequests;
    db.prepare(
      "INSERT INTO s3_request_metrics VALUES (?, ?, ?, ?) ON CONFLICT(bucket, filter_id, t) DO UPDATE SET data = excluded.data",
    ).run(bucket.name, filter, t, JSON.stringify(point));
  }
  db.prepare("DELETE FROM s3_request_metrics WHERE t < ?").run(now - 86400_000);
}

export function requestMetrics(
  account: Account,
  bucket: string,
  filterId = "EntireBucket",
  hours = 3,
): S3RequestMetrics {
  const rows = db
    .prepare("SELECT data FROM s3_request_metrics WHERE bucket = ? AND filter_id = ? AND t >= ? ORDER BY t")
    .all(bucket, filterId, Date.now() - Math.min(24, Math.max(1, hours)) * 3600_000) as { data: string }[];
  return { bucket, filterId, points: rows.map((r) => JSON.parse(r.data)) };
}
