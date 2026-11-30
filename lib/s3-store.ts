import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { db } from "./db";
import { addNotification } from "./console-data";
import { REGIONS } from "./regions";
import { hourlyRate, S3_CLASS_PRICING } from "./pricing";
import { parsePolicy, isPublicPolicy, type PolicyAction } from "./s3-policy";
import { s3EarlyDeletionCost } from "./cost";
import { canonicalUserId, privateAcl, normalizeAcl, publicAcl } from "./s3-acl";
import { accountNumber, dataOf, effectiveBpa, encryptionConfig, type BucketData } from "./s3-config";
import { assertDeletable, defaultLock, emptyLock, validateRetention } from "./s3-object-lock";
import { readable, restoreRequest, accessTier } from "./s3-tiering";
import { lifecycleMatches } from "./s3-lifecycle";
import { applyBucketSettings } from "./s3-bucket-settings";
import { requireAccess, canAccess } from "./s3-auth";
import { emitEvent } from "./s3-events";
import { settleReplication, replicationMetrics } from "./s3-replication";
import { settleInventory } from "./s3-inventory";
import { settleLogs } from "./s3-logging";
import { abortDueMultipart, multipartUsage } from "./s3-multipart";
import { validateWebsite } from "./s3-website";
import { objectUrl } from "./s3-url";
import {
  contentTypeFor,
  maxObjectBytes,
  maxPartBytes,
  copyStoredFile,
  quotaBytes,
  removeFile,
  writeBuffer,
  writeStream,
  type StoredBytes,
} from "./s3-storage";
import {
  DEFAULT_BPA,
  S3Error,
  invalid,
  validateBpa,
  validateBucketName,
  validateKey,
  validateLifecycle,
  validateStorageClass,
  validateTags,
} from "./s3-validation";
import type {
  BucketOp,
  BucketView,
  CreateBucketInput,
  DeleteObjectsInput,
  DeleteObjectsResult,
  ListObjectsResult,
  ObjectOp,
  ObjectView,
  S3Metrics,
  S3Overview,
  StorageClass,
  EncryptionConfig,
  ChecksumAlgorithm,
  CannedAcl,
} from "./s3-types";
import type { Tag } from "./vpc-plan";
export { S3Error } from "./s3-validation";

export type Account = { id: string; accountId: string };

export type BucketRow = {
  name: string;
  account_id: string;
  region: string;
  created_at: number;
  data: string;
};

export type ObjectRow = {
  id: string;
  account_id: string;
  bucket: string;
  key: string;
  version_id: string | null;
  is_latest: number;
  delete_marker: number;
  size: number;
  etag: string;
  content_type: string;
  storage_class: StorageClass;
  metadata: string;
  tags: string;
  file_id: string | null;
  created_at: number;
  noncurrent_since: number | null;
  encrypted: number;
  details: string;
};

export const CLASSES: StorageClass[] = [
  "STANDARD",
  "INTELLIGENT_TIERING",
  "STANDARD_IA",
  "ONEZONE_IA",
  "GLACIER_IR",
  "GLACIER",
  "DEEP_ARCHIVE",
];
const LABELS: Record<StorageClass, string> = {
  STANDARD: "Standard",
  INTELLIGENT_TIERING: "Intelligent-Tiering",
  STANDARD_IA: "Standard-IA",
  ONEZONE_IA: "One Zone-IA",
  GLACIER_IR: "Glacier Instant Retrieval",
  GLACIER: "Glacier Flexible Retrieval",
  DEEP_ARCHIVE: "Glacier Deep Archive",
};
const PRICE: Record<StorageClass, string> = {
  STANDARD: "standard",
  INTELLIGENT_TIERING: "intelligent-tiering",
  STANDARD_IA: "standard-ia",
  ONEZONE_IA: "onezone-ia",
  GLACIER_IR: "glacier-ir",
  GLACIER: "glacier",
  DEEP_ARCHIVE: "deep-archive",
};
export { dataOf } from "./s3-config";

export type ObjectDetails = Pick<
  ObjectView,
  | "systemMetadata"
  | "ownerId"
  | "acl"
  | "encryption"
  | "checksum"
  | "multipartParts"
  | "objectLock"
  | "replicationStatus"
  | "restore"
  | "tieringTier"
  | "lastAccessed"
> & { restoreDays?: number; classSince?: number; replicationCompletedAt?: number; multipartPartDetails?: { partNumber: number; size: number; checksum: string | null }[] };

const SYSTEM_METADATA_KEYS: Record<string, string> = {
  "cache-control": "Cache-Control",
  "content-disposition": "Content-Disposition",
  "content-encoding": "Content-Encoding",
  "content-language": "Content-Language",
  expires: "Expires",
  "x-amz-website-redirect-location": "x-amz-website-redirect-location",
};

function canonicalSystemMetadata(input: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  for (const [k, v] of Object.entries(input)) {
    const canonical = SYSTEM_METADATA_KEYS[k.toLowerCase()];
    if (canonical && typeof v === "string") {
      out[canonical] = v;
    }
  }
  return out;
}

export function detailsOf(row: ObjectRow): ObjectDetails {
  const owner = accountNumber(row.account_id);
  const parsed = JSON.parse(row.details || "{}") as Partial<ObjectDetails>;
  return {
    ownerId: canonicalUserId(owner),
    acl: privateAcl(owner),
    encryption: { type: "SSE-S3", kmsKeyArn: null, bucketKey: false },
    checksum: null,
    multipartParts: null,
    objectLock: emptyLock(),
    replicationStatus: null,
    restore: null,
    tieringTier: row.storage_class === "INTELLIGENT_TIERING" ? "FREQUENT_ACCESS" : null,
    lastAccessed: row.created_at,
    ...parsed,
    systemMetadata: canonicalSystemMetadata(parsed.systemMetadata),
  };
}

export function saveDetails(row: ObjectRow, details: ObjectDetails) {
  row.details = JSON.stringify(details);
  db.prepare("UPDATE s3_objects SET details = ? WHERE id = ?").run(row.details, row.id);
}

export function chargeUsage(accountId: string, amount: number) {
  if (amount <= 0) return;
  const month = new Date().toISOString().slice(0, 7);
  db.prepare(
    "INSERT INTO usage_records VALUES (?, 'S3', ?, ?) ON CONFLICT(account_id, service, month) DO UPDATE SET amount = amount + excluded.amount",
  ).run(accountId, month, amount);
}

function settleBucket(account: Account, name: string) {
  settleS3(account);
  const bucket = rawBucket(name);
  if (bucket && bucket.account_id !== account.id)
    settleS3({ id: bucket.account_id, accountId: accountNumber(bucket.account_id) });
}

function accessible(
  account: Account,
  name: string,
  action: `s3:${string}`,
  key: string | null = null,
  versionId?: string | null,
): BucketRow {
  const bucket = rawBucket(name);
  if (!bucket) throw new S3Error("Bucket not found.", 404);
  requireAccess(bucket, key, action, account, {}, versionId);
  return rawBucket(name)!;
}

