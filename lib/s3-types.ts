/**
 * Shapes shared by the S3 store (server), the S3 API routes and the S3 pages (client).
 * Types only: safe to import anywhere.
 *
 * Work order F4 (AWS S3 parity) extends this file. It is the contract between the
 * backend (lib/s3-*.ts, app/api/s3/**) and the console UI (components/s3/**).
 * See docs/workorders/F4-s3-parity.md.
 */

import type { Tag } from "./vpc-plan";

// ---------------- Enums ----------------

export type StorageClass =
  | "STANDARD"
  | "INTELLIGENT_TIERING"
  | "STANDARD_IA"
  | "ONEZONE_IA"
  | "GLACIER_IR"
  | "GLACIER" // S3 Glacier Flexible Retrieval: must be restored before GET
  | "DEEP_ARCHIVE"; // S3 Glacier Deep Archive: must be restored before GET

export type Versioning = "Unversioned" | "Enabled" | "Suspended";
export type ObjectOwnership = "BucketOwnerEnforced" | "BucketOwnerPreferred" | "ObjectWriter";
export type ChecksumAlgorithm = "CRC32" | "CRC32C" | "CRC64NVME" | "SHA1" | "SHA256";
export type CannedAcl =
  | "private"
  | "public-read"
  | "public-read-write"
  | "authenticated-read"
  | "bucket-owner-read"
  | "bucket-owner-full-control";
export type RestoreTier = "Expedited" | "Standard" | "Bulk";
export type ObjectLockMode = "GOVERNANCE" | "COMPLIANCE";
export type ReplicationStatus = "PENDING" | "COMPLETED" | "FAILED" | "REPLICA";
/** Intelligent-Tiering access tier of an INTELLIGENT_TIERING object. */
export type TieringTier =
  | "FREQUENT_ACCESS"
  | "INFREQUENT_ACCESS"
  | "ARCHIVE_INSTANT_ACCESS"
  | "ARCHIVE_ACCESS"
  | "DEEP_ARCHIVE_ACCESS";

export type S3EventType =
  | "s3:ObjectCreated:*"
  | "s3:ObjectCreated:Put"
  | "s3:ObjectCreated:Post"
  | "s3:ObjectCreated:Copy"
  | "s3:ObjectCreated:CompleteMultipartUpload"
  | "s3:ObjectRemoved:*"
  | "s3:ObjectRemoved:Delete"
  | "s3:ObjectRemoved:DeleteMarkerCreated"
  | "s3:ObjectRestore:*"
  | "s3:ObjectRestore:Post"
  | "s3:ObjectRestore:Completed"
  | "s3:ObjectRestore:Delete"
  | "s3:Replication:*"
  | "s3:LifecycleExpiration:*"
  | "s3:LifecycleTransition"
  | "s3:IntelligentTiering"
  | "s3:ObjectTagging:*"
  | "s3:ObjectAcl:Put";

// ---------------- Bucket configuration ----------------

export type BlockPublicAccess = {
  blockPublicAcls: boolean;
  ignorePublicAcls: boolean;
  /** Reject bucket policies that grant public access. */
  blockPublicPolicy: boolean;
  /** Ignore public grants in the bucket policy when serving anonymous requests. */
  restrictPublicBuckets: boolean;
};

/** Server-side encryption. Every object is always encrypted at rest on disk (AES-256). */
export type EncryptionConfig = {
  type: "SSE-S3" | "SSE-KMS" | "DSSE-KMS";
  /** SSE-KMS / DSSE-KMS only: the AWS managed key arn:rivan:kms:<region>:<acct>:alias/aws/s3. */
  kmsKeyArn: string | null;
  bucketKey: boolean;
};

export type AclGrantee =
  | { type: "CanonicalUser"; id: string; displayName: string } // id = 64-hex canonical user ID
  | { type: "Group"; group: "AllUsers" | "AuthenticatedUsers" | "LogDelivery" };
export type AclPermission = "FULL_CONTROL" | "READ" | "WRITE" | "READ_ACP" | "WRITE_ACP";
export type AclGrant = { grantee: AclGrantee; permission: AclPermission };
export type Acl = { ownerId: string; ownerDisplayName: string; grants: AclGrant[] };

