import "server-only";
import { randomUUID } from "node:crypto";
import { db } from "./db";
import { dataOf } from "./s3-config";
import { glob } from "./s3-policy";
import type { BucketRow, Account } from "./s3-store";
import type { ObjectView, S3EventRecord } from "./s3-types";

export function emitEvent(
  bucket: BucketRow,
  object: ObjectView,
  event: string,
  requester: string,
  sourceIp: string | null = null,
) {
  const data = dataOf(bucket);
  const destinations = data.notifications
    .filter(
      (n) =>
        object.key.startsWith(n.prefix) &&
        object.key.endsWith(n.suffix) &&
        n.events.some((e) => glob(e, `s3:${event}`)),
    )
    .map((n) => n.destination.arn);
  if (data.eventBridge) destinations.push("EventBridge");
  if (!destinations.length) return;
  const record: S3EventRecord = {
    id: randomUUID(),
    bucket: bucket.name,
    eventName: event,
    key: object.key,
    versionId: object.versionId,
    size: object.sizeBytes,
    etag: object.etag,
    requester,
    sourceIp,
    destinations,
    time: Date.now(),
  };
  db.prepare("INSERT INTO s3_events VALUES (?, ?, ?, ?)").run(
    record.id,
    bucket.name,
    record.time,
    JSON.stringify(record),
  );
  db.prepare(
    "DELETE FROM s3_events WHERE bucket = ? AND id NOT IN (SELECT id FROM s3_events WHERE bucket = ? ORDER BY time DESC, rowid DESC LIMIT 1000)",
  ).run(bucket.name, bucket.name);
}

export function eventHistory(account: Account, bucket: string, limit = 100): S3EventRecord[] {
  if (!db.prepare("SELECT 1 FROM s3_buckets WHERE name = ? AND account_id = ?").get(bucket, account.id))
    return [];
  const rows = db
    .prepare("SELECT data FROM s3_events WHERE bucket = ? ORDER BY time DESC, rowid DESC LIMIT ?")
    .all(bucket, Math.min(1000, Math.max(1, limit))) as { data: string }[];
  return rows.map((r) => JSON.parse(r.data));
}