/** Run synchronous S3 state changes atomically. */
export function transaction<T>(fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/** Read a bucket by its globally unique name. */
export function rawBucket(name: string): BucketRow | null {
  validateBucketName(name);
  return (db.prepare("SELECT * FROM s3_buckets WHERE name = ?").get(name) as BucketRow | undefined) ?? null;
}

function owned(account: Account, name: string): BucketRow {
  const b = rawBucket(name);
  if (!b || b.account_id !== account.id) {
    throw new S3Error("Bucket not found.", 404);
  }
  return b;
}

export function objects(b: string): ObjectRow[] {
  return db
    .prepare(
      "SELECT * FROM s3_objects WHERE bucket = ? ORDER BY key COLLATE BINARY, created_at DESC, rowid DESC",
    )
    .all(b) as ObjectRow[];
}

/** Read the latest object or an explicitly selected version. */
export function rawObject(bucket: string, key: string, versionId?: string | null): ObjectRow | null {
  validateBucketName(bucket);
  validateKey(key);
  if (
    versionId !== undefined &&
    versionId !== null &&
    (typeof versionId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(versionId))
  ) {
    invalid("versionId", "Invalid version ID.");
  }
  return (
    ((versionId === undefined
      ? db.prepare("SELECT * FROM s3_objects WHERE bucket = ? AND key = ? AND is_latest = 1").get(bucket, key)
      : db
          .prepare("SELECT * FROM s3_objects WHERE bucket = ? AND key = ? AND version_id IS ?")
          .get(bucket, key, versionId)) as ObjectRow | undefined) ?? null
  );
}

export function objectView(r: ObjectRow): ObjectView {
  const details = detailsOf(r);
  return {
    ...details,
    readable: readable(r.storage_class, details.tieringTier, details.restore),
    bucket: r.bucket,
    key: r.key,
    versionId: r.version_id,
    isLatest: !!r.is_latest,
    deleteMarker: !!r.delete_marker,
    sizeBytes: r.size,
    etag: r.etag,
    contentType: r.content_type,
    storageClass: r.storage_class,
    lastModified: r.created_at,
    metadata: JSON.parse(r.metadata),
    tags: JSON.parse(r.tags),
    url: objectUrl(r.bucket, r.key),
    s3Uri: `s3://${r.bucket}/${r.key}`,
    arn: `arn:rivan:s3:::${r.bucket}/${r.key}`,
  };
}

function totals(b: string) {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(CASE WHEN delete_marker = 0 AND is_latest = 1 THEN 1 END) AS
       objects
       FROM s3_objects
       WHERE bucket = ?`,
    )
    .get(b) as { bytes: number; objects: number } | undefined;
  return { bytes: Number(row?.bytes ?? 0), objects: Number(row?.objects ?? 0) };
}

function classBytes(b: string, c: StorageClass) {
  return (
    db
      .prepare(
        `SELECT COALESCE(SUM(MAX(size, ${S3_CLASS_PRICING[c].minimumBytes})), 0) AS n
         FROM s3_objects
         WHERE bucket = ? AND storage_class = ? AND delete_marker = 0`,
      )
      .get(b, c) as { n: number }
  ).n;
}

export function accountBytes(account: Account) {
  return (
    (
      db
        .prepare("SELECT COALESCE(SUM(size), 0) AS n FROM s3_objects WHERE account_id = ?")
        .get(account.id) as {
        n: number;
      }
    ).n + multipartUsage(account).bytes
  );
}

/** Must run in the same transaction as the mutation so bills and metrics never drift. */
function classRate(bucket: BucketRow, storageClass: StorageClass) {
  if (storageClass !== "INTELLIGENT_TIERING")
    return hourlyRate(
      `s3:${PRICE[storageClass]}-gb`,
      bucket.region,
      classBytes(bucket.name, storageClass) / 1024 ** 3,
    );
  return objects(bucket.name)
    .filter((r) => !r.delete_marker && r.storage_class === storageClass)
    .reduce((sum, row) => {
      const tier = detailsOf(row).tieringTier;
      const key =
        tier === "INFREQUENT_ACCESS"
          ? "standard-ia"
          : tier === "ARCHIVE_INSTANT_ACCESS"
            ? "glacier-ir"
            : tier === "ARCHIVE_ACCESS"
              ? "glacier"
              : tier === "DEEP_ARCHIVE_ACCESS"
                ? "deep-archive"
                : "standard";
      return sum + hourlyRate(`s3:${key}-gb`, bucket.region, row.size / 1024 ** 3);
    }, 0);
}

export function recordStorage(b: BucketRow, now = Date.now()) {
  for (const c of CLASSES) {
    const bytes = classBytes(b.name, c),
      type = `S3 ${LABELS[c]} storage`;
    const rate = classRate(b, c);
    const old = db
      .prepare(
        `SELECT id, hourly_rate, started_at
         FROM resources
         WHERE account_id = ? AND service = 'S3' AND name = ? AND type = ? AND stopped_at IS NULL`,
      )
      .get(b.account_id, b.name, type) as { id: string; hourly_rate: number; started_at: number } | undefined;
    if (old && bytes > 0 && old.hourly_rate === rate) {
      continue;
    }
    if (old && bytes > 0 && now - old.started_at < 60_000) {
      db.prepare("UPDATE resources SET hourly_rate = ? WHERE id = ?").run(rate, old.id);
      continue;
    }
    if (old) {
      db.prepare("UPDATE resources SET stopped_at = ?, status = 'deleted' WHERE id = ?").run(now, old.id);
    }
    if (bytes > 0) {
      db.prepare(
        `INSERT INTO resources (id, account_id, service, type, name, region, status, hourly_rate, started_at)
         VALUES (?, ?, 'S3' , ?, ?, ?, 'running' , ?, ?)`,
      ).run(`s3-meter-${randomUUID()}`, b.account_id, type, b.name, b.region, rate, now);
    }
  }
  const t = totals(b.name);
  db.prepare(
    "INSERT INTO s3_metric_events (account_id, bucket, t, bytes, objects) VALUES (?, ?, ?, ?, ?)",
  ).run(b.account_id, b.name, now, t.bytes, t.objects);
}

function bucketView(account: Account, b: BucketRow): BucketView {
  const d = dataOf(b),
    bpa = effectiveBpa(b, d),
    ownerId = accountNumber(b.account_id),
    canonical = canonicalUserId(ownerId),
    isOwner = b.account_id === account.id;
  const policy = d.policy ? parsePolicy(d.policy, b.name) : null;
  const aclPublic = d.objectOwnership !== "BucketOwnerEnforced" && !bpa.ignorePublicAcls && publicAcl(d.acl);
  const access =
    (isPublicPolicy(policy) && !bpa.restrictPublicBuckets) || aclPublic
      ? "Public"
      : Object.values(bpa).some((v) => !v)
        ? "Objects can be public"
        : "Bucket and objects not public";

  if (isOwner) {
    const t = totals(b.name);
    const count = db
      .prepare("SELECT COUNT(*) AS n FROM s3_access_points WHERE json_extract(data, '$.bucket') = ?")
      .get(b.name) as { n: number };
    return {
      ...d,
      name: b.name,
      region: b.region,
      arn: `arn:rivan:s3:::${b.name}`,
      ownerId,
      canonicalUserId: canonical,
      isOwner: true,
      createdAt: b.created_at,
      mfaDelete: "Disabled",
      effectiveBlockPublicAccess: bpa,
      access,
      websiteUrl: d.website ? `/s3-website/${b.name}/` : null,
      objectCount: t.objects,
      versionCount: objects(b.name).filter((o) => !o.delete_marker).length,
      sizeBytes: t.bytes,
      hourlyRate: CLASSES.reduce((n, c) => n + classRate(b, c), 0),
      accessPointCount: Number(count?.n ?? 0),
      replicationMetrics: replicationMetrics(b),
    };
  }

  // Non-owners only see each bucket configuration when their policy grants the matching s3:Get* action.
  const can = (action: PolicyAction) => canAccess(b, null, action, account);
  const canPolicy = can("s3:GetBucketPolicy");
  const canAcl = can("s3:GetBucketAcl");
  const canBpa = can("s3:GetBucketPublicAccessBlock");
  const canWebsite = can("s3:GetBucketWebsite");
  const canReplication = can("s3:GetReplicationConfiguration");
  const canNotifications = can("s3:GetBucketNotification");
  const canAccelerate =
    can("s3:GetBucketAccelerateConfiguration") || can("s3:GetAccelerateConfiguration");

  return {
    name: b.name,
    region: b.region,
    arn: `arn:rivan:s3:::${b.name}`,
    ownerId,
    canonicalUserId: canonical,
    isOwner: false,
    createdAt: b.created_at,
    versioning: can("s3:GetBucketVersioning") ? d.versioning : "Unversioned",
    mfaDelete: "Disabled",
    objectOwnership: can("s3:GetBucketOwnershipControls") ? d.objectOwnership : "BucketOwnerEnforced",
    acl: canAcl ? d.acl : { ownerId: canonical, ownerDisplayName: ownerId, grants: [] },
    encryption: can("s3:GetEncryptionConfiguration")
      ? d.encryption
      : { type: "SSE-S3", kmsKeyArn: null, bucketKey: false },
    blockPublicAccess: canBpa ? d.blockPublicAccess : { ...DEFAULT_BPA },
    effectiveBlockPublicAccess: canBpa ? bpa : { ...DEFAULT_BPA },
    policy: canPolicy ? d.policy : null,
    cors: can("s3:GetBucketCORS") ? d.cors : null,
    access: canPolicy && canAcl && canBpa ? access : "Only authorized users of this account",
    website: canWebsite ? d.website : null,
    websiteUrl: canWebsite && d.website ? `/s3-website/${b.name}/` : null,
    lifecycleRules: can("s3:GetLifecycleConfiguration") ? d.lifecycleRules : [],
    replicationRules: canReplication ? d.replicationRules : [],
    inventoryConfigs: can("s3:GetInventoryConfiguration") ? d.inventoryConfigs : [],
    logging: can("s3:GetBucketLogging") ? d.logging : null,
    notifications: canNotifications ? d.notifications : [],
    eventBridge: canNotifications ? d.eventBridge : false,
    intelligentTiering: can("s3:GetIntelligentTieringConfiguration") ? d.intelligentTiering : [],
    metricsConfigs: can("s3:GetMetricsConfiguration") ? d.metricsConfigs : [],
    objectLock: can("s3:GetBucketObjectLockConfiguration")
      ? d.objectLock
      : { enabled: false, defaultRetention: null },
    transferAcceleration: canAccelerate ? d.transferAcceleration : null,
    requesterPays: can("s3:GetBucketRequestPayment") ? d.requesterPays : false,
    tags: can("s3:GetBucketTagging") ? d.tags : [],
    objectCount: 0,
    versionCount: 0,
    sizeBytes: 0,
    hourlyRate: 0,
    accessPointCount: 0,
    replicationMetrics: canReplication ? replicationMetrics(b) : [],
  };
}

/** Create a globally unique bucket owned by this account. */
export function createBucket(account: Account, input: CreateBucketInput) {
  if (!input || typeof input !== "object") {
    throw new S3Error("Invalid bucket settings.");
  }
  validateBucketName(input.name);
  if (typeof input.versioning !== "boolean") {
    invalid("versioning", "Versioning must be a boolean.");
  }
  if (!REGIONS.some((r) => r.code === input.region)) {
    invalid("region", "Choose a supported region.");
  }
  const defaults = dataOf({ account_id: account.id, data: "{}" });
  const copied = input.copySettingsFrom ? dataOf(owned(account, input.copySettingsFrom)) : null;
  const d: BucketData = {
    ...defaults,
    ...(copied ? { objectOwnership: copied.objectOwnership, encryption: copied.encryption } : {}),
    objectOwnership: input.objectOwnership ?? copied?.objectOwnership ?? "BucketOwnerEnforced",
    encryption: encryptionConfig(
      input.encryption ?? copied?.encryption ?? defaults.encryption,
      input.region,
      account.accountId,
    ),
    objectLock: { enabled: !!input.objectLock, defaultRetention: null },
    versioning: input.versioning || input.objectLock ? "Enabled" : "Unversioned",
    blockPublicAccess: validateBpa(input.blockPublicAccess ?? DEFAULT_BPA),
    policy: null,
    website: null,
    lifecycleRules: [],
    tags: validateTags(input.tags ?? []),
  };
  if (!["BucketOwnerEnforced", "BucketOwnerPreferred", "ObjectWriter"].includes(d.objectOwnership))
    invalid("objectOwnership", "Invalid Object Ownership.");
  transaction(() => {
    const existing = rawBucket(input.name);
    if (existing) {
      invalid(
        "name",
        existing.account_id === account.id
          ? "You already own a bucket with this name"
          : "Bucket name already exists",
      );
    }
    if (
      (
        db.prepare("SELECT COUNT(*) AS n FROM s3_buckets WHERE account_id = ?").get(account.id) as {
          n: number;
        }
      ).n >= 100
    ) {
      invalid("name", "An account can have at most 100 buckets.");
    }
    // A reused global bucket name starts fresh metrics for its new incarnation.
    db.prepare("DELETE FROM s3_metric_events WHERE bucket = ?").run(input.name);
    for (const table of ["s3_events", "s3_request_metrics", "s3_access_logs", "s3_analyzer_archives"]) {
      db.prepare(`DELETE FROM ${table} WHERE bucket = ?`).run(input.name);
    }
    db.prepare(
      "INSERT INTO s3_buckets (name, account_id, region, created_at, data) VALUES (?, ?, ?, ?, ?)",
    ).run(input.name, account.id, input.region, Date.now(), JSON.stringify(d));
    addNotification(account.id, "s3", `Bucket ${input.name} created in ${input.region}.`);
  });
  return { name: input.name };
}

export function removeRow(r: ObjectRow, files: (string | null)[], bypass = false) {
  assertDeletable(detailsOf(r).objectLock, bypass);
  const config = S3_CLASS_PRICING[r.storage_class];
  const b = rawBucket(r.bucket)!;
  const rate = hourlyRate(
    `s3:${PRICE[r.storage_class]}-gb`,
    b.region,
    Math.max(r.size, config.minimumBytes) / 1024 ** 3,
  );
  if (!r.delete_marker)
    chargeUsage(
      r.account_id,
      s3EarlyDeletionCost(rate, detailsOf(r).classSince ?? r.created_at, config.minimumDays, Date.now()),
    );
  db.prepare("DELETE FROM s3_objects WHERE id = ?").run(r.id);
  files.push(r.file_id);
}

function restoreLatest(bucket: string, key: string) {
  const latest = db
    .prepare(
      "SELECT id FROM s3_objects WHERE bucket = ? AND key = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
    )
    .get(bucket, key) as { id: string } | undefined;
  db.prepare("UPDATE s3_objects SET is_latest = 0 WHERE bucket = ? AND key = ?").run(bucket, key);
  if (latest) {
    db.prepare("UPDATE s3_objects SET is_latest = 1, noncurrent_since = NULL WHERE id = ?").run(latest.id);
  }
}

export function insertObject(
  account: Account,
  b: BucketRow,
  key: string,
  stored: StoredBytes | null,
  opts: PutOptions,
  files: (string | null)[],
  now = Date.now(),
): ObjectRow {
  const d = dataOf(b),
    version = d.versioning === "Enabled" ? randomBytes(18).toString("base64url") : null;
  if (version === null) {
    const prev = rawObject(b.name, key, null);
    if (prev) {
      removeRow(prev, files);
    }
  }
  db.prepare(
    `UPDATE s3_objects
     SET is_latest = 0, noncurrent_since = ?
     WHERE bucket = ? AND key = ? AND is_latest = 1`,
  ).run(now, b.name, key);
  const r: ObjectRow = {
    id: randomUUID(),
    account_id: b.account_id,
    bucket: b.name,
    key,
    version_id: version,
    is_latest: 1,
    delete_marker: stored ? 0 : 1,
    size: stored?.size ?? 0,
    etag: stored?.etag ?? '"d41d8cd98f00b204e9800998ecf8427e"',
    content_type: opts.contentType || "application/octet-stream",
    storage_class: opts.storageClass || "STANDARD",
    metadata: JSON.stringify(opts.metadata || {}),
    tags: JSON.stringify(opts.tags || []),
    file_id: stored?.fileId ?? null,
    created_at: now,
    noncurrent_since: null,
    encrypted: stored?.encrypted ? 1 : 0,
    details: "{}",
  };
  db.prepare(
    `INSERT INTO s3_objects (id, account_id, bucket, key, version_id, is_latest, delete_marker, size, etag,
     content_type, storage_class, metadata, tags, file_id, created_at, noncurrent_since)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    r.id,
    r.account_id,
    r.bucket,
    r.key,
    r.version_id,
    r.is_latest,
    r.delete_marker,
    r.size,
    r.etag,
    r.content_type,
    r.storage_class,
    r.metadata,
    r.tags,
    r.file_id,
    r.created_at,
    r.noncurrent_since,
  );
  db.prepare("UPDATE s3_objects SET encrypted = ? WHERE id = ?").run(r.encrypted, r.id);
  const owner = accountNumber(b.account_id);
  const objectOwner =
    d.objectOwnership === "BucketOwnerEnforced" ||
    (d.objectOwnership === "BucketOwnerPreferred" && opts.acl === "bucket-owner-full-control")
      ? owner
      : account.accountId;
  const acl = normalizeAcl(opts.acl ?? "private", objectOwner, owner, effectiveBpa(b, d));
  if (
    d.objectOwnership === "BucketOwnerEnforced" &&
    opts.acl &&
    !["private", "bucket-owner-full-control"].includes(String(opts.acl))
  )
    throw new S3Error("AccessControlListNotSupported: ACLs are disabled.");
  const baseRetention = defaultLock(d.objectLock, now);
  const retention = opts.objectLock
    ? {
        ...baseRetention,
        ...(opts.objectLock.mode ? opts.objectLock : { legalHold: opts.objectLock.legalHold }),
      }
    : baseRetention;
  if (opts.objectLock && !d.objectLock.enabled) throw new S3Error("Object Lock is not enabled.");
  if (opts.objectLock) validateRetention(emptyLock(), retention, false, now);
  saveDetails(r, {
    systemMetadata: opts.systemMetadata ?? {},
    ownerId: canonicalUserId(objectOwner),
    acl,
    encryption: encryptionConfig(opts.encryption ?? d.encryption, b.region, owner),
    checksum:
      opts.checksumAlgorithm && stored?.checksum
        ? {
            algorithm: opts.checksumAlgorithm,
            value: stored.checksum,
            type: opts.multipartParts ? "COMPOSITE" : "FULL_OBJECT",
          }
        : null,
    multipartParts: opts.multipartParts ?? null,
    objectLock: retention,
    replicationStatus: opts.replica
      ? "REPLICA"
      : d.replicationRules.some(
            (rule) =>
              rule.enabled &&
              key.startsWith(rule.filter.prefix) &&
              rule.filter.tags.every((t) =>
                (opts.tags ?? []).some((v) => v.key === t.key && v.value === t.value),
              ),
          )
        ? "PENDING"
        : null,
    restore: null,
    tieringTier: r.storage_class === "INTELLIGENT_TIERING" ? "FREQUENT_ACCESS" : null,
    lastAccessed: now,
  });
  return r;
}