export type LifecycleFilter = {
  prefix: string; // "" = whole bucket
  tags: Tag[]; // all must match
  objectSizeGreaterThan: number | null; // bytes
  objectSizeLessThan: number | null; // bytes
};

export type LifecycleRule = {
  id: string; // rule name, unique per bucket
  enabled: boolean;
  filter: LifecycleFilter;
  /** Transition current versions N days after creation. */
  transitions: { days: number; storageClass: StorageClass }[];
  /** Expire current versions N days after creation (null = off). */
  expirationDays: number | null;
  /** Remove delete markers that have no noncurrent versions left. */
  expiredObjectDeleteMarker: boolean;
  /** Transition noncurrent versions N days after they become noncurrent. */
  noncurrentTransitions: { noncurrentDays: number; storageClass: StorageClass; newerNoncurrentVersions: number | null }[];
  /** Permanently delete noncurrent versions (keep the newest `newerNoncurrentVersions`). */
  noncurrentExpiration: { noncurrentDays: number; newerNoncurrentVersions: number | null } | null;
  /** Abort incomplete multipart uploads N days after initiation (null = off). */
  abortIncompleteMultipartDays: number | null;
};

export type RoutingRule = {
  condition: { keyPrefixEquals?: string; httpErrorCodeReturnedEquals?: string } | null;
  redirect: {
    hostName?: string;
    protocol?: "http" | "https";
    replaceKeyPrefixWith?: string;
    replaceKeyWith?: string;
    httpRedirectCode?: string;
  };
};

export type WebsiteConfig =
  | {
      mode: "host";
      indexDocument: string;
      errorDocument: string | null;
      /** AWS console JSON shape (Condition/Redirect PascalCase) is accepted on input. */
      routingRules: RoutingRule[];
    }
  | { mode: "redirect"; hostName: string; protocol: "http" | "https" | null };

/** AWS-shaped CORS rule (the console edits it as JSON text with PascalCase keys). */
export type CorsRule = {
  id?: string;
  allowedOrigins: string[];
  allowedMethods: ("GET" | "PUT" | "POST" | "DELETE" | "HEAD")[];
  allowedHeaders: string[];
  exposeHeaders: string[];
  maxAgeSeconds: number | null;
};

export type ObjectLockConfig = {
  enabled: boolean; // once enabled it can never be disabled; requires versioning
  defaultRetention: { mode: ObjectLockMode; days: number | null; years: number | null } | null;
};

export type ReplicationRule = {
  id: string;
  priority: number;
  enabled: boolean;
  filter: { prefix: string; tags: Tag[] };
  destinationBucket: string; // may be owned by another Rivan account
  destinationAccountId: string; // filled by the server (12-digit)
  storageClass: StorageClass | null; // null = same as source
  replicateDeleteMarkers: boolean;
  /** Change replica ownership to the destination bucket owner. */
  ownerOverride: boolean;
  /** Replication Time Control + replication metrics. */
  rtc: boolean;
};

export type InventoryField =
  | "Size"
  | "LastModifiedDate"
  | "StorageClass"
  | "ETag"
  | "IsMultipartUploaded"
  | "ReplicationStatus"
  | "EncryptionStatus"
  | "ObjectLockRetainUntilDate"
  | "ObjectLockMode"
  | "ObjectLockLegalHoldStatus"
  | "IntelligentTieringAccessTier"
  | "ChecksumAlgorithm"
  | "ObjectAccessControlList"
  | "ObjectOwner";

export type InventoryConfig = {
  id: string;
  enabled: boolean;
  prefix: string; // source filter
  destinationBucket: string; // same account
  destinationPrefix: string;
  frequency: "Daily" | "Weekly";
  includedVersions: "Current" | "All";
  format: "CSV";
  fields: InventoryField[];
  lastDeliveredAt: number | null; // server-managed
};

export type LoggingConfig = { targetBucket: string; targetPrefix: string } | null;

/**
 * Event notification. SNS/SQS/Lambda destinations are stored and every matching event is
 * recorded in the bucket's event history with that destination; delivery to the target
 * service starts once that Rivan service exists. EventBridge (bucket toggle) is delivered
 * to the event history immediately.
 */
