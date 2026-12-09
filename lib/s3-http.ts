import "server-only";
import { Readable } from "node:stream";
import { db } from "./db";
import { getAccount } from "./session";
import { clientIp, rateLimit } from "./rate-limit";
import type { PolicyAction, PolicyContext } from "./s3-policy";
import { canAccess, requireAccess } from "./s3-auth";
import { dataOf, accountSettings, updateAccountSettings } from "./s3-config";
import { aliasPoint, accessPoints, createAccessPoint, updateAccessPoint } from "./s3-access-points";
import { analyzerFindings, archiveFinding } from "./s3-analyzer";
import { batchJobs, createBatchJob, updateBatchJob } from "./s3-batch";
import { eventHistory } from "./s3-events";
import { requestMetric, requestMetrics } from "./s3-request-metrics";
import { logRequest } from "./s3-logging";
import { corsHeaders } from "./s3-cors";
import {
  createMultipart,
  uploadPart,
  completeMultipart,
  abortMultipart,
  listMultipart,
} from "./s3-multipart";
import { S3_CLASS_PRICING } from "./pricing";
import { presignUrl, verifyPresign } from "./s3-presign";
import { readFileStream } from "./s3-storage";
import { S3Error, validateKey } from "./s3-validation";
import { objectKey } from "./s3-url";
import {
  createBucket,
  detailsOf,
  saveDetails,
  chargeUsage,
  getBucketView,
  listBucketViews,
  objects,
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
    return Response.json(
      { error: e.message, code: e.code, ...(e.errors ? { errors: e.errors } : {}) },
      { status: e.status },
    );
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

export function uploadOptions(req: Request): PutOptions {
  const metadata: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    if (key.startsWith("x-rivan-meta-")) {
      metadata[key.slice(13)] = value;
    }
  });
  const systemMetadata: Record<string, string> = {};
  for (const [header, canonical] of [
    ["cache-control", "Cache-Control"],
    ["content-disposition", "Content-Disposition"],
    ["content-encoding", "Content-Encoding"],
    ["content-language", "Content-Language"],
    ["expires", "Expires"],
  ] as const) {
    const value = req.headers.get(header);
    if (value !== null) systemMetadata[canonical] = value;
  }
  const redirect =
    req.headers.get("x-rivan-website-redirect-location") ??
    req.headers.get("x-amz-website-redirect-location");
  if (redirect) systemMetadata["x-amz-website-redirect-location"] = redirect;
  const algorithm = req.headers.get("x-rivan-checksum-algorithm") as PutOptions["checksumAlgorithm"];
  const encryption = req.headers.get("x-rivan-server-side-encryption");
  const mode = req.headers.get("x-rivan-object-lock-mode");
  const retain = req.headers.get("x-rivan-object-lock-retain-until-date");
  const hold = req.headers.get("x-rivan-object-lock-legal-hold");
  if (encryption && !["AES256", "aws:kms", "aws:kms:dsse"].includes(encryption))
    throw new S3Error("Invalid encryption header.");
  if (hold && !["ON", "OFF"].includes(hold)) throw new S3Error("Invalid legal hold header.");
  return {
    contentType: req.headers.get("content-type") || undefined,
    storageClass: (req.headers.get("x-rivan-storage-class") || "STANDARD") as PutOptions["storageClass"],
    metadata,
    systemMetadata,
    tags: [...new URLSearchParams(req.headers.get("x-rivan-tagging") ?? "")].map(([key, value]) => ({
      key,
      value,
    })),
    acl: (req.headers.get("x-rivan-acl") as PutOptions["acl"]) ?? undefined,
    checksumAlgorithm: algorithm || undefined,
    expectedChecksum: algorithm
      ? (req.headers.get(`x-rivan-checksum-${algorithm.toLowerCase()}`) ?? undefined)
      : undefined,
    ifMatch: req.headers.get("if-match") ?? undefined,
    ifNoneMatch: req.headers.get("if-none-match") ?? undefined,
    ...(encryption
      ? ({
          encryption: {
            type: encryption === "AES256" ? "SSE-S3" : encryption === "aws:kms" ? "SSE-KMS" : "DSSE-KMS",
            kmsKeyArn: null,
            bucketKey: false,
          },
        } as PutOptions)
      : {}),
    ...(mode || retain || hold
      ? {
          objectLock: {
            mode: mode as "GOVERNANCE" | "COMPLIANCE" | null,
            retainUntil: retain ? Date.parse(retain) : null,
            legalHold: hold === "ON",
          },
        }
      : {}),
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
  const view = detailsOf(row);
  const object = getReadView(row);
  if (!object.readable) throw new S3Error("InvalidObjectState: restore the archived object first.", 403);
  const headers = new Headers({
    ...SAFE_HEADERS,
    "Content-Type": row.content_type,
    "Content-Length": String(row.size),
    ETag: row.etag,
    "Last-Modified": new Date(row.created_at).toUTCString(),
    "Accept-Ranges": "bytes",
  });
  for (const [key, value] of Object.entries(view.systemMetadata)) {
    if (key.toLowerCase() !== "x-amz-website-redirect-location") headers.set(key, value);
  }
  headers.set(
    "x-amz-server-side-encryption",
    view.encryption.type === "SSE-S3"
      ? "AES256"
      : view.encryption.type === "SSE-KMS"
        ? "aws:kms"
        : "aws:kms:dsse",
  );
  if (view.checksum)
    headers.set(`x-amz-checksum-${view.checksum.algorithm.toLowerCase()}`, view.checksum.value);
  if (view.restore)
    headers.set(
      "x-amz-restore",
      `ongoing-request="${view.restore.ongoing}"${view.restore.expiresAt ? `, expiry-date="${new Date(view.restore.expiresAt).toUTCString()}"` : ""}`,
    );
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
    const encodedName = encodeURIComponent(filename).replace(
      /['()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16)}`,
    );
    headers.set(
      "Content-Disposition",
      `${inline ? "inline" : "attachment"}; filename="${fallbackName}"; filename*=UTF-8''${encodedName}`,
    );
  }
  const ifMatch = req.headers.get("if-match");
  const unmodified = req.headers.get("if-unmodified-since");
  if (
    (ifMatch && !ifMatch.split(",").some((v) => v.trim() === "*" || v.trim() === row.etag)) ||
    (!ifMatch && unmodified && Math.floor(row.created_at / 1000) > Date.parse(unmodified) / 1000)
  ) {
    headers.set("Content-Length", "0");
    return new Response(null, { status: 412, headers });
  }
  const modified = req.headers.get("if-modified-since");
  if (
    !req.headers.has("if-none-match") &&
    modified &&
    Math.floor(row.created_at / 1000) <= Date.parse(modified) / 1000
  ) {
    headers.delete("Content-Length");
    return new Response(null, { status: 304, headers });
  }
  const matches = req.headers
    .get("if-none-match")
    ?.split(",")
    .map((e) => e.trim().replace(/^W\//, ""));
  if (status === 200 && matches?.some((e) => e === "*" || e === row.etag)) {
    headers.delete("Content-Length");
    return new Response(null, { status: 304, headers });
  }
  let start = 0,
    end = row.size - 1;
  const range = req.headers.get("range"),
    ifRange = req.headers.get("if-range");
  if (
    status === 200 &&
    range &&
    (!ifRange || ifRange === row.etag || ifRange === headers.get("Last-Modified"))
  ) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2]) || (!match[1] && Number(match[2]) === 0) || row.size === 0) {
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
  view.lastAccessed = Date.now();
  if (row.storage_class === "INTELLIGENT_TIERING") view.tieringTier = "FREQUENT_ACCESS";
  saveDetails(row, view);
  return new Response(
    Readable.toWeb(readFileStream(row.file_id, start, end, !!row.encrypted)) as ReadableStream<Uint8Array>,
    {
      status,
      headers,
    },
  );
}
import { objectView as getReadView } from "./s3-store";

