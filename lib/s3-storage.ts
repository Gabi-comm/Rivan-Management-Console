import "server-only";
import { createHash, randomBytes } from "node:crypto";
import {
  mkdirSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  createReadStream,
  openSync,
  readSync,
  writeSync,
  closeSync,
} from "node:fs";
import { open, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve, extname } from "node:path";
import { encryptor, decryptor } from "./s3-crypto";
import { checksummer } from "./s3-checksum";
import type { ChecksumAlgorithm } from "./s3-types";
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

/** Maximum single request body; always below the 110 MB nginx limit. */
export const maxPartBytes = () => Math.min(limit("S3_MAX_PART_MB", 100), 100 * 1024 ** 2);

/** Return the configured per-account storage quota in bytes. */
export const quotaBytes = () => limit("S3_ACCOUNT_QUOTA_MB", 1024);

/** Resolve the object storage directory independently of user-supplied keys. */
export const storageRoot = () =>
  resolve(
    /* turbopackIgnore: true */ process.env.S3_DATA_DIR ||
      join(
        dirname(resolve(/* turbopackIgnore: true */ process.env.DATABASE_PATH || "./data/rivan.db")),
        "s3",
      ),
  );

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

export type StoredBytes = {
  fileId: string;
  size: number;
  etag: string;
  encrypted: boolean;
  checksum?: string;
};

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
    const cipher = encryptor(a.fileId);
    writeFileSync(a.temp, Buffer.concat([cipher.update(body), cipher.final()]), { flag: "wx" });
    renameSync(a.temp, a.path);
  } catch (e) {
    try {
      unlinkSync(a.temp);
    } catch {}
    throw e;
  }
  return {
    fileId: a.fileId,
    size: body.length,
    encrypted: true,
    etag: `"${createHash("md5").update(body).digest("hex")}"`,
  };
}

/** Backpressure is preserved: only one request chunk is held while writing. */
export async function writeStream(
  body: ReadableStream<Uint8Array> | null,
  available: () => number,
  options: { limit?: number; algorithm?: ChecksumAlgorithm; expected?: string } = {},
): Promise<StoredBytes> {
  const a = allocate(),
    hash = createHash("md5"),
    cipher = encryptor(a.fileId),
    digest = options.algorithm ? checksummer(options.algorithm) : null,
    reader = body?.getReader();
  let size = 0;
  const handle = await open(/* turbopackIgnore: true */ a.temp, "wx");
  try {
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        size += value.byteLength;
        if (size > (options.limit ?? Math.min(maxObjectBytes(), maxPartBytes()))) {
          throw new S3Error("Object exceeds S3_MAX_OBJECT_MB.", 413);
        }
        if (size > available()) {
          throw new S3Error("Account storage quota exceeded.", 413);
        }
        hash.update(value);
        digest?.update(value);
        const encrypted = cipher.update(value);
        let offset = 0;
        while (offset < encrypted.length) {
          offset += (await handle.write(encrypted, offset, encrypted.length - offset)).bytesWritten;
        }
      }
    }
    const checksum = digest?.digest();
    if (options.expected && options.expected !== checksum) {
      throw new S3Error("BadDigest: supplied checksum does not match the uploaded bytes.");
    }
    await handle.write(cipher.final());
    await handle.close();
    await rename(a.temp, a.path);
    return { fileId: a.fileId, size, encrypted: true, checksum, etag: `"${hash.digest("hex")}"` };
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
export function readFileStream(id: string, start?: number, end?: number, encrypted = true) {
  const source = createReadStream(filePath(id), { start, end });
  if (!encrypted) return source;
  const decipher = decryptor(id, start ?? 0);
  source.on("error", (error) => decipher.destroy(error));
  decipher.on("close", () => source.destroy());
  return source.pipe(decipher);
}

/** Bounded-memory local copy used by lazy replication and batch settlement. */
export function copyStoredFile(id: string, encrypted: boolean, available: number, algorithm?: ChecksumAlgorithm): StoredBytes {
  const a = allocate();
  const source = openSync(/* turbopackIgnore: true */ filePath(id), "r");
  const target = openSync(/* turbopackIgnore: true */ a.temp, "wx");
  const decipher = encrypted ? decryptor(id) : null;
  const cipher = encryptor(a.fileId);
  const hash = createHash("md5");
  const sum = algorithm ? checksummer(algorithm) : null;
  const buffer = Buffer.alloc(64 * 1024);
  let size = 0;
  try {
    let count: number;
    while ((count = readSync(source, buffer, 0, buffer.length, null)) > 0) {
      size += count;
      if (size > available || size > maxObjectBytes())
        throw new S3Error("Account storage quota exceeded.", 413);
      const bytes = decipher ? decipher.update(buffer.subarray(0, count)) : buffer.subarray(0, count);
      hash.update(bytes);
      sum?.update(bytes);
      const output = cipher.update(bytes);
      let offset = 0;
      while (offset < output.length) offset += writeSync(target, output, offset);
    }
    writeSync(target, cipher.final());
    closeSync(target);
    closeSync(source);
    renameSync(a.temp, a.path);
    return { fileId: a.fileId, size, etag: `"${hash.digest("hex")}"`, encrypted: true, ...(sum ? { checksum: sum.digest() } : {}) };
  } catch (error) {
    try {
      closeSync(source);
    } catch {}
    try {
      closeSync(target);
    } catch {}
    try {
      unlinkSync(a.temp);
    } catch {}
    throw error;
  }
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