export type NotificationConfig = {
  id: string;
  events: S3EventType[];
  prefix: string;
  suffix: string;
  destination: { type: "SNS" | "SQS" | "Lambda"; arn: string };
};

export type IntelligentTieringConfig = {
  id: string;
  enabled: boolean;
  filter: { prefix: string; tags: Tag[] };
  archiveAccessDays: number | null; // 90–730
  deepArchiveAccessDays: number | null; // 180–730
};

/** CloudWatch request metrics filter; "EntireBucket" is the default filter id. */
export type MetricsConfig = { id: string; filter: { prefix: string; tags: Tag[]; accessPoint: string | null } };

/** "Access" column of the buckets list, computed from Block Public Access + policy + ACL + access points. */
export type BucketAccess = "Bucket and objects not public" | "Objects can be public" | "Public" | "Only authorized users of this account";

export type BucketView = {
  name: string; // globally unique across every Rivan account
  region: string;
  arn: string; // arn:rivan:s3:::name
  ownerId: string; // 12-digit account ID
  canonicalUserId: string; // 64-hex canonical user ID of the owner
  /** True when the viewing account owns this bucket; false for cross-account viewers. */
  isOwner?: boolean;
  createdAt: number;
  versioning: Versioning;
  mfaDelete: "Disabled";
  objectOwnership: ObjectOwnership;
  acl: Acl; // only editable when objectOwnership !== "BucketOwnerEnforced"
  encryption: EncryptionConfig;
  blockPublicAccess: BlockPublicAccess; // bucket-level settings as saved
  /** Bucket OR account Block Public Access (what is enforced). */
  effectiveBlockPublicAccess: BlockPublicAccess;
  policy: string | null; // bucket policy JSON as saved
  cors: string | null; // CORS JSON as saved (AWS console shape)
  access: BucketAccess;
  website: WebsiteConfig | null;
  /** Absolute website endpoint path, e.g. /s3-website/my-bucket/ (null when hosting is off). */
  websiteUrl: string | null;
  lifecycleRules: LifecycleRule[];
  replicationRules: ReplicationRule[];
  replicationRole?: string | null;
  inventoryConfigs: InventoryConfig[];
  logging: LoggingConfig;
  notifications: NotificationConfig[];
  eventBridge: boolean;
  intelligentTiering: IntelligentTieringConfig[];
  metricsConfigs: MetricsConfig[];
  objectLock: ObjectLockConfig;
  transferAcceleration: "Enabled" | "Suspended" | null; // null = never configured
  requesterPays: boolean;
  tags: Tag[];
  objectCount: number; // current (latest, non-delete-marker) objects
  versionCount: number; // every stored version incl. noncurrent, excl. delete markers
  sizeBytes: number; // bytes of every stored version (what is billed)
  hourlyRate: number; // current storage price per hour
  accessPointCount: number;
  /** Lazy Replication Time Control counters for enabled RTC rules. */
  replicationMetrics?: {
    ruleId: string;
    bytesPending: number;
    operationsPending: number;
    failedOperations: number;
    completedOperations: number;
    maxLatencyMs: number;
  }[];
};

// ---------------- Objects ----------------

export type ObjectRestore = {
  /** True while the restore is running. */
  ongoing: boolean;
  tier: RestoreTier;
  requestedAt: number;
  /** When the temporary copy becomes readable (ongoing) or null once done. */
  readyAt: number | null;
  /** When the temporary copy expires (set once ready). */
  expiresAt: number | null;
};

