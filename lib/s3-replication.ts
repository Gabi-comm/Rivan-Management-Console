import "server-only";
import { dataOf, accountNumber } from "./s3-config";
import { canAccess } from "./s3-auth";
import {
  objects,
  detailsOf,
  saveDetails,
  rawBucket,
  copyObject,
  insertObject,
  transaction,
  recordStorage,
  objectView,
  type Account,
  type BucketRow,
  type ObjectRow,
} from "./s3-store";
import { emitEvent } from "./s3-events";
import { S3Error } from "./s3-validation";

export function replicateObject(account: Account, bucket: BucketRow, row: ObjectRow) {
  const rules = dataOf(bucket)
    .replicationRules.filter(
      (r) =>
        r.enabled &&
        row.key.startsWith(r.filter.prefix) &&
        r.filter.tags.every((t) => objectView(row).tags.some((v) => v.key === t.key && v.value === t.value)),
    )
    .sort((a, b) => b.priority - a.priority);
  if (!rules.length) throw new S3Error("No matching replication rule.");
  const details = detailsOf(row);
  if (details.replicationStatus === "REPLICA") return;
  const destinations = new Set<string>();
  for (const rule of rules) {
    if (destinations.has(rule.destinationBucket)) continue;
    destinations.add(rule.destinationBucket);
    if (row.delete_marker && !rule.replicateDeleteMarkers) continue;
    const destination = rawBucket(rule.destinationBucket);
    if (
      !destination ||
      dataOf(destination).versioning !== "Enabled" ||
      accountNumber(destination.account_id) !== rule.destinationAccountId
    )
      throw new S3Error("Destination versioning is not enabled.");
    const source = { id: bucket.account_id, accountId: accountNumber(bucket.account_id) };
    if (
      !canAccess(
        destination,
        row.key,
        row.delete_marker ? "s3:ReplicateDelete" : "s3:ReplicateObject",
        source,
      )
    )
      throw new S3Error("Destination policy does not permit replication.", 403);
    if (row.delete_marker) {
      transaction(() => {
        const replica = insertObject(
          { id: destination.account_id, accountId: accountNumber(destination.account_id) },
          destination,
          row.key,
          null,
          { replica: true },
          [],
        );
        const next = detailsOf(replica);
        next.replicationStatus = "REPLICA";
        saveDetails(replica, next);
        recordStorage(destination);
      });
    } else {
      copyObject(source, row, destination.name, row.key, {
        replica: true,
        replicaOwnerOverride: rule.ownerOverride,
        storageClass: rule.storageClass ?? row.storage_class,
      });
    }
  }
  details.replicationStatus = "COMPLETED";
  details.replicationCompletedAt = Date.now();
  saveDetails(row, details);
}

export function settleReplication(account: Account, bucket: BucketRow) {
  for (const row of objects(bucket.name)) {
    if (detailsOf(row).replicationStatus !== "PENDING") continue;
    try {
      replicateObject(account, bucket, row);
    } catch (error) {
      const details = detailsOf(row);
      details.replicationStatus = "FAILED";
      saveDetails(row, details);
      emitEvent(bucket, objectView(row), "Replication:OperationFailedReplication", "s3.amazonaws.com");
      if (!(error instanceof S3Error)) console.error("S3 replication failed", error);
    }
  }
}

/** RTC counters are computed from durable version state rather than process timers. */
export function replicationMetrics(bucket: BucketRow) {
  return dataOf(bucket)
    .replicationRules.filter((rule) => rule.enabled && rule.rtc)
    .map((rule) => {
      const rows = objects(bucket.name).filter(
        (row) =>
          row.key.startsWith(rule.filter.prefix) &&
          rule.filter.tags.every((tag) =>
            objectView(row).tags.some((value) => value.key === tag.key && value.value === tag.value),
          ),
      );
      const pending = rows.filter((row) => detailsOf(row).replicationStatus === "PENDING");
      return {
        ruleId: rule.id,
        bytesPending: pending.reduce((sum, row) => sum + row.size, 0),
        operationsPending: pending.length,
        failedOperations: rows.filter((row) => detailsOf(row).replicationStatus === "FAILED").length,
        completedOperations: rows.filter((row) => detailsOf(row).replicationStatus === "COMPLETED").length,
        maxLatencyMs: rows.reduce((maximum, row) => {
          const details = detailsOf(row);
          if (!details.replicationStatus || details.replicationStatus === "REPLICA") return maximum;
          return Math.max(maximum, (details.replicationCompletedAt ?? Date.now()) - row.created_at);
        }, 0),
      };
    });
}
