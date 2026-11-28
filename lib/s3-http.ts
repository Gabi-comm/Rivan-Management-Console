import "server-only";
import { Readable } from "node:stream";
import { db } from "./db";
import { getAccount } from "./session";
import { clientIp, rateLimit } from "./rate-limit";
import { parsePolicy, policyAllows, type PolicyAction } from "./s3-policy";
import { presignUrl, verifyPresign } from "./s3-presign";
import { readFileStream } from "./s3-storage";
import { S3Error, validateKey } from "./s3-validation";
import { objectKey } from "./s3-url";
import {
  createBucket,
  deleteBucket,
  deleteObjects,
  getObjectView,
  listObjects,
  objectOperation,
  putObjectStream,
  rawBucket,
  rawObject,
  settleS3,
  updateBucket,
  type Account,
  type BucketRow,
  type ObjectRow,
  type PutOptions,
} from "./s3-store";
import type { PresignInput } from "./s3-types";

/** Convert known S3 failures to structured HTTP responses. */
export function s3Error(e: unknown) {
  if (e instanceof S3Error) {
    return Response.json({ error: e.message, ...(e.errors ? { errors: e.errors } : {}) }, { status: e.status });
  }
  if (e instanceof SyntaxError || e instanceof TypeError) {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  console.error("S3 request failed", e);
  return Response.json({ error: "S3 request failed." }, { status: 500 });
}

/** Distinguish latest, null and explicitly named object versions. */
export function versionParam(url: URL): string | null | undefined {
  return url.searchParams.has("versionId")
    ? url.searchParams.get("versionId") === "null"
      ? null
      : url.searchParams.get("versionId")!
    : undefined;
}

function uploadOptions(req: Request): PutOptions {
  const metadata: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    if (key.startsWith("x-rivan-meta-")) {
      metadata[key.slice(13)] = value;
    }
  });
  return {
    contentType: req.headers.get("content-type") || undefined,
    storageClass: (req.headers.get("x-rivan-storage-class") || "STANDARD") as PutOptions["storageClass"],
    metadata,
  };
}
const SAFE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "sandbox allow-scripts allow-forms allow-popups allow-downloads",
  "Cross-Origin-Resource-Policy": "same-site",
  "Cache-Control": "private, no-store",
};
/** Stream object bytes with safe headers, range and conditional request support. */
export function objectResponse(req: Request, row: ObjectRow, download = false, status = 200) {
  if (row.delete_marker || !row.file_id) {
    throw new S3Error("Object not found.", 404);
  }
  const headers = new Headers({
    ...SAFE_HEADERS,
    "Content-Type": row.content_type,
    "Content-Length": String(row.size),
    ETag: row.etag,
    "Last-Modified": new Date(row.created_at).toUTCString(),
    "Accept-Ranges": "bytes",
  });
  // Next 16.4 strips Content-Length when adapting App Router responses to Node.
  headers.set("x-rivan-object-size", String(row.size));
  headers.set("x-rivan-version-id", row.version_id ?? "null");
  for (const [k, v] of Object.entries(JSON.parse(row.metadata) as Record<string, string>)) {
    headers.set(`x-rivan-meta-${k}`, v);
  }
  if (download) {
    const inline =
      new URL(req.url).searchParams.get("inline") === "1" &&
      /^(image\/|text\/|application\/pdf(?:;|$))/.test(row.content_type);
    const filename = row.key.split("/").at(-1) || "download";
    const fallbackName = filename.replace(/[^A-Za-z0-9._-]/g, "_");
    const encodedName = encodeURIComponent(filename).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`);
    headers.set(
      "Content-Disposition",
      `${inline ? "inline" : "attachment"}; filename="${fallbackName}"; filename*=UTF-8''${encodedName}`,
    );
  }
  const matches = req.headers
    .get("if-none-match")
    ?.split(",")
    .map(e => e.trim().replace(/^W\//, ""));
  if (status === 200 && matches?.some(e => e === "*" || e === row.etag)) {
    headers.delete("Content-Length");
    return new Response(null, { status: 304, headers });
  }
  let start = 0,
    end = row.size - 1;
  const range = req.headers.get("range"),
    ifRange = req.headers.get("if-range");
  if (status === 200 && range && (!ifRange || ifRange === row.etag || ifRange === headers.get("Last-Modified"))) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2]) || row.size === 0) {
      headers.set("Content-Range", `bytes */${row.size}`);
      headers.set("Content-Length", "0");
      return new Response(null, { status: 416, headers });
    }
    if (!match[1]) {
      start = Math.max(0, row.size - Number(match[2]));
    } else {
      start = Number(match[1]);
      if (match[2]) {
        end = Math.min(end, Number(match[2]));
      }
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= row.size) {
      headers.set("Content-Range", `bytes */${row.size}`);
      headers.set("Content-Length", "0");
      return new Response(null, { status: 416, headers });
    }
    headers.set("Content-Range", `bytes ${start}-${end}/${row.size}`);
    headers.set("Content-Length", String(end - start + 1));
    status = 206;
  }
  if (req.method === "HEAD" || row.size === 0) {
    return new Response(null, { status, headers });
  }
  return new Response(Readable.toWeb(readFileStream(row.file_id, start, end)) as ReadableStream<Uint8Array>, {
    status,
    headers,
  });
}
type ConsoleAction = "create" | "bucket" | "objects" | "object" | "object-op" | "presign";
/** Dispatch authenticated console operations through the owned-bucket store. */
export async function consoleS3(req: Request, action: ConsoleAction, bucket = "") {
  try {
    const account = await getAccount();
    if (!account) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const url = new URL(req.url),
      key = url.searchParams.get("key") ?? "";
    if (action === "create") {
      return Response.json(createBucket(account, await req.json()));
    }
    if (action === "bucket") {
      if (req.method === "DELETE") {
        deleteBucket(account, bucket);
      } else {
        updateBucket(account, bucket, await req.json());
      }
      return Response.json({ ok: true });
    }
    if (action === "objects") {
      if (req.method === "GET") {
        return Response.json(
          listObjects(account, bucket, {
            prefix: url.searchParams.get("prefix") || "",
            versions: url.searchParams.get("versions") === "1",
            token: url.searchParams.get("token"),
            ...(url.searchParams.has("limit") ? { limit: Number(url.searchParams.get("limit")) } : {}),
          }),
        );
      }
      if (req.method === "DELETE") {
        return Response.json(deleteObjects(account, bucket, await req.json()));
      }
      return Response.json(await putObjectStream(account, bucket, key, req.body, uploadOptions(req)));
    }
    if (action === "object") {
      const view = getObjectView(account, bucket, key, versionParam(url));
      if (!view || view.deleteMarker) {
        throw new S3Error("Object not found.", 404);
      }
      return objectResponse(req, rawObject(bucket, key, versionParam(url))!, true);
    }
    if (action === "object-op") {
      return Response.json(await objectOperation(account, bucket, await req.json()));
    }
    const input = (await req.json()) as PresignInput;
    validateKey(input.key);
    const b = rawBucket(input.bucket);
    if (!b || b.account_id !== account.id) {
      throw new S3Error("Bucket not found.", 404);
    }
    if (input.method === "GET" && !getObjectView(account, input.bucket, input.key, input.versionId)) {
      throw new S3Error("Object not found.", 404);
    }
    return Response.json(presignUrl(req, input));
  } catch (e) {
    return s3Error(e);
  }
}

function bucketOwner(b: BucketRow): Account {
  const a = db.prepare("SELECT account_id FROM accounts WHERE id = ?").get(b.account_id) as
    { account_id: string } | undefined;
  if (!a) {
    throw new S3Error("Bucket not found.", 404);
  }
  return { id: b.account_id, accountId: a.account_id };
}

function allowPolicy(req: Request, b: BucketRow, key: string | null, action: PolicyAction, accountId?: string) {
  const d = JSON.parse(b.data);
  return policyAllows(
    d.policy ? parsePolicy(d.policy, b.name) : null,
    action,
    b.name,
    key,
    clientIp(req),
    d.blockPublicAccess.restrictPublicBuckets,
    accountId,
  );
}

/** Serve policy-authorized or presigned objects and website documents. */
export async function publicS3(req: Request, bucket: string, segments: string[], website = false) {
  try {
    if (!rateLimit(`s3:${clientIp(req)}`, 120, 60_000)) {
      return Response.json({ error: "Too many requests." }, { status: 429 });
    }
    let b = rawBucket(bucket);
    if (!b) {
      throw new S3Error("Bucket not found.", 404);
    }
    const owner = bucketOwner(b);
    settleS3(owner);
    b = rawBucket(bucket)!;
    const url = new URL(req.url),
      versionId = versionParam(url);
    let key = objectKey(segments, url.searchParams.get("keyEncoding"));
    if (key && url.pathname.endsWith("/")) {
      key += "/";
    }
    if (website) {
      const config = JSON.parse(b.data).website;
      if (!config) {
        throw new S3Error("Website hosting is disabled.", 404);
      }
      if (!key || key.endsWith("/")) {
        key += config.indexDocument;
      }
      validateKey(key);
      let row = rawObject(bucket, key),
        status = 200;
      if ((!row || row.delete_marker) && !key.endsWith("/") && !url.pathname.endsWith("/")) {
        const indexKey = `${key}/${config.indexDocument}`;
        const index = Buffer.byteLength(indexKey) <= 1024 ? rawObject(bucket, indexKey) : null;
        if (index && !index.delete_marker && allowPolicy(req, b, indexKey, "s3:GetObject")) {
          return new Response(null, { status: 302, headers: { Location: `${url.pathname}/${url.search}` } });
        }
      }
      if (!allowPolicy(req, b, key, "s3:GetObject")) {
        throw new S3Error("Access denied by bucket policy or Block Public Access.", 403);
      }
      if (!row || row.delete_marker) {
        if (!config.errorDocument || !allowPolicy(req, b, config.errorDocument, "s3:GetObject")) {
          throw new S3Error("Object not found.", 404);
        }
        row = rawObject(bucket, config.errorDocument);
        status = 404;
      }
      if (!row || row.delete_marker) {
        throw new S3Error("Object not found.", 404);
      }
      return objectResponse(req, row, false, status);
    }
    const session = await getAccount();
    if (!key) {
      if (req.method !== "GET" || url.searchParams.get("list-type") !== "2") {
        throw new S3Error("Use ?list-type=2 to list a bucket.");
      }
      if (!allowPolicy(req, b, null, "s3:ListBucket", session?.accountId)) {
        throw new S3Error("Access denied by bucket policy or Block Public Access.", 403);
      }
      return Response.json(
        listObjects(owner, bucket, {
          prefix: url.searchParams.get("prefix") || "",
          token: url.searchParams.get("continuation-token"),
        }),
      );
    }
    validateKey(key);
    const method = req.method === "HEAD" ? "GET" : req.method;
    const signed = verifyPresign(
      method,
      bucket,
      key,
      versionId,
      url.searchParams.get("expires"),
      url.searchParams.get("signature"),
    );
    const action = ({ GET: "s3:GetObject", PUT: "s3:PutObject", DELETE: "s3:DeleteObject" } as const)[
      method as "GET" | "PUT" | "DELETE"
    ];
    if (!action || (!signed && !allowPolicy(req, b, key, action, session?.accountId))) {
      throw new S3Error("Access denied: a valid presigned URL or bucket policy grant is required.", 403);
    }
    if (method === "GET") {
      const row = rawObject(bucket, key, versionId);
      if (!row) {
        throw new S3Error("Object not found.", 404);
      }
      return objectResponse(req, row);
    }
    if (method === "PUT") {
      if (versionId !== undefined) {
        throw new S3Error("PUT cannot target an existing version.");
      }
      return Response.json(await putObjectStream(owner, bucket, key, req.body, uploadOptions(req)));
    }
    const result = deleteObjects(owner, bucket, {
      objects: [{ key, ...(versionId !== undefined ? { versionId } : {}) }],
    });
    if (result.errors.length) {
      throw new S3Error(result.errors[0].message);
    }
    return Response.json(result);
  } catch (e) {
    return s3Error(e);
  }
}