export type ObjectView = {
  bucket: string;
  key: string;
  versionId: string | null; // null when the object was written while unversioned ("null" version)
  isLatest: boolean;
  deleteMarker: boolean;
  sizeBytes: number;
  etag: string; // quoted MD5 hex, or "<md5-of-part-md5s>-<parts>" for multipart uploads
  contentType: string;
  storageClass: StorageClass;
  lastModified: number;
  metadata: Record<string, string>; // user metadata (x-rivan-meta-*)
  /** System-defined metadata (Cache-Control, Content-Disposition, Content-Encoding, Content-Language, Expires, x-amz-website-redirect-location). */
  systemMetadata: Record<string, string>;
  tags: Tag[];
  ownerId: string; // canonical user ID of the object owner
  acl: Acl;
  encryption: { type: "SSE-S3" | "SSE-KMS" | "DSSE-KMS"; kmsKeyArn: string | null; bucketKey: boolean };
  checksum: { algorithm: ChecksumAlgorithm; value: string; type: "FULL_OBJECT" | "COMPOSITE" } | null;
  multipartParts: number | null; // part count when created by multipart upload
  objectLock: { mode: ObjectLockMode | null; retainUntil: number | null; legalHold: boolean };
  replicationStatus: ReplicationStatus | null;
  restore: ObjectRestore | null; // GLACIER / DEEP_ARCHIVE only
  /** False for GLACIER/DEEP_ARCHIVE objects without a completed restore. */
  readable: boolean;
  tieringTier: TieringTier | null; // INTELLIGENT_TIERING only
  lastAccessed: number | null;
  /** Object URL (works anonymously only when the bucket policy/ACL makes it public). */
  url: string; // /s3/<bucket>/<encoded key>
  s3Uri: string; // s3://bucket/key
  arn: string; // arn:rivan:s3:::bucket/key
};

export type FolderView = { prefix: string; name: string };

/** GET /api/s3/buckets/[bucket]/objects?prefix=&versions=1&token=&search= */
export type ListObjectsResult = {
  bucket: string;
  prefix: string;
  folders: FolderView[];
  objects: ObjectView[]; // with versions=1: every version and delete marker, newest first per key
  nextToken: string | null;
};

/** GET /api/s3/buckets/[bucket]/folder-size?prefix= ("Calculate total size"). */
export type FolderSize = { prefix: string; objects: number; bytes: number };

// ---------------- Account level ----------------

/** Storage Lens style account snapshot (S3 landing page). */
export type S3Overview = {
  buckets: number;
  objects: number;
  totalBytes: number;
  hourlyRate: number;
  byRegion: { region: string; buckets: number; bytes: number }[];
  byStorageClass: { storageClass: StorageClass; bytes: number; objects: number }[];
  largestBuckets: { name: string; region: string; bytes: number; objects: number }[];
  quotaBytes: number; // per-account storage limit for the lab VM
  maxObjectBytes: number; // per-object upload limit (multipart and single PUT)
  maxPartBytes: number; // per-request body limit (single PUT or one multipart part)
  /** Requests in the last 24 hours (Storage Lens activity metrics). */
  requests24h: { get: number; put: number; delete: number; list: number; head: number; bytesDownloaded: number; bytesUploaded: number };
  incompleteMultipartUploads: { uploads: number; bytes: number };
};

/** CloudWatch S3 storage metrics (daily points, newest last). */
export type S3MetricPoint = { t: number; bytes: number; objects: number };
export type S3Metrics = { buckets: { name: string; region: string; points: S3MetricPoint[] }[] };

/** CloudWatch S3 request metrics (per-minute points, newest last) for one filter. */
export type S3RequestMetricPoint = {
  t: number;
  allRequests: number;
  getRequests: number;
  putRequests: number;
  deleteRequests: number;
  headRequests: number;
  listRequests: number;
  postRequests: number;
  bytesDownloaded: number;
  bytesUploaded: number;
  errors4xx: number;
  errors5xx: number;
  firstByteLatencyMs: number; // average
  totalRequestLatencyMs: number; // average
};
/** GET /api/s3/buckets/[bucket]/request-metrics?filter=EntireBucket&hours=3 */
export type S3RequestMetrics = { bucket: string; filterId: string; points: S3RequestMetricPoint[] };

/** GET/PUT /api/s3/account-settings */
export type S3AccountSettings = { blockPublicAccess: BlockPublicAccess; canonicalUserId: string; accountId: string };

export type AccessPointView = {
  name: string; // unique per account+region, 3–50 chars
  bucket: string;
  bucketAccountId: string;
  accountId: string;
  region: string;
  alias: string; // "<name>-<random>-s3alias": usable anywhere a bucket name is accepted
  arn: string; // arn:rivan:s3:<region>:<acct>:accesspoint/<name>
  networkOrigin: "Internet" | "VPC";
  vpcId: string | null;
  blockPublicAccess: BlockPublicAccess;
  policy: string | null;
  access: "Not public" | "Public";
  createdAt: number;
};

