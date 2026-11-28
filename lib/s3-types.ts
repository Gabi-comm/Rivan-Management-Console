/**
 * Shapes shared by the S3 store (server), the S3 API routes and the S3 pages (client).
 * Types only: safe to import anywhere.
 */

import type { Tag } from "./vpc-plan";

export type StorageClass = "STANDARD" | "STANDARD_IA" | "GLACIER_IR";
export type Versioning = "Unversioned" | "Enabled" | "Suspended";

export type BlockPublicAccess = {
  blockPublicAcls: boolean;
  ignorePublicAcls: boolean;
  /** Reject bucket policies that grant public access. */
  blockPublicPolicy: boolean;
  /** Ignore public grants in the bucket policy when serving anonymous requests. */
  restrictPublicBuckets: boolean;
};

export type LifecycleRule = {
  id: string; // rule name, unique per bucket
  enabled: boolean;
  prefix: string; // "" = whole bucket
  /** Expire current versions this many days after creation (null = off). */
  expirationDays: number | null;
  /** Move current versions to STANDARD_IA after this many days (null = off). */
  transitionToIaDays: number | null;
  /** Permanently delete noncurrent versions this many days after they become noncurrent (null = off). */
  noncurrentExpirationDays: number | null;
};

export type WebsiteConfig = { indexDocument: string; errorDocument: string | null };

/** "Access" column of the buckets list, computed from Block Public Access + bucket policy. */
export type BucketAccess = "Bucket and objects not public" | "Objects can be public" | "Public";

export type BucketView = {
  name: string; // globally unique across every Rivan account
  region: string;
  arn: string; // arn:rivan:s3:::name
  ownerId: string; // 12-digit account ID
  createdAt: number;
  versioning: Versioning;
  objectOwnership: "BucketOwnerEnforced";
  encryption: "SSE-S3";
  blockPublicAccess: BlockPublicAccess;
  policy: string | null; // bucket policy JSON as saved
  access: BucketAccess;
  website: WebsiteConfig | null;
  /** Absolute website endpoint path, e.g. /s3-website/my-bucket/ (null when hosting is off). */
  websiteUrl: string | null;
  lifecycleRules: LifecycleRule[];
  tags: Tag[];
  objectCount: number; // current (latest, non-delete-marker) objects
  versionCount: number; // every stored version incl. noncurrent, excl. delete markers
  sizeBytes: number; // bytes of every stored version (what is billed)
  hourlyRate: number; // current storage price per hour
};

export type ObjectView = {
  bucket: string;
  key: string;
  versionId: string | null; // null when the object was written while unversioned ("null" version)
  isLatest: boolean;
  deleteMarker: boolean;
  sizeBytes: number;
  etag: string; // MD5 hex of the content, quoted like "\"9e107d9d372bb6826bd81d3542a419d6\""
  contentType: string;
  storageClass: StorageClass;
  lastModified: number;
  metadata: Record<string, string>; // user metadata (x-rivan-meta-*)
  tags: Tag[];
  /** Object URL (works anonymously only when the bucket policy makes it public). */
  url: string; // /s3/<bucket>/<encoded key>
  s3Uri: string; // s3://bucket/key
  arn: string; // arn:rivan:s3:::bucket/key
};

export type FolderView = { prefix: string; name: string };

/** GET /api/s3/buckets/[bucket]/objects?prefix=&versions=1&token= */
export type ListObjectsResult = {
  bucket: string;
  prefix: string;
  folders: FolderView[];
  objects: ObjectView[]; // with versions=1: every version and delete marker, newest first per key
  nextToken: string | null;
};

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
  maxObjectBytes: number; // per-object upload limit
};

/** CloudWatch S3 storage metrics (daily points, newest last). */
export type S3MetricPoint = { t: number; bytes: number; objects: number };
export type S3Metrics = { buckets: { name: string; region: string; points: S3MetricPoint[] }[] };

// ---------------- API bodies ----------------

/** POST /api/s3/buckets */
export type CreateBucketInput = {
  name: string;
  region: string;
  blockPublicAccess: BlockPublicAccess;
  versioning: boolean;
  tags: Tag[];
};

/** PATCH /api/s3/buckets/[bucket] */
export type BucketOp =
  | { op: "versioning"; status: "Enabled" | "Suspended" }
  | { op: "tags"; tags: Tag[] }
  | { op: "block-public-access"; settings: BlockPublicAccess }
  | { op: "policy"; policy: string | null } // null deletes the policy
  | { op: "website"; website: WebsiteConfig | null } // null disables hosting
  | { op: "lifecycle"; rules: LifecycleRule[] }
  | { op: "empty" }; // permanently delete every object, version and delete marker

/** DELETE /api/s3/buckets/[bucket]/objects */
export type DeleteObjectsInput = { objects: { key: string; versionId?: string | null }[] };
export type DeleteObjectsResult = {
  deleted: { key: string; versionId: string | null; deleteMarker: boolean }[];
  errors: { key: string; message: string }[];
};

/** POST /api/s3/buckets/[bucket]/object-op */
export type ObjectOp =
  | { op: "tags"; key: string; versionId?: string | null; tags: Tag[] }
  | { op: "storage-class"; key: string; storageClass: StorageClass } // rewrites the latest version
  | { op: "copy"; key: string; versionId?: string | null; targetBucket: string; targetKey: string };

/** POST /api/s3/presign */
export type PresignInput = {
  bucket: string;
  key: string;
  versionId?: string | null;
  method: "GET" | "PUT";
  expiresInSeconds: number;
};
export type PresignResult = { url: string; expiresAt: number };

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