function deleteOne(
  account: Account,
  b: BucketRow,
  key: string,
  versionId: string | null | undefined,
  files: (string | null)[],
  bypass = false,
) {
  validateKey(key);
  if (versionId !== undefined) {
    const r = rawObject(b.name, key, versionId);
    if (r) {
      removeRow(r, files, bypass);
      if (r.is_latest) {
        restoreLatest(b.name, key);
      }
    }
    return { key, versionId, deleteMarker: !!r?.delete_marker };
  }
  if (dataOf(b).versioning !== "Unversioned") {
    const r = insertObject(account, b, key, null, {}, files);
    return { key, versionId: r.version_id, deleteMarker: true };
  }
  const r = rawObject(b.name, key);
  if (r) {
    removeRow(r, files, bypass);
  }
  return { key, versionId: null, deleteMarker: false };
}

/** Apply validated settings or empty an owned bucket. */
export function updateBucket(account: Account, name: string, op: BucketOp) {
  settleS3(account);
  const files: (string | null)[] = [];
  transaction(() => {
    const b = owned(account, name),
      d = dataOf(b);
    if (!op || typeof op !== "object") {
      throw new S3Error("Invalid bucket operation.");
    }
    switch (op.op) {
      case "versioning":
        if (
          !["Enabled", "Suspended"].includes(op.status) ||
          (d.versioning === "Unversioned" && op.status === "Suspended")
        ) {
          invalid(
            "status",
            "Enable versioning before suspending it. Versioning cannot return to Unversioned.",
          );
        }
        if (d.objectLock.enabled && op.status === "Suspended")
          throw new S3Error("Object Lock requires versioning to remain enabled.");
        d.versioning = op.status;
        break;
      case "tags":
        d.tags = validateTags(op.tags);
        break;
      case "block-public-access":
        d.blockPublicAccess = validateBpa(op.settings);
        d.publicAccessBlockConfigured = !op.deleted;
        break;
      case "policy": {
        if (op.policy !== null) {
          const p = parsePolicy(op.policy, name);
          if (effectiveBpa(b, d).blockPublicPolicy && isPublicPolicy(p)) {
            throw new S3Error(
              "Block Public Access: blockPublicPolicy prevents saving a public bucket policy.",
              403,
            );
          }
        }
        d.policy = op.policy;
        break;
      }
      case "website":
        d.website = validateWebsite(op.website);
        break;
      case "lifecycle":
        d.lifecycleRules = validateLifecycle(op.rules);
        break;
      case "empty":
        for (const r of objects(name)) {
          removeRow(r, files);
        }
        recordStorage(b);
        break;
      default:
        if (!applyBucketSettings(b, d, op)) invalid("op", "Unknown bucket operation.");
    }
    db.prepare("UPDATE s3_buckets SET data = ? WHERE name = ?").run(JSON.stringify(d), name);
    addNotification(
      account.id,
      "s3",
      op.op === "empty" ? `Bucket ${name} emptied.` : `Bucket ${name}: ${op.op} settings updated.`,
    );
  });
  files.forEach(removeFile);
}