/** IAM Access Analyzer for S3. */
export type AccessAnalyzerFinding = {
  bucket: string;
  region: string;
  access: "Public" | "Shared";
  sharedThrough: ("Bucket policy" | "Bucket ACL" | "Access point")[];
  externalAccounts: string[]; // 12-digit account IDs granted access
  publicActions: string[]; // e.g. ["s3:GetObject"]
  blockPublicAccessOn: boolean;
  status: "Active" | "Archived";
  updatedAt: number;
};

export type BatchOperation =
  | { type: "Copy"; destinationBucket: string; prefix: string; storageClass: StorageClass | null }
  | { type: "ReplaceTags"; tags: Tag[] }
  | { type: "DeleteTags" }
  | { type: "ReplaceAcl"; acl: CannedAcl }
  | { type: "Restore"; days: number; tier: RestoreTier }
  | { type: "ObjectLockRetention"; mode: ObjectLockMode; retainUntil: number; bypassGovernanceRetention?: boolean }
  | { type: "ObjectLockLegalHold"; legalHold: boolean }
  | { type: "Replicate" }; // S3 Batch Replication of existing objects

export type BatchManifest =
  | { type: "CSV"; bucket: string; key: string } // rows: bucket,key[,versionId]
  | { type: "Generated"; bucket: string; prefix: string; includedVersions: "Current" | "All"; storageClasses: StorageClass[]; createdAfter: number | null; createdBefore: number | null; replicationStatus: ReplicationStatus | "NONE" | null };

export type BatchJobStatus =
  | "New"
  | "Preparing"
  | "Suspended" // awaiting confirmation
  | "Ready"
  | "Active"
  | "Pausing"
  | "Paused"
  | "Complete"
  | "Cancelling"
  | "Cancelled"
  | "Failing"
  | "Failed";

export type BatchJobView = {
  rest?: { clientRequestToken: string; requestHash: string; requestXml: string };
  id: string; // 36-char UUID
  region: string;
  description: string;
  priority: number;
  status: BatchJobStatus;
  operation: BatchOperation;
  manifest: BatchManifest;
  report: { bucket: string; prefix: string; scope: "AllTasks" | "FailedTasksOnly" } | null;
  requireConfirmation: boolean;
  progress: { total: number; succeeded: number; failed: number };
  failureReasons: string[];
  reportKey: string | null; // object key of the completion report
  createdAt: number;
  terminatedAt: number | null;
};

/** Event history entry (EventBridge / notification deliveries). */
export type S3EventRecord = {
  id: string;
  bucket: string;
  eventName: string; // e.g. "ObjectCreated:Put"
  key: string;
  versionId: string | null;
  size: number | null;
  etag: string | null;
  requester: string; // 12-digit account ID, "anonymous" or "s3.amazonaws.com"
  sourceIp: string | null;
  /** Where it was routed: "EventBridge" or the notification destination ARN. */
  destinations: string[];
  time: number;
};

export type MultipartUploadView = {
  uploadId: string;
  bucket: string;
  key: string;
  initiatedAt: number;
  parts: { partNumber: number; sizeBytes: number; etag: string }[];
  storageClass: StorageClass;
};

// ---------------- API bodies ----------------

/** POST /api/s3/buckets */
export type CreateBucketInput = {
  name: string;
  region: string;
  objectOwnership?: ObjectOwnership; // default BucketOwnerEnforced
  blockPublicAccess: BlockPublicAccess;
  versioning: boolean;
  tags: Tag[];
  encryption?: EncryptionConfig; // default SSE-S3
  objectLock?: boolean; // forces versioning on
  /** "Copy settings from existing bucket" (owned bucket name). */
  copySettingsFrom?: string | null;
};

