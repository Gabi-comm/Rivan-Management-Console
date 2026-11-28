import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { db } from "./db";
import {
  rawBucket,
  insertObject,
  objectView,
  detailsOf,
  saveDetails,
  putOptions,
  transaction,
  recordStorage,
  rawObject,
  availableBytes,
  type Account,
  type BucketRow,
  type PutOptions,
} from "./s3-store";
import { requireAccess } from "./s3-auth";
import {
  writeStream,
  readFileStream,
  removeFile,
  maxPartBytes,
  maxObjectBytes,
  quotaBytes,
} from "./s3-storage";
import { checksum } from "./s3-checksum";
import { S3Error, validateKey } from "./s3-validation";
import { emitEvent } from "./s3-events";
import type { CompleteMultipartInput, LifecycleRule, MultipartUploadView } from "./s3-types";

type Upload = {
  id: string;
  account_id: string;
  bucket: string;
  key: string;
  initiated_at: number;
  data: string;
};

type Part = {
  upload_id: string;
  part_number: number;
  file_id: string;
  size: number;
  etag: string;
  checksum: string | null;
};

export function multipartUsage(account: Account) {
  const row = db
    .prepare(
      "SELECT COUNT(DISTINCT u.id) AS uploads, COALESCE(SUM(p.size), 0) AS bytes FROM s3_multipart u LEFT JOIN s3_parts p ON p.upload_id = u.id WHERE u.account_id = ?",
    )
    .get(account.id) as { uploads: number; bytes: number } | undefined;
  return { uploads: Number(row?.uploads ?? 0), bytes: Number(row?.bytes ?? 0) };
}

function upload(account: Account, bucket: string, id: string, action: `s3:${string}`): Upload {
  const b = rawBucket(bucket);
  if (!b) throw new S3Error("Bucket not found.", 404);
  const u = db.prepare("SELECT * FROM s3_multipart WHERE id = ? AND bucket = ?").get(id, bucket) as
    Upload | undefined;
  if (!u) throw new S3Error("NoSuchUpload", 404);
  requireAccess(b, u.key, action, account);
  return u;
}

function parts(id: string): Part[] {
  return db.prepare("SELECT * FROM s3_parts WHERE upload_id = ? ORDER BY part_number").all(id) as Part[];
}

export function createMultipart(account: Account, bucket: string, key: string, options: PutOptions) {
  validateKey(key);
  const b = rawBucket(bucket);
  if (!b) throw new S3Error("Bucket not found.", 404);
  requireAccess(b, key, "s3:PutObject", account);
  const normalized = putOptions(key, options);
  const id = randomUUID();
  db.prepare("INSERT INTO s3_multipart VALUES (?, ?, ?, ?, ?, ?)").run(
    id,
    b.account_id,
    bucket,
    key,
    Date.now(),
    JSON.stringify(normalized),
  );
  return { uploadId: id };
}

export function listMultipart(account: Account, bucket: string): MultipartUploadView[] {
  const b = rawBucket(bucket);
  if (!b) throw new S3Error("Bucket not found.", 404);
  requireAccess(b, null, "s3:ListBucketMultipartUploads", account);
  const uploads = db
    .prepare("SELECT * FROM s3_multipart WHERE bucket = ? ORDER BY initiated_at DESC")
    .all(bucket) as Upload[];
  return uploads.map((u) => ({
    uploadId: u.id,
    bucket,
    key: u.key,
    initiatedAt: u.initiated_at,
    storageClass: JSON.parse(u.data).storageClass ?? "STANDARD",
    parts: parts(u.id).map((p) => ({ partNumber: p.part_number, sizeBytes: p.size, etag: p.etag })),
  }));
}

export async function uploadPart(
  account: Account,
  bucket: string,
  id: string,
  number: number,
  body: ReadableStream<Uint8Array> | null,
) {
  const u = upload(account, bucket, id, "s3:PutObject");
  if (!Number.isInteger(number) || number < 1 || number > 10000)
    throw new S3Error("Part number must be 1?10000.");
  let previous = parts(id).find((p) => p.part_number === number);
  const options = JSON.parse(u.data) as PutOptions;
  const available = () => {
    const total = db
      .prepare("SELECT COALESCE(SUM(size), 0) AS n FROM s3_objects WHERE account_id = ?")
      .get(u.account_id) as { n: number };
    return (
      quotaBytes() -
      total.n -
      multipartUsage({ id: u.account_id, accountId: "" }).bytes +
      (previous?.size ?? 0)
    );
  };
  const stored = await writeStream(body, available, {
    limit: maxPartBytes(),
    algorithm: options.checksumAlgorithm,
  });
  try {
    transaction(() => {
      upload(account, bucket, id, "s3:PutObject");
      previous = parts(id).find((p) => p.part_number === number);
      if (stored.size > available()) throw new S3Error("Account storage quota exceeded.", 413);
      db.prepare(
        "INSERT INTO s3_parts VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(upload_id, part_number) DO UPDATE SET file_id = excluded.file_id, size = excluded.size, etag = excluded.etag, checksum = excluded.checksum",
      ).run(id, number, stored.fileId, stored.size, stored.etag, stored.checksum ?? null);
    });
  } catch (error) {
    removeFile(stored.fileId);
    throw error;
  }
  if (previous) removeFile(previous.file_id);
  return { partNumber: number, etag: stored.etag, sizeBytes: stored.size };
}