/** Delete an owned bucket after all versions and markers are removed. */
export function deleteBucket(account: Account, name: string) {
  settleS3(account);
  transaction(() => {
    const b = owned(account, name);
    if (objects(name).length) {
      throw new S3Error("Bucket must be empty, including all versions and delete markers.");
    }
    recordStorage(b);
    if (db.prepare("SELECT 1 FROM s3_multipart WHERE bucket = ?").get(name))
      throw new S3Error("Abort incomplete multipart uploads before deleting the bucket.");
    db.prepare("DELETE FROM s3_access_points WHERE json_extract(data, '$.bucket') = ?").run(name);
    db.prepare("DELETE FROM s3_buckets WHERE name = ?").run(name);
    addNotification(account.id, "s3", `Bucket ${name} deleted.`);
  });
}

/** Settle lifecycle rules and list this account's buckets. */
export function listBucketViews(account: Account): BucketView[] {
  settleS3(account);
  return (
    db
      .prepare("SELECT * FROM s3_buckets WHERE account_id = ? ORDER BY created_at DESC, rowid DESC")
      .all(account.id) as BucketRow[]
  ).map((b) => bucketView(account, b));
}

/** Return an owned bucket's settings and current storage totals. */
export function getBucketView(account: Account, name: string): BucketView | null {
  settleS3(account);
  const b = rawBucket(name);
  if (b) settleS3({ id: b.account_id, accountId: accountNumber(b.account_id) });
  return b && canAccess(b, null, "s3:ListBucket", account) ? bucketView(account, rawBucket(name)!) : null;
}