/** PATCH /api/s3/buckets/[bucket] */
export type BucketOp =
  | { op: "versioning"; status: "Enabled" | "Suspended" }
  | { op: "tags"; tags: Tag[] }
  | { op: "block-public-access"; settings: BlockPublicAccess; deleted?: boolean }
  | { op: "policy"; policy: string | null } // null deletes the policy
  | { op: "website"; website: WebsiteConfig | null } // null disables hosting
  | { op: "lifecycle"; rules: LifecycleRule[] }
  | { op: "encryption"; encryption: EncryptionConfig }
  | { op: "object-ownership"; objectOwnership: ObjectOwnership; deleted?: boolean }
  | { op: "acl"; acl: Acl } // rejected while BucketOwnerEnforced
  | { op: "cors"; cors: string | null } // AWS-shaped JSON text; null deletes
  | { op: "object-lock"; config: ObjectLockConfig } // enable once / set default retention
  | { op: "replication"; rules: ReplicationRule[]; role?: string | null }
  | { op: "inventory"; configs: InventoryConfig[] }
  | { op: "logging"; logging: LoggingConfig }
  | { op: "notifications"; notifications: NotificationConfig[]; eventBridge: boolean }
  | { op: "intelligent-tiering"; configs: IntelligentTieringConfig[] }
  | { op: "metrics"; configs: MetricsConfig[] }
  | { op: "transfer-acceleration"; status: "Enabled" | "Suspended" }
  | { op: "requester-pays"; enabled: boolean }
  | { op: "empty" }; // permanently delete every object, version and delete marker (Object Lock permitting)

/** DELETE /api/s3/buckets/[bucket]/objects */
export type DeleteObjectsInput = {
  objects: { key: string; versionId?: string | null }[];
  bypassGovernanceRetention?: boolean;
};
export type DeleteObjectsResult = {
  deleted: { key: string; versionId: string | null; deleteMarker: boolean }[];
  errors: { key: string; versionId?: string | null; code: string; message: string }[];
};

/**
 * PUT /api/s3/buckets/[bucket]/objects?key=  (single request upload, streamed)
 * Request headers understood by the server (all optional):
 *   content-type, cache-control, content-disposition, content-encoding, content-language, expires
 *   x-rivan-meta-<name>                    user metadata
 *   x-rivan-storage-class                  StorageClass
 *   x-rivan-tagging                        URL-encoded "k1=v1&k2=v2"
 *   x-rivan-acl                            CannedAcl (rejected while BucketOwnerEnforced, except bucket-owner-full-control/private)
 *   x-rivan-server-side-encryption         "AES256" | "aws:kms" | "aws:kms:dsse"
 *   x-rivan-checksum-algorithm             ChecksumAlgorithm (server computes it)
 *   x-rivan-checksum-<algo lowercase>      expected base64 value (400 BadDigest on mismatch)
 *   x-rivan-website-redirect-location      "/path" or "http(s)://..."
 *   x-rivan-object-lock-mode / x-rivan-object-lock-retain-until-date (ISO) / x-rivan-object-lock-legal-hold ("ON"|"OFF")
 *   if-none-match: "*"                     conditional write (412 if the key exists)
 *   if-match: "<etag>"                     conditional write (412 on mismatch)
 * Response: ObjectView.
 */

/** POST /api/s3/buckets/[bucket]/object-op */
export type ObjectOp =
  | { op: "tags"; key: string; versionId?: string | null; tags: Tag[]; delete?: boolean }
  | { op: "storage-class"; key: string; storageClass: StorageClass } // rewrites the latest version
  | { op: "copy"; key: string; versionId?: string | null; targetBucket: string; targetKey: string; storageClass?: StorageClass | null; metadataDirective?: "COPY" | "REPLACE"; metadata?: Record<string, string>; systemMetadata?: Record<string, string>; tags?: Tag[] | null; copyOptions?: { contentType?: string; encryption?: EncryptionConfig; acl?: Acl | CannedAcl; checksumAlgorithm?: ChecksumAlgorithm; objectLock?: ObjectView["objectLock"] } }
  | { op: "move"; key: string; targetBucket: string; targetKey: string } // copy latest + delete source
  | { op: "metadata"; key: string; metadata: Record<string, string>; systemMetadata: Record<string, string> } // new version (copy-in-place)
  | { op: "encryption"; key: string; encryption: EncryptionConfig } // new version (copy-in-place)
  | { op: "acl"; key: string; versionId?: string | null; acl: Acl | CannedAcl }
  | { op: "restore"; key: string; versionId?: string | null; days: number; tier: RestoreTier }
  | { op: "retention"; key: string; versionId?: string | null; mode: ObjectLockMode | null; retainUntil: number | null; bypassGovernanceRetention?: boolean }
  | { op: "legal-hold"; key: string; versionId?: string | null; legalHold: boolean };

