import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { db } from "./db";
import { addNotification } from "./console-data";
import { REGIONS } from "./regions";
import { hourlyRate } from "./pricing";
import { parsePolicy, isPublicPolicy } from "./s3-policy";
import { objectUrl } from "./s3-url";
import {
  contentTypeFor,
  maxObjectBytes,
  quotaBytes,
  removeFile,
  writeBuffer,
  writeStream,
  readFileStream,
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
} from "./s3-types";
import type { Tag } from "./vpc-plan";

export { S3Error } from "./s3-validation";
export type Account = { id: string; accountId: string };
type BucketData = Pick<
  BucketView,
  "versioning" | "blockPublicAccess" | "policy" | "website" | "lifecycleRules" | "tags"
>;
export type BucketRow = { name: string; account_id: string; region: string; created_at: number; data: string };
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
};
const CLASSES: StorageClass[] = ["STANDARD", "STANDARD_IA", "GLACIER_IR"];
const LABELS = { STANDARD: "Standard", STANDARD_IA: "Standard-IA", GLACIER_IR: "Glacier Instant Retrieval" };
const PRICE = { STANDARD: "standard", STANDARD_IA: "standard-ia", GLACIER_IR: "glacier-ir" };
const dataOf = (b: BucketRow): BucketData => JSON.parse(b.data);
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