/** List owned bucket names and regions for integration selectors. */
export function bucketNamesForAccount(account: Account): { name: string; region: string }[] {
  return listBucketViews(account).map(({ name, region }) => ({ name, region }));
}

/** Return an owned object's metadata after lifecycle settlement. */
export function getObjectView(
  account: Account,
  bucket: string,
  key: string,
  versionId?: string | null,
): ObjectView | null {
  settleBucket(account, bucket);
  accessible(
    account,
    bucket,
    versionId === undefined ? "s3:GetObject" : "s3:GetObjectVersion",
    key,
    versionId,
  );
  const o = rawObject(bucket, key, versionId);
  return o ? objectView(o) : null;
}

/** List every retained version and delete marker for an owned key. */
export function listObjectVersions(account: Account, bucket: string, key: string): ObjectView[] {
  settleBucket(account, bucket);
  accessible(account, bucket, "s3:ListBucketVersions");
  validateKey(key);
  return objects(bucket)
    .filter((o) => o.key === key)
    .map(objectView);
}

/** List owned objects and folders with stable prefix-bound pagination. */
export function listObjects(
  account: Account,
  bucket: string,
  opts: { prefix?: string; versions?: boolean; token?: string | null; limit?: number; search?: string },
): ListObjectsResult {
  settleBucket(account, bucket);
  const b = rawBucket(bucket);
  if (!b) throw new S3Error("Bucket not found.", 404);
  requireAccess(b, null, opts.versions ? "s3:ListBucketVersions" : "s3:ListBucket", account, {
    "s3:prefix": opts.prefix ?? "",
    "s3:delimiter": "/",
    "s3:max-keys": opts.limit ?? 1000,
  });
  const prefix = opts.prefix ?? "";
  if (
    typeof prefix !== "string" ||
    Buffer.byteLength(prefix) > 1024 ||
    /[\u0000-\u001f\u007f]/.test(prefix)
  ) {
    invalid("prefix", "Invalid prefix.");
  }
  const limit = opts.limit ?? 1000;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    invalid("limit", "Limit must be 1–1000.");
  }
  type Entry = { sort: string; folder?: string; object?: ObjectRow };
  const entries: Entry[] = [],
    seen = new Set<string>();
  for (const r of objects(bucket)) {
    if (
      !r.key.startsWith(prefix) ||
      (opts.search && !r.key.toLowerCase().includes(opts.search.toLowerCase())) ||
      (!opts.versions && (!r.is_latest || r.delete_marker))
    ) {
      continue;
    }
    const slash = r.key.indexOf("/", prefix.length);
    if (slash >= 0) {
      const folder = r.key.slice(0, slash + 1);
      if (!seen.has(folder)) {
        seen.add(folder);
        entries.push({ sort: `${folder}\0folder`, folder });
      }
    } else {
      entries.push({ sort: `${r.key}\0${r.id}`, object: r });
    }
  }
  // Source rows are lexicographic, with versions newest first per key.
  let offset = 0;
  if (opts.token) {
    let token: { bucket: string; prefix: string; versions: boolean; last: string };
    try {
      token = JSON.parse(Buffer.from(opts.token, "base64url").toString());
    } catch {
      invalid("token", "Invalid continuation token.");
    }
    if (
      token.bucket !== bucket ||
      token.prefix !== prefix ||
      token.versions !== !!opts.versions ||
      typeof token.last !== "string"
    ) {
      invalid("token", "Continuation token does not match this listing.");
    }
    const i = entries.findIndex((e) => e.sort === token.last);
    if (i < 0) {
      invalid("token", "Listing changed; refresh to start again.");
    }
    offset = i + 1;
  }
  const page = entries.slice(offset, offset + limit);
  return {
    bucket,
    prefix,
    folders: page
      .filter((e) => e.folder)
      .map((e) => ({ prefix: e.folder!, name: e.folder!.slice(prefix.length, -1) })),
    objects: page.filter((e) => e.object).map((e) => objectView(e.object!)),
    nextToken:
      offset + page.length < entries.length
        ? Buffer.from(
            JSON.stringify({ bucket, prefix, versions: !!opts.versions, last: page.at(-1)!.sort }),
          ).toString("base64url")
        : null,
  };
}

export type PutOptions = {
  contentType?: string;
  storageClass?: StorageClass;
  metadata?: Record<string, string>;
  tags?: Tag[];
  systemMetadata?: Record<string, string>;
  encryption?: EncryptionConfig;
  checksumAlgorithm?: ChecksumAlgorithm;
  expectedChecksum?: string;
  acl?: CannedAcl | import("./s3-types").Acl;
  objectLock?: ObjectView["objectLock"];
  ifMatch?: string;
  ifNoneMatch?: string;
  multipartParts?: number;
  replica?: boolean;
  replicaOwnerOverride?: boolean;
};

export function putOptions(key: string, opts: PutOptions): PutOptions {
  const metadata = opts.metadata ?? {};
  if (
    !metadata ||
    typeof metadata !== "object" ||
    Array.isArray(metadata) ||
    Object.entries(metadata).some(
      ([k, v]) => !/^[A-Za-z0-9_-]{1,128}$/.test(k) || typeof v !== "string" || /[\r\n\u0000]/.test(v),
    ) ||
    Buffer.byteLength(JSON.stringify(metadata)) > 2048
  ) {
    invalid("metadata", "Metadata must use valid header keys and string values, up to 2 KB total.");
  }
  let contentType = opts.contentType;
  let systemMetadata: Record<string, string> | undefined;
  if (opts.systemMetadata !== undefined) {
    if (
      !opts.systemMetadata ||
      typeof opts.systemMetadata !== "object" ||
      Array.isArray(opts.systemMetadata) ||
      Buffer.byteLength(JSON.stringify(opts.systemMetadata)) > 8192
    ) {
      invalid("systemMetadata", "Invalid system metadata.");
    }
    systemMetadata = {};
    for (const [k, v] of Object.entries(opts.systemMetadata)) {
      if (typeof v !== "string" || /[\r\n\u0000]/.test(v)) {
        invalid("systemMetadata", "Invalid system metadata.");
      }
      const lower = k.toLowerCase();
      if (lower === "content-type") {
        if (v) contentType = v;
        continue;
      }
      const canonical = SYSTEM_METADATA_KEYS[lower];
      if (!canonical) {
        invalid("systemMetadata", "Invalid system metadata.");
      }
      if (canonical === "x-amz-website-redirect-location" && v && !/^([/]|https?:[/][/])/.test(v)) {
        invalid("systemMetadata", "Website redirects require an absolute path or HTTP(S) URL.");
      }
      systemMetadata[canonical] = v;
    }
  }
  if (
    opts.checksumAlgorithm &&
    !["CRC32", "CRC32C", "CRC64NVME", "SHA1", "SHA256"].includes(opts.checksumAlgorithm)
  )
    invalid("checksum", "Unsupported checksum.");
  return {
    ...opts,
    metadata,
    ...(systemMetadata !== undefined ? { systemMetadata } : {}),
    contentType: contentTypeFor(key, contentType),
    storageClass: validateStorageClass(opts.storageClass ?? "STANDARD"),
    tags: validateTags(opts.tags ?? [], 10),
  };
}