/**
 * Multipart upload (console uses it for files larger than maxPartBytes or 16 MiB):
 *   POST   /api/s3/buckets/[bucket]/multipart?key=        (same headers as a single PUT) -> { uploadId }
 *   PUT    /api/s3/buckets/[bucket]/multipart?uploadId=&partNumber=   (streamed body, 1..10000) -> { partNumber, etag, sizeBytes }
 *   POST   /api/s3/buckets/[bucket]/multipart?uploadId=   body CompleteMultipartInput -> ObjectView
 *   DELETE /api/s3/buckets/[bucket]/multipart?uploadId=   abort
 *   GET    /api/s3/buckets/[bucket]/multipart              -> MultipartUploadView[]
 * Every part except the last must be >= 5 MiB.
 */
export type CompleteMultipartInput = { parts: { partNumber: number; etag: string }[] };

/** POST /api/s3/presign */
export type PresignInput = {
  bucket: string;
  key: string;
  versionId?: string | null;
  method: "GET" | "PUT";
  expiresInSeconds: number;
};
export type PresignResult = { url: string; expiresAt: number };

/**
 * Access points:
 *   GET    /api/s3/access-points?bucket=     -> AccessPointView[]
 *   POST   /api/s3/access-points             body CreateAccessPointInput -> AccessPointView
 *   PATCH  /api/s3/access-points/[name]      body { policy: string | null } | { blockPublicAccess: BlockPublicAccess } -> AccessPointView
 *   DELETE /api/s3/access-points/[name]
 * Account BPA: GET/PUT /api/s3/account-settings (S3AccountSettings, PUT body { blockPublicAccess }).
 * Access Analyzer: GET /api/s3/access-analyzer -> AccessAnalyzerFinding[];
 *   POST /api/s3/access-analyzer body { bucket, action: "archive" | "unarchive" }.
 * Batch Operations: GET /api/s3/batch-jobs -> BatchJobView[]; POST body CreateBatchJobInput -> BatchJobView;
 *   GET /api/s3/batch-jobs/[id]; PATCH /api/s3/batch-jobs/[id] body { action: "confirm" | "cancel" } | { priority: number }.
 * Event history: GET /api/s3/buckets/[bucket]/events?limit=100 -> S3EventRecord[].
 * Request metrics: GET /api/s3/buckets/[bucket]/request-metrics?filter=&hours= -> S3RequestMetrics.
 * Folder size: GET /api/s3/buckets/[bucket]/folder-size?prefix= -> FolderSize.
 */
export type CreateAccessPointInput = {
  name: string;
  bucket: string;
  networkOrigin: "Internet" | "VPC";
  vpcId: string | null;
  blockPublicAccess: BlockPublicAccess;
  policy: string | null;
};

export type CreateBatchJobInput = {
  rest?: BatchJobView["rest"];
  region: string;
  description: string;
  priority: number;
  operation: BatchOperation;
  manifest: BatchManifest;
  report: { bucket: string; prefix: string; scope: "AllTasks" | "FailedTasksOnly" } | null;
  requireConfirmation: boolean;
};

// ---------------- Integrations ----------------

/** RDS "Exports in Amazon S3" (POST /api/rds/exports). */
export type CreateExportInput = { snapshotId: string; bucket: string; prefix: string; name: string };
export type ExportTaskView = {
  id: string; // export task identifier (name)
  snapshotId: string;
  snapshotName: string;
  sourceEngine: string;
  bucket: string;
  prefix: string;
  status: "STARTING" | "IN_PROGRESS" | "COMPLETE" | "FAILED";
  message: string;
  objectKeys: string[];
  sizeBytes: number;
  createdAt: number;
  completedAt: number | null;
};
