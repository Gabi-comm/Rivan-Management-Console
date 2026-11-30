import "server-only";
import { gzipSync } from "node:zlib";
import { db } from "./db";
import { dataOf } from "./s3-config";
import {
  objects,
  objectView,
  putObjectFromBuffer,
  rawBucket,
  type Account,
  type BucketRow,
} from "./s3-store";
import type { ObjectView } from "./s3-types";

export const csvCell = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;

function fieldValue(object: ObjectView, field: string): unknown {
  const values: Record<string, unknown> = {
    Size: object.sizeBytes,
    LastModifiedDate: new Date(object.lastModified).toISOString(),
    StorageClass: object.storageClass,
    ETag: object.etag,
    IsMultipartUploaded: object.multipartParts !== null,
    ReplicationStatus: object.replicationStatus,
    EncryptionStatus: object.encryption.type,
    ObjectLockRetainUntilDate: object.objectLock.retainUntil
      ? new Date(object.objectLock.retainUntil).toISOString()
      : "",
    ObjectLockMode: object.objectLock.mode,
    ObjectLockLegalHoldStatus: object.objectLock.legalHold ? "ON" : "OFF",
    IntelligentTieringAccessTier: object.tieringTier,
    ChecksumAlgorithm: object.checksum?.algorithm,
    ObjectAccessControlList: Buffer.from(JSON.stringify(object.acl)).toString("base64"),
    ObjectOwner: object.ownerId,
  };
  return values[field] ?? "";
}

export function settleInventory(account: Account, bucket: BucketRow, now: number) {
  const data = dataOf(bucket);
  for (const config of data.inventoryConfigs) {
    const interval = (config.frequency === "Daily" ? 1 : 7) * 86400_000;
    if (!config.enabled || (config.lastDeliveredAt !== null && now < config.lastDeliveredAt + interval))
      continue;
    const destination = rawBucket(config.destinationBucket);
    if (!destination || destination.account_id !== bucket.account_id) continue;
    const rows = objects(bucket.name).filter(
      (r) =>
        r.key.startsWith(config.prefix) &&
        (config.includedVersions === "All" || (r.is_latest && !r.delete_marker)),
    );
    const csv =
      rows
        .map((r) => {
          const object = objectView(r);
          const base: unknown[] = [bucket.name, encodeURIComponent(r.key)];
          if (config.includedVersions === "All")
            base.push(r.version_id ?? "null", !!r.is_latest, !!r.delete_marker);
          return [...base, ...config.fields.map((f) => fieldValue(object, f))].map(csvCell).join(",");
        })
        .join("\n") + "\n";
    const root =
      `${config.destinationPrefix.replace(/\/?$/, "/")}${bucket.name}/${config.id}/${new Date(now).toISOString().replaceAll(":", "-")}/`.replace(
        /^\//,
        "",
      );
    try {
      const compressed = gzipSync(csv);
      const delivered = putObjectFromBuffer(
        account,
        config.destinationBucket,
        `${root}data.csv.gz`,
        compressed,
        { contentType: "application/gzip" },
      );
      putObjectFromBuffer(
        account,
        config.destinationBucket,
        `${root}manifest.json`,
        JSON.stringify({
          sourceBucket: `arn:rivan:s3:::${bucket.name}`,
          destinationBucket: `arn:rivan:s3:::${config.destinationBucket}`,
          version: "2016-11-30",
          creationTimestamp: now,
          fileFormat: "CSV",
          fileSchema: [
            "Bucket",
            "Key",
            ...(config.includedVersions === "All" ? ["VersionId", "IsLatest", "DeleteMarker"] : []),
            ...config.fields,
          ].join(", "),
          files: [
            {
              key: `${root}data.csv.gz`,
              size: compressed.byteLength,
              MD5checksum: delivered.etag.replaceAll('"', ""),
            },
          ],
        }),
        { contentType: "application/json" },
      );
      config.lastDeliveredAt = now;
    } catch {
      /* Retry on the next access after destination or quota is corrected. */
    }
  }
  db.prepare("UPDATE s3_buckets SET data = ? WHERE name = ?").run(JSON.stringify(data), bucket.name);
}