export function availableBytes(account: Account, b: BucketRow, key: string) {
  const current = b;
  return (
    quotaBytes() -
    accountBytes({ id: b.account_id, accountId: accountNumber(b.account_id) }) +
    (dataOf(current).versioning !== "Enabled" ? (rawObject(b.name, key, null)?.size ?? 0) : 0)
  );
}

export function commitPut(
  account: Account,
  name: string,
  key: string,
  stored: StoredBytes,
  opts: PutOptions,
) {
  opts = putOptions(key, opts);
  const files: (string | null)[] = [];
  try {
    const result = transaction(() => {
      const b = accessible(account, name, "s3:PutObject", key);
      const current = rawObject(name, key);
      if (
        (opts.ifNoneMatch === "*" && current && !current.delete_marker) ||
        (opts.ifMatch && (!current || current.etag !== opts.ifMatch))
      )
        throw new S3Error("PreconditionFailed", 412);
      if (stored.size > availableBytes(account, b, key)) {
        throw new S3Error("Account storage quota exceeded.", 413);
      }
      const row = insertObject(account, b, key, stored, opts, files);
      recordStorage(b);
      addNotification(account.id, "s3", `Object s3://${name}/${key} uploaded (${stored.size} bytes).`);
      const view = objectView(row);
      if (!opts.replica)
        emitEvent(
          b,
          view,
          opts.multipartParts ? "ObjectCreated:CompleteMultipartUpload" : "ObjectCreated:Put",
          account.accountId,
        );
      return view;
    });
    files.forEach(removeFile);
    return result;
  } catch (e) {
    removeFile(stored.fileId);
    throw e;
  }
}

/** Stream an upload to disk, then commit metadata and metering. */
export async function putObjectStream(
  account: Account,
  bucket: string,
  key: string,
  body: ReadableStream<Uint8Array> | null,
  opts: PutOptions = {},
): Promise<ObjectView> {
  settleBucket(account, bucket);
  const b = accessible(account, bucket, "s3:PutObject", key);
  validateKey(key);
  opts = putOptions(key, opts);
  const stored = await writeStream(body, () => availableBytes(account, b, key), {
    algorithm: opts.checksumAlgorithm,
    expected: opts.expectedChecksum,
  });
  return commitPut(account, bucket, key, stored, opts);
}

/** Store a small integration payload with the usual quota and versioning rules. */
export function putObjectFromBuffer(
  account: Account,
  bucket: string,
  key: string,
  body: Buffer | string,
  opts: PutOptions = {},
): ObjectView {
  settleBucket(account, bucket);
  const b = accessible(account, bucket, "s3:PutObject", key);
  validateKey(key);
  const options = putOptions(key, opts),
    bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  return commitPut(account, bucket, key, writeBuffer(bytes, availableBytes(account, b, key)), options);
}

/** Delete requested objects or versions and report per-object failures. */
export function deleteObjects(
  account: Account,
  bucket: string,
  input: DeleteObjectsInput,
): DeleteObjectsResult {
  settleBucket(account, bucket);
  if (!rawBucket(bucket)) throw new S3Error("Bucket not found.", 404);
  if (!input || !Array.isArray(input.objects) || !input.objects.length || input.objects.length > 1000) {
    invalid("objects", "Select 1–1000 objects.");
  }
  const out: DeleteObjectsResult = { deleted: [], errors: [] };
  for (const item of input.objects) {
    const files: (string | null)[] = [];
    try {
      const result = transaction(() => {
        const b = accessible(
          account,
          bucket,
          item?.versionId === undefined ? "s3:DeleteObject" : "s3:DeleteObjectVersion",
          item?.key,
          item?.versionId,
        );
        const bypass = !!input.bypassGovernanceRetention && b.account_id === account.id;
        const result = deleteOne(account, b, item?.key, item?.versionId, files, bypass);
        emitEvent(
          b,
          {
            bucket,
            key: item.key,
            versionId: result.versionId,
            sizeBytes: 0,
            etag: null,
          } as unknown as ObjectView,
          result.deleteMarker ? "ObjectRemoved:DeleteMarkerCreated" : "ObjectRemoved:Delete",
          account.accountId,
        );
        recordStorage(b);
        return result;
      });
      files.forEach(removeFile);
      out.deleted.push(result);
    } catch (e) {
      if (!(e instanceof S3Error)) {
        throw e;
      }
      out.errors.push({ key: item?.key ?? "", versionId: item?.versionId, code: e.code, message: e.message });
    }
  }
  return out;
}

/** Rewrite an object with independent encrypted bytes and normal version semantics. */
export function copyObject(
  account: Account,
  source: ObjectRow,
  targetBucket: string,
  targetKey: string,
  overrides: PutOptions = {},
) {
  if (!source.file_id || source.delete_marker) throw new S3Error("Object not found.", 404);
  const details = detailsOf(source);
  if (!readable(source.storage_class, details.tieringTier, details.restore) && !overrides.replica)
    throw new S3Error("InvalidObjectState: restore the archived object first.", 403);
  const target = accessible(
    account,
    targetBucket,
    overrides.replica ? "s3:ReplicateObject" : "s3:PutObject",
    targetKey,
  );
  validateKey(targetKey);
  const stored = copyStoredFile(
    source.file_id,
    !!source.encrypted,
    availableBytes(account, target, targetKey),
    overrides.checksumAlgorithm ?? details.checksum?.algorithm,
  );
  if (overrides.replica) {
    stored.etag = source.etag;
    const files: (string | null)[] = [];
    try {
      const row = transaction(() => {
        const r = insertObject(
          { id: target.account_id, accountId: accountNumber(target.account_id) },
          target,
          targetKey,
          stored,
          {
            contentType: source.content_type,
            storageClass: source.storage_class,
            metadata: JSON.parse(source.metadata),
            tags: JSON.parse(source.tags),
            systemMetadata: details.systemMetadata,
            ...overrides,
          },
          files,
        );
        const copied = detailsOf(r);
        copied.objectLock = details.objectLock;
        copied.checksum = details.checksum;
        copied.multipartParts = details.multipartParts;
        copied.multipartPartDetails = details.multipartPartDetails;
        if (!overrides.replicaOwnerOverride && dataOf(target).objectOwnership !== "BucketOwnerEnforced") {
          copied.ownerId = details.ownerId;
          copied.acl = details.acl;
        }
        copied.replicationStatus = "REPLICA";
        saveDetails(r, copied);
        recordStorage(target);
        return r;
      });
      files.forEach(removeFile);
      return objectView(row);
    } catch (e) {
      removeFile(stored.fileId);
      throw e;
    }
  }
  return commitPut(account, targetBucket, targetKey, stored, {
    contentType: source.content_type,
    storageClass: source.storage_class,
    metadata: JSON.parse(source.metadata),
    tags: JSON.parse(source.tags),
    systemMetadata: details.systemMetadata,
    checksumAlgorithm: details.checksum?.algorithm,
    ...overrides,
  });
}