function objects(b: string): ObjectRow[] {
  return db
    .prepare("SELECT * FROM s3_objects WHERE bucket = ? ORDER BY key COLLATE BINARY, created_at DESC, rowid DESC")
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

function objectView(r: ObjectRow): ObjectView {
  return {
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
  return db
    .prepare(
      `SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(CASE WHEN delete_marker = 0 AND is_latest = 1 THEN 1 END) AS
       objects
       FROM s3_objects
       WHERE bucket = ?`,
    )
    .get(b) as { bytes: number; objects: number };
}

function classBytes(b: string, c: StorageClass) {
  return (
    db
      .prepare(
        `SELECT COALESCE(SUM(size), 0) AS n
         FROM s3_objects
         WHERE bucket = ? AND storage_class = ? AND delete_marker = 0`,
      )
      .get(b, c) as { n: number }
  ).n;
}

function accountBytes(account: Account) {
  return (
    db.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM s3_objects WHERE account_id = ?").get(account.id) as {
      n: number;
    }
  ).n;
}

/** Must run in the same transaction as the mutation so bills and metrics never drift. */
function recordStorage(b: BucketRow, now = Date.now()) {
  for (const c of CLASSES) {
    const bytes = classBytes(b.name, c),
      type = `S3 ${LABELS[c]} storage`;
    const rate = hourlyRate(`s3:${PRICE[c]}-gb`, b.region, bytes / 1024 ** 3);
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
  db.prepare("INSERT INTO s3_metric_events (account_id, bucket, t, bytes, objects) VALUES (?, ?, ?, ?, ?)").run(
    b.account_id,
    b.name,
    now,
    t.bytes,
    t.objects,
  );
}

function bucketView(account: Account, b: BucketRow): BucketView {
  const d = dataOf(b),
    t = totals(b.name),
    policy = d.policy ? parsePolicy(d.policy, b.name) : null;
  const access =
    isPublicPolicy(policy) && !d.blockPublicAccess.restrictPublicBuckets
      ? "Public"
      : Object.values(d.blockPublicAccess).some(v => !v)
        ? "Objects can be public"
        : "Bucket and objects not public";
  return {
    ...d,
    name: b.name,
    region: b.region,
    arn: `arn:rivan:s3:::${b.name}`,
    ownerId: account.accountId,
    createdAt: b.created_at,
    objectOwnership: "BucketOwnerEnforced",
    encryption: "SSE-S3",
    access,
    websiteUrl: d.website ? `/s3-website/${b.name}/` : null,
    objectCount: t.objects,
    versionCount: objects(b.name).filter(o => !o.delete_marker).length,
    sizeBytes: t.bytes,
    hourlyRate: CLASSES.reduce(
      (n, c) => n + hourlyRate(`s3:${PRICE[c]}-gb`, b.region, classBytes(b.name, c) / 1024 ** 3),
      0,
    ),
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
  if (!REGIONS.some(r => r.code === input.region)) {
    invalid("region", "Choose a supported region.");
  }
  const d: BucketData = {
    versioning: input.versioning ? "Enabled" : "Unversioned",
    blockPublicAccess: validateBpa(input.blockPublicAccess ?? DEFAULT_BPA),
    policy: null,
    website: null,
    lifecycleRules: [],
    tags: validateTags(input.tags ?? []),
  };
  transaction(() => {
    const existing = rawBucket(input.name);
    if (existing) {
      invalid(
        "name",
        existing.account_id === account.id ? "You already own a bucket with this name" : "Bucket name already exists",
      );
    }
    if (
      (db.prepare("SELECT COUNT(*) AS n FROM s3_buckets WHERE account_id = ?").get(account.id) as { n: number }).n >=
      100
    ) {
      invalid("name", "An account can have at most 100 buckets.");
    }
    // A reused global bucket name starts fresh metrics for its new incarnation.
    db.prepare("DELETE FROM s3_metric_events WHERE bucket = ?").run(input.name);
    db.prepare("INSERT INTO s3_buckets (name, account_id, region, created_at, data) VALUES (?, ?, ?, ?, ?)").run(
      input.name,
      account.id,
      input.region,
      Date.now(),
      JSON.stringify(d),
    );
    addNotification(account.id, "s3", `Bucket ${input.name} created in ${input.region}.`);
  });
  return { name: input.name };
}

function removeRow(r: ObjectRow, files: (string | null)[]) {
  db.prepare("DELETE FROM s3_objects WHERE id = ?").run(r.id);
  files.push(r.file_id);
}

function restoreLatest(bucket: string, key: string) {
  const latest = db
    .prepare("SELECT id FROM s3_objects WHERE bucket = ? AND key = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(bucket, key) as { id: string } | undefined;
  db.prepare("UPDATE s3_objects SET is_latest = 0 WHERE bucket = ? AND key = ?").run(bucket, key);
  if (latest) {
    db.prepare("UPDATE s3_objects SET is_latest = 1, noncurrent_since = NULL WHERE id = ?").run(latest.id);
  }
}

function insertObject(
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
    account_id: account.id,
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
  return r;
}

function deleteOne(
  account: Account,
  b: BucketRow,
  key: string,
  versionId: string | null | undefined,
  files: (string | null)[],
) {
  validateKey(key);
  if (versionId !== undefined) {
    const r = rawObject(b.name, key, versionId);
    if (r) {
      removeRow(r, files);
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
    removeRow(r, files);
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
          invalid("status", "Enable versioning before suspending it. Versioning cannot return to Unversioned.");
        }
        d.versioning = op.status;
        break;
      case "tags":
        d.tags = validateTags(op.tags);
        break;
      case "block-public-access":
        d.blockPublicAccess = validateBpa(op.settings);
        break;
      case "policy": {
        if (op.policy !== null) {
          const p = parsePolicy(op.policy, name);
          if (d.blockPublicAccess.blockPublicPolicy && isPublicPolicy(p)) {
            throw new S3Error("Block Public Access: blockPublicPolicy prevents saving a public bucket policy.", 403);
          }
        }
        d.policy = op.policy;
        break;
      }
      case "website":
        if (op.website !== null) {
          if (
            !op.website ||
            typeof op.website.indexDocument !== "string" ||
            !op.website.indexDocument ||
            op.website.indexDocument.includes("/")
          ) {
            invalid("website", "Index document must be a file name.");
          }
          validateKey(op.website.indexDocument);
          if (op.website.errorDocument !== null) {
            validateKey(op.website.errorDocument);
          }
        }
        d.website = op.website;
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
        invalid("op", "Unknown bucket operation.");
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
  ).map(b => bucketView(account, b));
}

/** Return an owned bucket's settings and current storage totals. */
export function getBucketView(account: Account, name: string): BucketView | null {
  settleS3(account);
  const b = rawBucket(name);
  return b?.account_id === account.id ? bucketView(account, b) : null;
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
  settleS3(account);
  owned(account, bucket);
  const o = rawObject(bucket, key, versionId);
  return o ? objectView(o) : null;
}

/** List every retained version and delete marker for an owned key. */
export function listObjectVersions(account: Account, bucket: string, key: string): ObjectView[] {
  settleS3(account);
  owned(account, bucket);
  validateKey(key);
  return objects(bucket)
    .filter(o => o.key === key)
    .map(objectView);
}

/** List owned objects and folders with stable prefix-bound pagination. */
export function listObjects(
  account: Account,
  bucket: string,
  opts: { prefix?: string; versions?: boolean; token?: string | null; limit?: number },
): ListObjectsResult {
  settleS3(account);
  owned(account, bucket);
  const prefix = opts.prefix ?? "";
  if (typeof prefix !== "string" || Buffer.byteLength(prefix) > 1024 || /[\u0000-\u001f\u007f]/.test(prefix)) {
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
    if (!r.key.startsWith(prefix) || (!opts.versions && (!r.is_latest || r.delete_marker))) {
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
    const i = entries.findIndex(e => e.sort === token.last);
    if (i < 0) {
      invalid("token", "Listing changed; refresh to start again.");
    }
    offset = i + 1;
  }
  const page = entries.slice(offset, offset + limit);
  return {
    bucket,
    prefix,
    folders: page.filter(e => e.folder).map(e => ({ prefix: e.folder!, name: e.folder!.slice(prefix.length, -1) })),
    objects: page.filter(e => e.object).map(e => objectView(e.object!)),
    nextToken:
      offset + page.length < entries.length
        ? Buffer.from(JSON.stringify({ bucket, prefix, versions: !!opts.versions, last: page.at(-1)!.sort })).toString(
            "base64url",
          )
        : null,
  };
}
export type PutOptions = {
  contentType?: string;
  storageClass?: StorageClass;
  metadata?: Record<string, string>;
  tags?: Tag[];
};
function putOptions(key: string, opts: PutOptions): PutOptions {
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
  return {
    ...opts,
    metadata,
    contentType: contentTypeFor(key, opts.contentType),
    storageClass: validateStorageClass(opts.storageClass ?? "STANDARD"),
    tags: validateTags(opts.tags ?? [], 10),
  };
}

function availableBytes(account: Account, b: BucketRow, key: string) {
  const current = owned(account, b.name);
  return (
    quotaBytes() -
    accountBytes(account) +
    (dataOf(current).versioning !== "Enabled" ? (rawObject(b.name, key, null)?.size ?? 0) : 0)
  );
}

function commitPut(account: Account, name: string, key: string, stored: StoredBytes, opts: PutOptions) {
  const files: (string | null)[] = [];
  try {
    const result = transaction(() => {
      const b = owned(account, name);
      if (stored.size > availableBytes(account, b, key)) {
        throw new S3Error("Account storage quota exceeded.", 413);
      }
      const row = insertObject(account, b, key, stored, opts, files);
      recordStorage(b);
      addNotification(account.id, "s3", `Object s3://${name}/${key} uploaded (${stored.size} bytes).`);
      return objectView(row);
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
  settleS3(account);
  const b = owned(account, bucket);
  validateKey(key);
  opts = putOptions(key, opts);
  const stored = await writeStream(body, () => availableBytes(account, b, key));
  return commitPut(account, bucket, key, stored, opts);
}

/** Store a small integration payload with the usual quota and versioning rules. */
export function putObjectFromBuffer(
  account: Account,
  bucket: string,
  key: string,
  body: Buffer | string,
  opts: { contentType?: string; metadata?: Record<string, string> } = {},
): ObjectView {
  settleS3(account);
  const b = owned(account, bucket);
  validateKey(key);
  const options = putOptions(key, opts),
    bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  return commitPut(account, bucket, key, writeBuffer(bytes, availableBytes(account, b, key)), options);
}

/** Delete requested objects or versions and report per-object failures. */
export function deleteObjects(account: Account, bucket: string, input: DeleteObjectsInput): DeleteObjectsResult {
  settleS3(account);
  owned(account, bucket);
  if (!input || !Array.isArray(input.objects) || !input.objects.length || input.objects.length > 1000) {
    invalid("objects", "Select 1–1000 objects.");
  }
  const out: DeleteObjectsResult = { deleted: [], errors: [] };
  for (const item of input.objects) {
    const files: (string | null)[] = [];
    try {
      const result = transaction(() => {
        const b = owned(account, bucket);
        const result = deleteOne(account, b, item?.key, item?.versionId, files);
        recordStorage(b);
        return result;
      });
      files.forEach(removeFile);
      out.deleted.push(result);
    } catch (e) {
      if (!(e instanceof S3Error)) {
        throw e;
      }
      out.errors.push({ key: item?.key ?? "", message: e.message });
    }
  }
  return out;
}

/** Apply a validated copy, tags or storage-class operation. */
export async function objectOperation(account: Account, bucket: string, op: ObjectOp): Promise<ObjectView> {
  settleS3(account);
  owned(account, bucket);
  if (!op || typeof op !== "object") {
    throw new S3Error("Invalid object operation.");
  }
  const r = rawObject(bucket, op.key, "versionId" in op ? op.versionId : undefined);
  if (!r || r.delete_marker || !r.file_id) {
    throw new S3Error("Object not found.", 404);
  }
  if (op.op === "copy") {
    owned(account, op.targetBucket);
    validateKey(op.targetKey);
    // A new stream creates independent bytes even if the source is overwritten later.
    const { Readable } = await import("node:stream");
    return putObjectStream(
      account,
      op.targetBucket,
      op.targetKey,
      Readable.toWeb(readFileStream(r.file_id)) as ReadableStream<Uint8Array>,
      {
        contentType: r.content_type,
        storageClass: r.storage_class,
        metadata: JSON.parse(r.metadata),
        tags: JSON.parse(r.tags),
      },
    );
  }
  transaction(() => {
    if (op.op === "tags") {
      db.prepare("UPDATE s3_objects SET tags = ? WHERE id = ?").run(JSON.stringify(validateTags(op.tags, 10)), r.id);
    } else if (op.op === "storage-class") {
      db.prepare("UPDATE s3_objects SET storage_class = ? WHERE id = ?").run(
        validateStorageClass(op.storageClass),
        r.id,
      );
      recordStorage(owned(account, bucket));
    } else {
      invalid("op", "Unknown object operation.");
    }
  });
  return objectView(rawObject(bucket, op.key, r.version_id)!);
}

/** Apply due lifecycle actions and reconcile storage meters. */
export function settleS3(account: Account, now = Date.now()) {
  const buckets = db.prepare("SELECT * FROM s3_buckets WHERE account_id = ?").all(account.id) as BucketRow[];
  for (const b of buckets) {
    const rules = dataOf(b).lifecycleRules.filter(r => r.enabled);
    if (!rules.length) {
      continue;
    }
    const files: (string | null)[] = [];
    transaction(() => {
      let expired = 0,
        changed = false;
      for (const r of objects(b.name)) {
        if (r.delete_marker) {
          continue;
        }
        const matching = rules.filter(rule => r.key.startsWith(rule.prefix));
        const due = (days: number | null, start: number) => days !== null && now >= start + days * 86400_000;
        if (
          !r.is_latest &&
          matching.some(rule => due(rule.noncurrentExpirationDays, r.noncurrent_since ?? r.created_at))
        ) {
          removeRow(r, files);
          expired++;
          changed = true;
          continue;
        }
        if (!r.is_latest) {
          continue;
        }
        if (matching.some(rule => due(rule.expirationDays, r.created_at))) {
          deleteOne(account, b, r.key, undefined, files);
          expired++;
          changed = true;
          continue;
        }
        if (r.storage_class === "STANDARD" && matching.some(rule => due(rule.transitionToIaDays, r.created_at))) {
          db.prepare("UPDATE s3_objects SET storage_class = 'STANDARD_IA' WHERE id = ?").run(r.id);
          changed = true;
        }
      }
      if (changed) {
        recordStorage(b, now);
      }
      if (expired) {
        addNotification(account.id, "s3", `Lifecycle: ${expired} object version(s) expired in ${b.name}.`);
      }
    });
    files.forEach(removeFile);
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
    byStorageClass: CLASSES.map(c => {
      const t = db
        .prepare(
          `SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS objects
           FROM s3_objects
           WHERE account_id = ? AND storage_class = ? AND delete_marker = 0`,
        )
        .get(account.id, c) as { bytes: number; objects: number };
      return { storageClass: c, ...t };
    }),
    largestBuckets: [...buckets]
      .sort((a, b) => b.sizeBytes - a.sizeBytes)
      .slice(0, 10)
      .map(b => ({ name: b.name, region: b.region, bytes: b.sizeBytes, objects: b.objectCount })),
    quotaBytes: quotaBytes(),
    maxObjectBytes: maxObjectBytes(),
  };
}

/** Build daily storage and object-count series from recorded events. */
export function s3Metrics(account: Account): S3Metrics {
  const now = Date.now(),
    day = 86400_000,
    today = Math.floor(now / day) * day;
  return {
    buckets: listBucketViews(account).map(b => ({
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
    .filter(r => {
      const d = JSON.parse(r.data);
      return d.serviceName === `com.rivan.${region}.s3` && (d.endpointType === "Gateway" || d.type === "Gateway");
    })
    .map(r => ({
      id: r.id,
      vpcId: r.vpc_id,
      vpcName: r.vpc_name || r.vpc_id,
      routeTableIds: JSON.parse(r.data).routeTableIds ?? [],
    }));
}
