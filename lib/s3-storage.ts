import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync, renameSync, unlinkSync, createReadStream } from "node:fs";
import { open, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve, extname } from "node:path";
import { S3Error } from "./s3-validation";

function limit(name: string, fallback: number) {
  const n = Number(process.env[name] || fallback);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`${name} must be a positive number of MB.`);
  }
  return Math.floor(n * 1024 * 1024);
}

/** Return the configured per-object streaming limit in bytes. */
export const maxObjectBytes = () => limit("S3_MAX_OBJECT_MB", 100);
/** Return the configured per-account storage quota in bytes. */
export const quotaBytes = () => limit("S3_ACCOUNT_QUOTA_MB", 1024);
/** Resolve the object storage directory independently of user-supplied keys. */
export const storageRoot = () =>
  resolve(process.env.S3_DATA_DIR || join(dirname(resolve(process.env.DATABASE_PATH || "./data/rivan.db")), "s3"));
/** Resolve a validated internal file ID inside the storage directory. */
export function filePath(id: string) {
  if (!/^[a-f0-9]{48}$/.test(id)) {
    throw new Error("Invalid internal storage file ID.");
  }
  return join(storageRoot(), id.slice(0, 2), id.slice(2, 4), id);
}

function allocate() {
  const fileId = randomBytes(24).toString("hex"),
    path = filePath(fileId);
  mkdirSync(dirname(path), { recursive: true });
  return { fileId, path, temp: `${path}.tmp` };
}

/** Remove stored bytes after commit, tolerating already-removed files. */
export function removeFile(id: string | null) {
  if (!id) {
    return;
  }
  try {
    unlinkSync(filePath(id));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error("S3 file cleanup failed", id, e);
    }
  }
}
export type StoredBytes = { fileId: string; size: number; etag: string };
/** Write a bounded payload atomically and calculate its MD5 ETag. */
export function writeBuffer(body: Buffer, available: number): StoredBytes {
  if (body.length > maxObjectBytes()) {
    throw new S3Error("Object exceeds S3_MAX_OBJECT_MB.", 413);
  }
  if (body.length > available) {
    throw new S3Error("Account storage quota exceeded.", 413);
  }
  const a = allocate();
  try {
    writeFileSync(a.temp, body, { flag: "wx" });
    renameSync(a.temp, a.path);
  } catch (e) {
    try {
      unlinkSync(a.temp);
    } catch {}
    throw e;
  }
  return { fileId: a.fileId, size: body.length, etag: `"${createHash("md5").update(body).digest("hex")}"` };
}

/** Backpressure is preserved: only one request chunk is held while writing. */
export async function writeStream(
  body: ReadableStream<Uint8Array> | null,
  available: () => number,
): Promise<StoredBytes> {
  const a = allocate(),
    hash = createHash("md5"),
    reader = body?.getReader();
  let size = 0;
  const handle = await open(a.temp, "wx");
  try {
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        size += value.byteLength;
        if (size > maxObjectBytes()) {
          throw new S3Error("Object exceeds S3_MAX_OBJECT_MB.", 413);
        }
        if (size > available()) {
          throw new S3Error("Account storage quota exceeded.", 413);
        }
        hash.update(value);
        let offset = 0;
        while (offset < value.length) {
          offset += (await handle.write(value, offset, value.length - offset)).bytesWritten;
        }
      }
    }
    await handle.close();
    await rename(a.temp, a.path);
    return { fileId: a.fileId, size, etag: `"${hash.digest("hex")}"` };
  } catch (e) {
    await reader?.cancel().catch(() => {});
    await handle.close().catch(() => {});
    await unlink(a.temp).catch(() => {});
    throw e;
  } finally {
    reader?.releaseLock();
  }
}

/** Open stored bytes for a full or ranged download. */
export function readFileStream(id: string, start?: number, end?: number) {
  return createReadStream(filePath(id), { start, end });
}

/** Validate an explicit content type or infer one from the object key. */
export function contentTypeFor(key: string, given?: string | null) {
  if (given) {
    if (given.length > 255 || /[\r\n\u0000]/.test(given)) {
      throw new S3Error("Invalid Content-Type.");
    }
    return given;
  }
  return (
    (
      {
        ".txt": "text/plain",
        ".log": "text/plain",
        ".html": "text/html",
        ".css": "text/css",
        ".js": "text/javascript",
        ".json": "application/json",
        ".csv": "text/csv",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".webp": "image/webp",
        ".pdf": "application/pdf",
        ".gz": "application/gzip",
      } as Record<string, string>
    )[extname(key).toLowerCase()] || "application/octet-stream"
  );
}