/** Apply object operations through the same policy and lock checks as HTTP requests. */
export async function objectOperation(account: Account, bucket: string, op: ObjectOp): Promise<ObjectView> {
  settleBucket(account, bucket);
  if (!op || typeof op !== "object") throw new S3Error("Invalid object operation.");
  const versionId = "versionId" in op ? op.versionId : undefined;
  let action: `s3:${string}` = (
    {
      tags: "s3:PutObjectTagging",
      "storage-class": "s3:PutObject",
      copy: "s3:GetObject",
      move: "s3:GetObject",
      metadata: "s3:PutObject",
      encryption: "s3:PutObject",
      acl: "s3:PutObjectAcl",
      restore: "s3:RestoreObject",
      retention: "s3:PutObjectRetention",
      "legal-hold": "s3:PutObjectLegalHold",
    } as const
  )[op.op];
  if (!action) invalid("op", "Unknown object operation.");
  if (op.op === "tags" && op.delete) action = "s3:DeleteObjectTagging";
  if (versionId !== undefined) {
    if (action === "s3:GetObject") action = "s3:GetObjectVersion";
    if (action === "s3:PutObjectAcl") action = "s3:PutObjectVersionAcl";
    if (action === "s3:PutObjectTagging") action = "s3:PutObjectVersionTagging";
    if (action === "s3:DeleteObjectTagging") action = "s3:DeleteObjectVersionTagging";
  }
  const b = accessible(account, bucket, action, op.key, versionId);
  const r = rawObject(bucket, op.key, "versionId" in op ? op.versionId : undefined);
  if (!r || r.delete_marker || !r.file_id) throw new S3Error("Object not found.", 404);
  const details = detailsOf(r);
  if (op.op === "copy" || op.op === "move") {
    requireAccess(
      b,
      op.key,
      versionId === undefined ? "s3:GetObject" : "s3:GetObjectVersion",
      account,
      {},
      versionId,
    );
    const result = copyObject(
      account,
      r,
      op.targetBucket,
      op.targetKey,
      op.op === "copy"
        ? {
            storageClass: op.storageClass ?? r.storage_class,
            metadata: op.metadataDirective === "REPLACE" ? (op.metadata ?? {}) : JSON.parse(r.metadata),
            systemMetadata:
              op.metadataDirective === "REPLACE" ? (op.systemMetadata ?? {}) : details.systemMetadata,
            tags: op.tags ?? JSON.parse(r.tags),
            ...op.copyOptions,
          }
        : {},
    );
    if (op.op === "move") {
      const removed = deleteObjects(account, bucket, { objects: [{ key: op.key }] });
      if (removed.errors.length) throw new S3Error(removed.errors[0].message, 403);
    }
    emitEvent(rawBucket(op.targetBucket)!, result, "ObjectCreated:Copy", account.accountId);
    return result;
  }
  if (["metadata", "encryption", "storage-class"].includes(op.op)) {
    requireAccess(
      b,
      op.key,
      versionId === undefined ? "s3:GetObject" : "s3:GetObjectVersion",
      account,
      {},
      versionId,
    );
    const overrides: PutOptions =
      op.op === "metadata"
        ? { metadata: op.metadata, systemMetadata: op.systemMetadata }
        : op.op === "encryption"
          ? { encryption: op.encryption }
          : op.op === "storage-class"
            ? { storageClass: validateStorageClass(op.storageClass) }
            : {};
    return copyObject(
      account,
      r,
      bucket,
      op.key,
      putOptions(op.key, {
        contentType: r.content_type,
        storageClass: r.storage_class,
        metadata: JSON.parse(r.metadata),
        systemMetadata: details.systemMetadata,
        tags: JSON.parse(r.tags),
        ...overrides,
      }),
    );
  }
  transaction(() => {
    switch (op.op) {
      case "tags":
        db.prepare("UPDATE s3_objects SET tags = ? WHERE id = ?").run(
          JSON.stringify(validateTags(op.tags, 10)),
          r.id,
        );
        emitEvent(b, objectView(r), "ObjectTagging:Put", account.accountId);
        break;
      case "acl":
        if (dataOf(b).objectOwnership === "BucketOwnerEnforced")
          throw new S3Error("AccessControlListNotSupported: ACLs are disabled.");
        emitEvent(b, objectView(r), "ObjectAcl:Put", account.accountId);
        details.acl = normalizeAcl(
          op.acl,
          details.acl.ownerDisplayName,
          accountNumber(b.account_id),
          effectiveBpa(b, dataOf(b)),
        );
        break;
      case "restore":
        details.restore = restoreRequest(
          r.storage_class,
          details.tieringTier,
          op.days,
          op.tier,
          details.restore,
        );
        details.restoreDays = op.days;
        emitEvent(b, objectView(r), "ObjectRestore:Post", account.accountId);
        break;
      case "retention": {
        if (!dataOf(b).objectLock.enabled) throw new S3Error("Object Lock is not enabled.");
        if (op.bypassGovernanceRetention) requireAccess(b, op.key, "s3:BypassGovernanceRetention", account, {}, versionId);
        const next = { ...details.objectLock, mode: op.mode, retainUntil: op.retainUntil };
        validateRetention(
          details.objectLock,
          next,
          !!op.bypassGovernanceRetention && account.id === b.account_id,
        );
        details.objectLock = next;
        break;
      }
      case "legal-hold":
        if (!dataOf(b).objectLock.enabled || typeof op.legalHold !== "boolean")
          throw new S3Error("Object Lock is not enabled or invalid legal hold.");
        details.objectLock.legalHold = op.legalHold;
        break;
      default:
        invalid("op", "Unknown object operation.");
    }
    saveDetails(r, details);
  });
  return objectView(rawObject(bucket, op.key, r.version_id)!);
}
const settlingAccounts = new Set<string>();