export function abortMultipart(account: Account, bucket: string, id: string) {
  upload(account, bucket, id, "s3:AbortMultipartUpload");
  const files = parts(id);
  transaction(() => {
    db.prepare("DELETE FROM s3_parts WHERE upload_id = ?").run(id);
    db.prepare("DELETE FROM s3_multipart WHERE id = ?").run(id);
  });
  files.forEach((p) => removeFile(p.file_id));
}

export async function completeMultipart(
  account: Account,
  bucket: string,
  id: string,
  input: CompleteMultipartInput,
) {
  const u = upload(account, bucket, id, "s3:PutObject");
  const all = parts(id);
  if (!input || !Array.isArray(input.parts) || !input.parts.length || input.parts.length > 10000)
    throw new S3Error("InvalidPart: choose 1?10000 parts.");
  let previous = 0;
  const selected = input.parts.map((item, index) => {
    const part = all.find((p) => p.part_number === item.partNumber && p.etag === item.etag);
    if (!part || item.partNumber <= previous) throw new S3Error("InvalidPartOrder or InvalidPart.");
    if (index < input.parts.length - 1 && part.size < 5 * 1024 ** 2)
      throw new S3Error("EntityTooSmall: every part except the last must be at least 5 MiB.");
    previous = item.partNumber;
    return part;
  });
  const options = JSON.parse(u.data) as PutOptions;
  const b = rawBucket(bucket)!;
  const current = rawObject(bucket, u.key);
  if (
    (options.ifNoneMatch === "*" && current && !current.delete_marker) ||
    (options.ifMatch && current?.etag !== options.ifMatch)
  )
    throw new S3Error("PreconditionFailed", 412);
  const total = selected.reduce((n, p) => n + p.size, 0);
  if (total > maxObjectBytes()) throw new S3Error("Object exceeds S3_MAX_OBJECT_MB.", 413);
  async function* chunks() {
    for (const part of selected) {
      for await (const chunk of readFileStream(part.file_id)) yield chunk as Buffer;
    }
  }
  const stream = Readable.toWeb(Readable.from(chunks())) as ReadableStream<Uint8Array>;
  const stored = await writeStream(
    stream,
    () => availableBytes(account, b, u.key) + all.reduce((n, p) => n + p.size, 0),
    { limit: maxObjectBytes() },
  );
  stored.etag = `"${createHash("md5")
    .update(Buffer.concat(selected.map((p) => Buffer.from(p.etag.replaceAll('"', ""), "hex"))))
    .digest("hex")}-${selected.length}"`;
  if (options.checksumAlgorithm)
    stored.checksum = `${checksum(options.checksumAlgorithm, Buffer.concat(selected.map((p) => Buffer.from(p.checksum!, "base64"))))}-${selected.length}`;
  if (options.expectedChecksum && options.expectedChecksum !== stored.checksum) {
    removeFile(stored.fileId);
    throw new S3Error("BadDigest: multipart checksum mismatch.");
  }
  const files: (string | null)[] = [];
  try {
    const result = transaction(() => {
      upload(account, bucket, id, "s3:PutObject");
      db.prepare("DELETE FROM s3_parts WHERE upload_id = ?").run(id);
      db.prepare("DELETE FROM s3_multipart WHERE id = ?").run(id);
      if (total > availableBytes(account, b, u.key))
        throw new S3Error("Account storage quota exceeded.", 413);
      const row = insertObject(
        account,
        b,
        u.key,
        stored,
        { ...options, multipartParts: selected.length },
        files,
      );
      const completedDetails = detailsOf(row);
      completedDetails.multipartPartDetails = selected.map(p => ({ partNumber: p.part_number, size: p.size, checksum: p.checksum }));
      saveDetails(row, completedDetails);
      recordStorage(b);
      const view = objectView(row);
      emitEvent(b, view, "ObjectCreated:CompleteMultipartUpload", account.accountId);
      return view;
    });
    all.forEach((p) => removeFile(p.file_id));
    files.forEach(removeFile);
    return result;
  } catch (error) {
    removeFile(stored.fileId);
    throw error;
  }
}

export function abortDueMultipart(bucket: BucketRow, rules: LifecycleRule[], now: number) {
  const uploads = db.prepare("SELECT * FROM s3_multipart WHERE bucket = ?").all(bucket.name) as Upload[];
  for (const u of uploads) {
    if (
      rules.some(
        (r) =>
          r.abortIncompleteMultipartDays !== null &&
          u.key.startsWith(r.filter.prefix) &&
          now >= u.initiated_at + r.abortIncompleteMultipartDays * 86400_000,
      )
    ) {
      const files = parts(u.id);
      transaction(() => {
        db.prepare("DELETE FROM s3_parts WHERE upload_id = ?").run(u.id);
        db.prepare("DELETE FROM s3_multipart WHERE id = ?").run(u.id);
      });
      files.forEach((p) => removeFile(p.file_id));
    }
  }
}
