import "server-only";
import { normalizeAcl } from "./s3-acl";
import { accountNumber, effectiveBpa, encryptionConfig, type BucketData } from "./s3-config";
import { parseCors } from "./s3-cors";
import { rawBucket, dataOf, type BucketRow } from "./s3-store";
import { S3Error, validateKey, validateStorageClass, validateTags } from "./s3-validation";
import type { BucketOp } from "./s3-types";

function uniqueIds(items: { id: string }[]) {
  if (
    !Array.isArray(items) ||
    items.length > 100 ||
    items.some((i) => !i || typeof i.id !== "string" || !i.id || i.id.length > 255) ||
    new Set(items.map((i) => i.id)).size !== items.length
  )
    throw new S3Error("Use at most 100 configurations with unique IDs.");
}

/** Validate the configuration families that do not mutate stored object bytes. */
export function applyBucketSettings(bucket: BucketRow, data: BucketData, op: BucketOp): boolean {
  const owner = accountNumber(bucket.account_id);
  switch (op.op) {
    case "encryption":
      data.encryption = encryptionConfig(op.encryption, bucket.region, owner);
      return true;
    case "object-ownership":
      if (!["BucketOwnerEnforced", "BucketOwnerPreferred", "ObjectWriter"].includes(op.objectOwnership))
        throw new S3Error("Invalid Object Ownership setting.");
      data.objectOwnership = op.objectOwnership;
      data.ownershipControlsConfigured = !op.deleted;
      return true;
    case "acl":
      if (data.objectOwnership === "BucketOwnerEnforced")
        throw new S3Error("AccessControlListNotSupported: ACLs are disabled.");
      data.acl = normalizeAcl(op.acl, owner, owner, effectiveBpa(bucket, data));
      return true;
    case "cors":
      parseCors(op.cors);
      data.cors = op.cors;
      return true;
    case "object-lock": {
      const config = op.config;
      if (!config || typeof config.enabled !== "boolean" || (data.objectLock.enabled && !config.enabled))
        throw new S3Error("Object Lock cannot be disabled once enabled.");
      if (config.enabled && data.versioning !== "Enabled")
        throw new S3Error("Enable versioning before enabling Object Lock.");
      const r = config.defaultRetention;
      if (
        r &&
        (!["GOVERNANCE", "COMPLIANCE"].includes(r.mode) ||
          (r.days === null) === (r.years === null) ||
          !Number.isInteger(r.days ?? r.years) ||
          (r.days ?? r.years ?? 0) < 1)
      )
        throw new S3Error("Specify retention mode and either positive days or years.");
      data.objectLock = config;
      return true;
    }
    case "replication":
      uniqueIds(op.rules);
      if (op.rules.length && data.versioning !== "Enabled")
        throw new S3Error("Replication requires versioning.");
      if (new Set(op.rules.map((r) => r.priority)).size !== op.rules.length)
        throw new S3Error("Replication priorities must be unique.");
      if (op.role !== undefined) data.replicationRole = op.role;
      data.replicationRules = op.rules.map((r) => {
        const destination = rawBucket(r.destinationBucket);
        if (!destination || destination.name === bucket.name || dataOf(destination).versioning !== "Enabled")
          throw new S3Error("Choose another versioned destination bucket.");
        if (
          typeof r.enabled !== "boolean" ||
          !Number.isInteger(r.priority) ||
          r.priority < 0 ||
          !r.filter ||
          typeof r.filter.prefix !== "string"
        )
          throw new S3Error("Invalid replication rule.");
        validateTags(r.filter.tags, 10);
        if (r.storageClass !== null) validateStorageClass(r.storageClass);
        return { ...r, destinationAccountId: accountNumber(destination.account_id) };
      });
      return true;
    case "inventory":
      uniqueIds(op.configs);
      data.inventoryConfigs = op.configs.map((c) => {
        const dest = rawBucket(c.destinationBucket);
        if (
          !dest ||
          dest.account_id !== bucket.account_id ||
          !["Daily", "Weekly"].includes(c.frequency) ||
          !["Current", "All"].includes(c.includedVersions) ||
          c.format !== "CSV" ||
          typeof c.prefix !== "string" ||
          typeof c.destinationPrefix !== "string" ||
          !Array.isArray(c.fields)
        )
          throw new S3Error("Invalid inventory destination or configuration.");
        if (c.destinationPrefix) validateKey(c.destinationPrefix);
        return {
          ...c,
          lastDeliveredAt: data.inventoryConfigs.find((old) => old.id === c.id)?.lastDeliveredAt ?? null,
        };
      });
      return true;
    case "logging":
      if (op.logging) {
        const dest = rawBucket(op.logging.targetBucket);
        if (
          !dest ||
          dest.account_id !== bucket.account_id ||
          dest.region !== bucket.region ||
          dest.name === bucket.name ||
          typeof op.logging.targetPrefix !== "string"
        )
          throw new S3Error("Logging requires another bucket in the same account and region.");
        if (op.logging.targetPrefix) validateKey(op.logging.targetPrefix);
      }
      data.logging = op.logging;
      return true;
    case "notifications":
      uniqueIds(op.notifications);
      for (const n of op.notifications) {
        if (
          !Array.isArray(n.events) ||
          !n.events.length ||
          n.events.some(
            (e) =>
              !/^s3:(ObjectCreated|ObjectRemoved|ObjectRestore|Replication|LifecycleExpiration|LifecycleTransition|IntelligentTiering|ObjectTagging|ObjectAcl)(:|$)/.test(
                e,
              ),
          ) ||
          typeof n.prefix !== "string" ||
          typeof n.suffix !== "string" ||
          !["SNS", "SQS", "Lambda"].includes(n.destination?.type) ||
          !/^arn:(aws|rivan):/.test(n.destination?.arn)
        )
          throw new S3Error("Invalid notification configuration.");
      }
      if (typeof op.eventBridge !== "boolean") throw new S3Error("Invalid EventBridge setting.");
      data.notifications = op.notifications;
      data.eventBridge = op.eventBridge;
      return true;
    case "intelligent-tiering":
      uniqueIds(op.configs);
      for (const c of op.configs) {
        validateTags(c.filter.tags, 10);
        if (
          typeof c.filter.prefix !== "string" ||
          typeof c.enabled !== "boolean" ||
          (c.archiveAccessDays !== null &&
            (!Number.isInteger(c.archiveAccessDays) ||
              c.archiveAccessDays < 90 ||
              c.archiveAccessDays > 730)) ||
          (c.deepArchiveAccessDays !== null &&
            (!Number.isInteger(c.deepArchiveAccessDays) ||
              c.deepArchiveAccessDays < 180 ||
              c.deepArchiveAccessDays > 730)) ||
          (c.archiveAccessDays !== null &&
            c.deepArchiveAccessDays !== null &&
            c.archiveAccessDays >= c.deepArchiveAccessDays)
        )
          throw new S3Error("Invalid Intelligent-Tiering configuration.");
      }
      data.intelligentTiering = op.configs;
      return true;
    case "metrics":
      uniqueIds(op.configs);
      for (const c of op.configs) {
        if (!c.filter || typeof c.filter.prefix !== "string") throw new S3Error("Invalid metrics filter.");
        validateTags(c.filter.tags, 10);
      }
      data.metricsConfigs = op.configs;
      return true;
    case "transfer-acceleration":
      if (
        !["Enabled", "Suspended"].includes(op.status) ||
        (op.status === "Enabled" && bucket.name.includes("."))
      )
        throw new S3Error("Acceleration requires a bucket name without dots.");
      data.transferAcceleration = op.status;
      return true;
    case "requester-pays":
      if (typeof op.enabled !== "boolean") throw new S3Error("Invalid Requester Pays setting.");
      data.requesterPays = op.enabled;
      return true;
    default:
      return false;
  }
}