/** Correctness depends on access-driven settlement, never process timers. */
export function settleS3(account: Account, now = Date.now()) {
  if (settlingAccounts.has(account.id)) return;
  settlingAccounts.add(account.id);
  try {
    const buckets = db
      .prepare(
        `SELECT * FROM s3_buckets b WHERE account_id = ? OR EXISTS (
      SELECT 1 FROM json_each(b.data, '$.replicationRules') rule
      WHERE json_extract(rule.value, '$.destinationAccountId') = ? AND json_extract(rule.value, '$.enabled') = 1
    )`,
      )
      .all(account.id, account.accountId) as BucketRow[];
    for (const b of buckets) {
      const foreign = b.account_id !== account.id;
      if (foreign && settlingAccounts.has(b.account_id)) continue;
      if (foreign) settlingAccounts.add(b.account_id);
      try {
        const bucketAccount = { id: b.account_id, accountId: accountNumber(b.account_id) };
        const data = dataOf(b);
        const rules = data.lifecycleRules.filter((r) => r.enabled);
        const files: (string | null)[] = [];
        transaction(() => {
          let changed = false;
          for (const row of objects(b.name)) {
            const details = detailsOf(row);
            if (
              details.restore?.ongoing &&
              details.restore.readyAt !== null &&
              now >= details.restore.readyAt
            ) {
              details.restore = {
                ...details.restore,
                ongoing: false,
                expiresAt: details.restore.readyAt + (details.restoreDays ?? 1) * 86400_000,
                readyAt: null,
              };
              emitEvent(b, objectView(row), "ObjectRestore:Completed", "s3.amazonaws.com");
            }
            if (details.restore?.expiresAt && now >= details.restore.expiresAt) {
              details.restore = null;
              emitEvent(b, objectView(row), "ObjectRestore:Delete", "s3.amazonaws.com");
            }
            if (row.storage_class === "INTELLIGENT_TIERING" && row.size >= 128 * 1024) {
              const tier = accessTier(
                (now - (details.lastAccessed ?? row.created_at)) / 86400_000,
                data.intelligentTiering,
                objectView(row),
              );
              if (tier !== details.tieringTier) {
                changed = true;
                emitEvent(b, objectView(row), "IntelligentTiering", "s3.amazonaws.com");
              }
              details.tieringTier = tier;
            }
            saveDetails(row, details);
            const matching = rules.filter((rule) => lifecycleMatches(rule, objectView(row)));
            const due = (days: number | null, start: number) =>
              days !== null && now >= start + days * 86400_000;
            if (row.delete_marker) {
              if (
                row.is_latest &&
                matching.some((r) => r.expiredObjectDeleteMarker) &&
                !objects(b.name).some((o) => o.key === row.key && o.id !== row.id)
              ) {
                removeRow(row, files);
                changed = true;
              }
              continue;
            }
            const noncurrent = objects(b.name).filter(
              (o) => o.key === row.key && !o.is_latest && !o.delete_marker,
            );
            const newer = Math.max(
              0,
              noncurrent.findIndex((o) => o.id === row.id),
            );
            try {
              if (
                !row.is_latest &&
                matching.some(
                  (rule) =>
                    rule.noncurrentExpiration &&
                    due(rule.noncurrentExpiration.noncurrentDays, row.noncurrent_since ?? row.created_at) &&
                    newer >= (rule.noncurrentExpiration.newerNoncurrentVersions ?? 0),
                )
              ) {
                removeRow(row, files);
                emitEvent(b, objectView(row), "LifecycleExpiration:Delete", "s3.amazonaws.com");
                changed = true;
                continue;
              }
              if (row.is_latest && matching.some((rule) => due(rule.expirationDays, row.created_at))) {
                deleteOne(bucketAccount, b, row.key, undefined, files);
                emitEvent(
                  b,
                  objectView(row),
                  data.versioning === "Unversioned"
                    ? "LifecycleExpiration:Delete"
                    : "LifecycleExpiration:DeleteMarkerCreated",
                  "s3.amazonaws.com",
                );
                changed = true;
                continue;
              }
            } catch (error) {
              if (!(error instanceof S3Error) || error.status !== 403) throw error;
            }
            // AWS does not transition objects smaller than 128 KiB.
            if (row.size < 128 * 1024) continue;
            const transitions = matching
              .flatMap((rule) =>
                row.is_latest
                  ? rule.transitions
                      .filter((t) => due(t.days, row.created_at))
                      .map((t) => ({ age: t.days, storageClass: t.storageClass }))
                  : rule.noncurrentTransitions
                      .filter(
                        (t) =>
                          due(t.noncurrentDays, row.noncurrent_since ?? row.created_at) &&
                          newer >= (t.newerNoncurrentVersions ?? 0),
                      )
                      .map((t) => ({ age: t.noncurrentDays, storageClass: t.storageClass })),
              )
              .sort((a, b) => b.age - a.age);
            if (transitions[0] && transitions[0].storageClass !== row.storage_class) {
              db.prepare("UPDATE s3_objects SET storage_class = ? WHERE id = ?").run(
                transitions[0].storageClass,
                row.id,
              );
              details.classSince = now;
              saveDetails(row, details);
              emitEvent(b, objectView(row), "LifecycleTransition", "s3.amazonaws.com");
              changed = true;
            }
          }
          if (changed) recordStorage(b, now);
        });
        files.forEach(removeFile);
        abortDueMultipart(b, rules, now);
        settleReplication(bucketAccount, b);
        settleInventory(bucketAccount, b, now);
        settleLogs(bucketAccount, b, now);
      } finally {
        if (foreign) settlingAccounts.delete(b.account_id);
      }
    }
  } finally {
    settlingAccounts.delete(account.id);
  }
}

/** Summarize this account's storage, quota and regional costs. */
export function s3Overview(account: Account): S3Overview {
  const buckets = listBucketViews(account),
    byRegion = new Map<string, { region: string; buckets: number; bytes: number }>();
  for (const b of buckets) {
    const r = byRegion.get(b.region) ?? { region: b.region, buckets: 0, bytes: 0 };
    r.buckets++;
    r.bytes += b.sizeBytes;
    byRegion.set(b.region, r);
  }
  return {
    buckets: buckets.length,
    objects: buckets.reduce((n, b) => n + b.objectCount, 0),
    totalBytes: buckets.reduce((n, b) => n + b.sizeBytes, 0),
    hourlyRate: buckets.reduce((n, b) => n + b.hourlyRate, 0),
    byRegion: [...byRegion.values()],
    byStorageClass: CLASSES.map((c) => {
      const t = db
        .prepare(
          `SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS objects
           FROM s3_objects
           WHERE account_id = ? AND storage_class = ? AND delete_marker = 0`,
        )
        .get(account.id, c) as { bytes: number; objects: number } | undefined;
      return { storageClass: c, bytes: Number(t?.bytes ?? 0), objects: Number(t?.objects ?? 0) };
    }),
    largestBuckets: [...buckets]
      .sort((a, b) => b.sizeBytes - a.sizeBytes)
      .slice(0, 10)
      .map((b) => ({ name: b.name, region: b.region, bytes: b.sizeBytes, objects: b.objectCount })),
    quotaBytes: quotaBytes(),
    maxObjectBytes: maxObjectBytes(),
    maxPartBytes: maxPartBytes(),
    requests24h: overviewRequests(account),
    incompleteMultipartUploads: multipartUsage(account),
  };
}

/** Build daily storage and object-count series from recorded events. */
export function s3Metrics(account: Account): S3Metrics {
  const now = Date.now(),
    day = 86400_000,
    today = Math.floor(now / day) * day;
  return {
    buckets: listBucketViews(account).map((b) => ({
      name: b.name,
      region: b.region,
      points: Array.from({ length: 14 }, (_, i) => {
        const t = today - (13 - i) * day,
          end = Math.min(now, t + day - 1);
        const event = db
          .prepare(
            `SELECT bytes, objects
             FROM s3_metric_events
             WHERE account_id = ? AND bucket = ? AND t <= ?
             ORDER BY t DESC, id DESC LIMIT 1`,
          )
          .get(account.id, b.name, end) as { bytes: number; objects: number } | undefined;
        return { t, bytes: event?.bytes ?? 0, objects: event?.objects ?? 0 };
      }),
    })),
  };
}

/** List owned S3 gateway endpoints in the selected region. */
export function s3GatewayEndpoints(
  account: Account,
  region: string,
): { id: string; vpcId: string; vpcName: string; routeTableIds: string[] }[] {
  const rows = db
    .prepare(
      `SELECT e.id, e.vpc_id, e.data, v.name AS vpc_name
       FROM vpc_resources e LEFT JOIN vpc_resources v ON v.id = e.vpc_id AND v.account_id = e.account_id
       WHERE e.account_id = ? AND e.region = ? AND e.type = 'endpoint'`,
    )
    .all(account.id, region) as { id: string; vpc_id: string; vpc_name: string | null; data: string }[];
  return rows
    .filter((r) => {
      const d = JSON.parse(r.data);
      return (
        d.serviceName === `com.rivan.${region}.s3` && (d.endpointType === "Gateway" || d.type === "Gateway")
      );
    })
    .map((r) => ({
      id: r.id,
      vpcId: r.vpc_id,
      vpcName: r.vpc_name || r.vpc_id,
      routeTableIds: JSON.parse(r.data).routeTableIds ?? [],
    }));
}

function overviewRequests(account: Account): S3Overview["requests24h"] {
  const rows = db
    .prepare(
      "SELECT m.data FROM s3_request_metrics m JOIN s3_buckets b ON b.name = m.bucket WHERE b.account_id = ? AND m.filter_id = 'EntireBucket' AND m.t >= ?",
    )
    .all(account.id, Date.now() - 86400_000) as { data: string }[];
  const result = { get: 0, put: 0, delete: 0, list: 0, head: 0, bytesDownloaded: 0, bytesUploaded: 0 };
  for (const row of rows) {
    const p = JSON.parse(row.data);
    result.get += p.getRequests;
    result.put += p.putRequests;
    result.delete += p.deleteRequests;
    result.list += p.listRequests;
    result.head += p.headRequests;
    result.bytesDownloaded += p.bytesDownloaded;
    result.bytesUploaded += p.bytesUploaded;
  }
  return result;
}