type ConsoleAction =
  | "create"
  | "bucket"
  | "objects"
  | "object"
  | "object-op"
  | "presign"
  | "multipart"
  | "access-points"
  | "access-point"
  | "account-settings"
  | "access-analyzer"
  | "batch-jobs"
  | "batch-job"
  | "events"
  | "request-metrics"
  | "folder-size";

type RequestMeta = { account?: Account | null };

/** Dispatch authenticated console operations through the owned-bucket store. */
async function consoleDispatch(req: Request, action: ConsoleAction, bucket = "", meta?: RequestMeta) {
  try {
    const account = await getAccount();
    if (meta) meta.account = account;
    if (!account) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const url = new URL(req.url),
      key = url.searchParams.get("key") ?? "";
    if (action === "account-settings")
      return Response.json(
        req.method === "GET"
          ? accountSettings(account)
          : updateAccountSettings(account, (await req.json()).blockPublicAccess),
      );
    if (action === "access-points")
      return Response.json(
        req.method === "GET"
          ? accessPoints(account, url.searchParams.get("bucket") ?? undefined)
          : createAccessPoint(account, await req.json()),
      );
    if (action === "access-point")
      return Response.json(
        updateAccessPoint(account, bucket, req.method === "DELETE" ? null : await req.json()),
      );
    if (action === "access-analyzer") {
      if (req.method === "GET") return Response.json(analyzerFindings(account));
      const input = await req.json();
      return Response.json(archiveFinding(account, input.bucket, input.action));
    }
    if (action === "batch-jobs")
      return Response.json(
        req.method === "GET" ? await batchJobs(account) : createBatchJob(account, await req.json()),
      );
    if (action === "batch-job") {
      if (req.method === "PATCH")
        return Response.json(await updateBatchJob(account, bucket, await req.json()));
      const job = (await batchJobs(account)).find((j) => j.id === bucket);
      if (!job) throw new S3Error("Job not found.", 404);
      return Response.json(job);
    }
    if (action === "create") {
      return Response.json(
        req.method === "GET" ? listBucketViews(account) : createBucket(account, await req.json()),
      );
    }
    if (["events", "request-metrics", "folder-size"].includes(action)) {
      const b = rawBucket(bucket);
      if (!b) throw new S3Error("Bucket not found.", 404);
      requireAccess(b, null, "s3:ListBucket", account, requestContext(req));
      settleS3(bucketOwner(b));
      if (action === "events") {
        if (b.account_id !== account.id) throw new S3Error("AccessDenied", 403);
        return Response.json(eventHistory(account, bucket, Number(url.searchParams.get("limit") ?? 100)));
      }
      if (action === "request-metrics") {
        requireAccess(b, null, "s3:GetMetricsConfiguration", account, requestContext(req));
        return Response.json(
          requestMetrics(
            account,
            bucket,
            url.searchParams.get("filter") ?? "EntireBucket",
            Number(url.searchParams.get("hours") ?? 3),
          ),
        );
      }
      const prefix = url.searchParams.get("prefix") ?? "";
      const rows = objects(bucket).filter((r) => r.is_latest && !r.delete_marker && r.key.startsWith(prefix));
      return Response.json({ prefix, objects: rows.length, bytes: rows.reduce((n, r) => n + r.size, 0) });
    }
    if (action === "multipart") {
      settleS3(account);
      const id = url.searchParams.get("uploadId") ?? "";
      if (req.method === "GET") return Response.json(listMultipart(account, bucket));
      if (req.method === "DELETE") {
        abortMultipart(account, bucket, id);
        return Response.json({ ok: true });
      }
      if (req.method === "PUT")
        return Response.json(
          await uploadPart(account, bucket, id, Number(url.searchParams.get("partNumber")), req.body),
        );
      return Response.json(
        id
          ? await completeMultipart(account, bucket, id, await req.json())
          : createMultipart(account, bucket, key, uploadOptions(req)),
      );
    }
    if (action === "bucket") {
      if (req.method === "GET") {
        const view = getBucketView(account, bucket);
        if (!view) throw new S3Error("Bucket not found.", 404);
        return Response.json(view);
      }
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
            search: url.searchParams.get("search") ?? undefined,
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
    if (!b) {
      throw new S3Error("Bucket not found.", 404);
    }
    requireAccess(
      b,
      input.key,
      input.method === "GET" ? "s3:GetObject" : "s3:PutObject",
      account,
      requestContext(req),
    );
    if (input.method === "GET") {
      const view = getObjectView(account, input.bucket, input.key, input.versionId);
      if (!view || view.deleteMarker) throw new S3Error("Object not found.", 404);
      if (!view.readable) throw new S3Error("InvalidObjectState: restore the archived object first.", 403);
    }
    return Response.json(presignUrl(req, input, account.accountId));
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

export function requestContext(req: Request): PolicyContext {
  const url = new URL(req.url);
  const context: PolicyContext = {
    "aws:SourceIp": clientIp(req),
    "aws:SecureTransport":
      (req.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "")) === "https",
    "aws:Referer": req.headers.get("referer") ?? undefined,
    "aws:UserAgent": req.headers.get("user-agent") ?? undefined,
    "s3:prefix": url.searchParams.get("prefix") ?? "",
    "s3:delimiter": url.searchParams.get("delimiter") ?? "/",
    "s3:max-keys": Number(url.searchParams.get("max-keys") ?? url.searchParams.get("limit") ?? 1000),
    "s3:x-amz-acl": req.headers.get("x-rivan-acl") ?? undefined,
    "s3:x-amz-server-side-encryption": req.headers.get("x-rivan-server-side-encryption") ?? undefined,
    "s3:object-lock-mode": req.headers.get("x-rivan-object-lock-mode") ?? undefined,
  };
  for (const [key, value] of new URLSearchParams(req.headers.get("x-rivan-tagging") ?? ""))
    context[`s3:RequestObjectTag/${key}`] = value;
  return context;
}

function allowPolicy(
  req: Request,
  b: BucketRow,
  key: string | null,
  action: PolicyAction,
  account?: Account | null,
  point?: ReturnType<typeof aliasPoint>,
) {
  return canAccess(
    b,
    key,
    action,
    account,
    requestContext(req),
    point,
    new URL(req.url).pathname.startsWith("/s3/") ? versionParam(new URL(req.url)) : undefined,
  );
}

function assertRequesterPays(
  req: Request,
  b: BucketRow,
  requesterPays: boolean,
  requester: Account | null | undefined,
) {
  if (
    requesterPays &&
    (!requester ||
      (requester.id !== b.account_id && req.headers.get("x-amz-request-payer") !== "requester"))
  ) {
    throw new S3Error(
      "AccessDenied: Requester Pays requires an authenticated requester and x-amz-request-payer: requester.",
      403,
    );
  }
}

/** Serve policy-authorized or presigned objects and website documents. */
async function publicDispatch(
  req: Request,
  bucket: string,
  segments: string[],
  website = false,
  meta?: RequestMeta,
) {
  try {
    if (!rateLimit(`s3:${clientIp(req)}`, 120, 60_000)) {
      return Response.json({ error: "Too many requests." }, { status: 429 });
    }
    const point = bucket.endsWith("-s3alias") ? aliasPoint(bucket) : null;
    if (bucket.endsWith("-s3alias") && !point) throw new S3Error("Access point not found.", 404);
    const requestedBucket = bucket;
    bucket = point?.bucket ?? bucket;
    const initialBucket = rawBucket(bucket);
    if (!initialBucket) {
      throw new S3Error("Bucket not found.", 404);
    }
    let b: BucketRow = initialBucket;
    const owner = bucketOwner(b);
    const session = await getAccount();
    if (meta) meta.account = session;
    const data = dataOf(b);
    if (point?.networkOrigin === "VPC")
      throw new S3Error("AccessDenied: this access point requires its VPC origin.", 403);
    if (req.method === "OPTIONS")
      return new Response(null, { status: 200, headers: corsHeaders(req, data.cors) });
    const url = new URL(req.url),
      versionId = versionParam(url);
    let key = objectKey(segments, url.searchParams.get("keyEncoding"));
    if (key && url.pathname.endsWith("/")) {
      key += "/";
    }
    if (website) {
      assertRequesterPays(req, b, data.requesterPays, session);
      settleS3(owner);
      b = rawBucket(bucket)!;
      const config = dataOf(b).website;
      if (!config) {
        throw new S3Error("Website hosting is disabled.", 404);
      }
      if (config.mode === "redirect") {
        if (!allowPolicy(req, b, key, "s3:GetObject", session, point)) throw new S3Error("AccessDenied", 403);
        return Response.redirect(
          `${config.protocol ?? url.protocol.replace(":", "")}://${config.hostName}/${key}${url.search}`,
          301,
        );
      }
      const routing = (code?: string) => {
        const rule = config.routingRules.find(
          (r) =>
            (!r.condition?.keyPrefixEquals || key.startsWith(r.condition.keyPrefixEquals)) &&
            (!r.condition?.httpErrorCodeReturnedEquals || r.condition.httpErrorCodeReturnedEquals === code),
        );
        if (!rule) return null;
        if (!allowPolicy(req, b, key || config.indexDocument, "s3:GetObject", session, point))
          throw new S3Error("AccessDenied", 403);
        const redirect = rule.redirect;
        const target = new URL(req.url);
        if (redirect.hostName) target.host = redirect.hostName;
        if (redirect.protocol) target.protocol = `${redirect.protocol}:`;
        const nextKey =
          redirect.replaceKeyWith ??
          (redirect.replaceKeyPrefixWith !== undefined
            ? redirect.replaceKeyPrefixWith + key.slice(rule.condition?.keyPrefixEquals?.length ?? 0)
            : key);
        target.pathname = redirect.hostName ? `/${nextKey}` : `/s3-website/${bucket}/${nextKey}`;
        return Response.redirect(target, Number(redirect.httpRedirectCode ?? 301));
      };
      const route = routing();
      if (route) return route;
      if (!key || key.endsWith("/")) {
        key += config.indexDocument;
      }
      validateKey(key);
      let row = rawObject(bucket, key),
        status = 200;
      if ((!row || row.delete_marker) && !key.endsWith("/") && !url.pathname.endsWith("/")) {
        const indexKey = `${key}/${config.indexDocument}`;
        const index = Buffer.byteLength(indexKey) <= 1024 ? rawObject(bucket, indexKey) : null;
        if (index && !index.delete_marker && allowPolicy(req, b, indexKey, "s3:GetObject", session, point)) {
          return new Response(null, { status: 302, headers: { Location: `${url.pathname}/${url.search}` } });
        }
      }
      if (!allowPolicy(req, b, key, "s3:GetObject", session, point)) {
        throw new S3Error("Access denied by bucket policy or Block Public Access.", 403);
      }
      if (!row || row.delete_marker) {
        const route = routing("404");
        if (route) return route;
        if (
          !config.errorDocument ||
          !allowPolicy(req, b, config.errorDocument, "s3:GetObject", session, point)
        ) {
          throw new S3Error("Object not found.", 404);
        }
        row = rawObject(bucket, config.errorDocument);
        status = 404;
      }
      if (!row || row.delete_marker) {
        throw new S3Error("Object not found.", 404);
      }
      if (!getReadView(row).readable)
        throw new S3Error("InvalidObjectState: restore the archived object first.", 403);
      const redirect = detailsOf(row).systemMetadata["x-amz-website-redirect-location"];
      if (redirect) return new Response(null, { status: 301, headers: { Location: redirect } });
      const page = objectResponse(req, row, false, status);
      // Website documents load in a CSP sandbox, so the page's origin is opaque ("null") and
      // every request it makes is cross-site. With CORP same-site the browser blocks the site's
      // own CSS, images and scripts. Website objects are public by policy, so allow them.
      page.headers.set("Cross-Origin-Resource-Policy", "cross-origin");
      return page;
    }
    if (!key) {
      if (req.method !== "GET" || url.searchParams.get("list-type") !== "2") {
        throw new S3Error("Use ?list-type=2 to list a bucket.");
      }
      assertRequesterPays(req, b, data.requesterPays, session);
      settleS3(owner);
      b = rawBucket(bucket)!;
      if (!allowPolicy(req, b, null, "s3:ListBucket", session, point)) {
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
      requestedBucket,
      key,
      versionId,
      url.searchParams.get("expires"),
      url.searchParams.get("signature"),
      Date.now(),
      url.searchParams.get("principal") ?? undefined,
    );
    const action = ({ GET: "s3:GetObject", PUT: "s3:PutObject", DELETE: "s3:DeleteObject" } as const)[
      method as "GET" | "PUT" | "DELETE"
    ];
    const signerNumber = url.searchParams.get("principal");
    const signer =
      signed && signerNumber
        ? (db.prepare("SELECT id FROM accounts WHERE account_id = ?").get(signerNumber) as
            { id: string } | undefined)
        : undefined;
    const principal = signed
      ? signerNumber
        ? signer
          ? { id: signer.id, accountId: signerNumber }
          : null
        : owner
      : session;
    if (signed && signerNumber && !signer)
      throw new S3Error("AccessDenied: signing account no longer exists.", 403);
    if (signed && meta) meta.account = principal;
    assertRequesterPays(req, b, data.requesterPays, principal);
    settleS3(owner);
    b = rawBucket(bucket)!;
    const requestedAction =
      method === "GET" && versionId !== undefined
        ? "s3:GetObjectVersion"
        : method === "DELETE" && versionId !== undefined
          ? "s3:DeleteObjectVersion"
          : action;
    if (!requestedAction || !allowPolicy(req, b, key, requestedAction, principal, point)) {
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
      return Response.json(
        await putObjectStream(principal ?? owner, bucket, key, req.body, uploadOptions(req)),
      );
    }
    const result = deleteObjects(principal ?? owner, bucket, {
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

/** Record request activity for both console and public entry points. */
async function observed(
  req: Request,
  bucketName: string,
  handle: (meta: RequestMeta) => Promise<Response>,
  cors = false,
) {
  const started = Date.now();
  const point = bucketName.endsWith("-s3alias") ? aliasPoint(bucketName) : null;
  const bucket = point
    ? rawBucket(point.bucket)
    : bucketName.endsWith("-s3alias")
      ? null
      : rawBucket(bucketName);
  const meta: RequestMeta = {};
  const response = await handle(meta);
  if (bucket) {
    const url = new URL(req.url);
    let key = url.searchParams.get("key") ?? "";
    if (!key && cors) {
      try {
        key = decodeURIComponent(url.pathname.split("/").slice(3).join("/"));
      } catch {}
    }
    const downloaded =
      req.method === "GET" && response.status < 300
        ? Number(response.headers.get("Content-Length") ?? response.headers.get("x-rivan-object-size") ?? 0)
        : 0;
    const uploaded =
      ["PUT", "POST"].includes(req.method) && response.status < 300
        ? Number(req.headers.get("content-length") ?? 0)
        : 0;
    const method = req.method === "GET" && (!key || url.searchParams.has("list-type")) ? "LIST" : req.method;
    requestMetric(
      bucket,
      method,
      response.status,
      key,
      uploaded,
      downloaded,
      Date.now() - started,
      point?.name,
    );
    const effectiveAccount = meta.account !== undefined ? meta.account : await getAccount();
    logRequest(
      bucket,
      req,
      response.status,
      key,
      effectiveAccount?.accountId ?? "-",
      clientIp(req),
      downloaded,
      Date.now() - started,
    );
    if (downloaded) {
      const row = key ? rawObject(bucket.name, key, versionParam(url)) : null;
      const retrieval = row ? S3_CLASS_PRICING[row.storage_class].retrievalPerGb : 0;
      const requesterPays = dataOf(bucket).requesterPays && effectiveAccount;
      chargeUsage(
        requesterPays ? effectiveAccount.id : bucket.account_id,
        (downloaded / 1024 ** 3) * (retrieval + (requesterPays ? 0.09 : 0)),
      );
    }
    if (cors && req.method !== "OPTIONS") {
      try {
        corsHeaders(req, dataOf(bucket).cors).forEach((value, key) => response.headers.set(key, value));
      } catch {}
    }
  }
  return response;
}

export async function consoleS3(req: Request, action: ConsoleAction, bucket = "") {
  try {
    if (
      !bucket ||
      ![
        "bucket",
        "objects",
        "object",
        "object-op",
        "multipart",
        "events",
        "request-metrics",
        "folder-size",
      ].includes(action)
    )
      return consoleDispatch(req, action, bucket);
    return await observed(req, bucket, async (meta) => {
      // Carry HTTP condition keys through synchronous store authorization calls.
      return withRequestContext(requestContext(req), () => consoleDispatch(req, action, bucket, meta));
    });
  } catch (error) {
    return s3Error(error);
  }
}

export async function publicS3(req: Request, bucket: string, segments: string[], website = false) {
  try {
    return await observed(
      req,
      bucket,
      (meta) =>
        withRequestContext(requestContext(req), () => publicDispatch(req, bucket, segments, website, meta)),
      true,
    );
  } catch (error) {
    return s3Error(error);
  }
}
import { withRequestContext } from "./s3-auth";
