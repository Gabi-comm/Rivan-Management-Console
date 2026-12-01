import "server-only";
import { handleEksRest, isEksHost } from "./eks-rest";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { db } from "./db";
import { markAccessKeyUsed } from "./access-keys";
import { authorizeIam, markPrincipalUsed, principalOf } from "./iam-auth";
import { handleIamRest, isIamHost, isStsHost } from "./iam-rest";
import { canonicalUserId } from "./s3-acl";
import { aclHeaders } from "./s3-rest-codecs";
import { withRequestContext, canAccess } from "./s3-auth";
import { aliasPoint } from "./s3-access-points";
import { accountNumber, dataOf } from "./s3-config";
import { logRequest } from "./s3-logging";
import { requestMetric } from "./s3-request-metrics";
import { rateLimit } from "./rate-limit";
import { S3_CLASS_PRICING } from "./pricing";
import { REGIONS } from "./regions";
import type { PolicyAction, PolicyContext } from "./s3-policy";
import { readFileStream } from "./s3-storage";
import {
  createMultipart,
  uploadPart,
  completeMultipart,
  abortMultipart,
  listMultipart,
} from "./s3-multipart";
import {
  chargeUsage,
  createBucket,
  deleteBucket,
  deleteObjects,
  detailsOf,
  objectOperation,
  objects,
  objectView,
  putObjectStream,
  rawBucket,
  rawObject,
  saveDetails,
  settleS3,
  updateBucket,
  listBucketViews,
  type Account,
  type BucketRow,
  type ObjectRow,
  type PutOptions,
} from "./s3-store";
import type { ChecksumAlgorithm, ObjectLockMode, StorageClass } from "./s3-types";
import { DEFAULT_BPA, S3Error } from "./s3-validation";
import {
  decodePath,
  decodePayload,
  parseQuery,
  readSmallBody,
  S3RestError,
  verifySigV4,
  type RawRequest,
  type SigV4Auth,
} from "./s3-sigv4";
import { child, children, parseXml, textOf, toXml, type XmlObject } from "./s3-xml";
import type { RestContext, RestResult, SubresourceHandlers } from "./s3-rest-types";
import {
  BUCKET_SUBRESOURCES,
  OBJECT_SUBRESOURCES,
  CONTROL_PREFIX,
  controlRequest,
  corsPreflight,
  corsResponseHeaders,
} from "./s3-rest-config";

/**
 * S3-compatible REST API (path-style), served on nginx :9000 by lib/s3-rest-server.ts.
 * Authentication: lib/s3-sigv4.ts. Authorization, storage and every bucket feature
 * reuse the console store (lib/s3-store.ts and friends), so console, /s3 URLs and
 * this endpoint enforce the same policies, ACLs, Block Public Access and Object Lock.
 */

export type RestRequest = RawRequest & {
  body: ReadableStream<Uint8Array> | null;
  /** Client address (X-Real-IP from nginx, else the socket peer). */
  ip: string;
  /** "https" when the original request used TLS. */
  protocol: "http" | "https";
};

const CHECKSUMS: ChecksumAlgorithm[] = ["CRC32", "CRC32C", "CRC64NVME", "SHA1", "SHA256"];
const SYSTEM_HEADERS: [string, string][] = [
  ["cache-control", "Cache-Control"],
  ["content-disposition", "Content-Disposition"],
  ["content-encoding", "Content-Encoding"],
  ["content-language", "Content-Language"],
  ["expires", "Expires"],
];

export const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, ".000Z");
const httpDate = (ms: number) => new Date(ms).toUTCString();
const quoteEtag = (etag: string) => (etag.startsWith('"') ? etag : `"${etag}"`);

export function xmlResult(root: string, value: XmlObject, status = 200, headers: Record<string, string> = {}): RestResult {
  return { status, headers: { "Content-Type": "application/xml", ...headers }, body: toXml(root, value) };
}

export const emptyResult = (status = 200, headers: Record<string, string> = {}): RestResult => ({
  status,
  headers,
  body: null,
});

/** Map store errors (S3Error) to S3 REST error codes. */
export function restError(e: unknown, bucket?: string, key?: string | null): S3RestError {
  if (e instanceof S3RestError) return e;
  if (e instanceof S3Error) {
    const m = e.message;
    const field = e.errors ? Object.keys(e.errors)[0] : undefined;
    if (/^Bucket not found|^Bucket name/.test(m) && e.status === 404)
      return new S3RestError("NoSuchBucket", "The specified bucket does not exist", 404, bucket ? { BucketName: bucket } : {});
    if (m === "Bucket name already exists")
      return new S3RestError("BucketAlreadyExists", "The requested bucket name is not available. The bucket namespace is shared by all users of the system. Please select a different name and try again.", 409);
    if (m === "You already own a bucket with this name")
      return new S3RestError("BucketAlreadyOwnedByYou", "Your previous request to create the named bucket succeeded and you already own it.", 409);
    if (field === "name") return new S3RestError("InvalidBucketName", m, 400);
    if (/^Bucket must be empty/.test(m)) return new S3RestError("BucketNotEmpty", "The bucket you tried to delete is not empty", 409);
    if (/^Abort incomplete multipart uploads/.test(m)) return new S3RestError("BucketNotEmpty", m, 409);
    if (/^Object not found/.test(m)) return new S3RestError("NoSuchKey", "The specified key does not exist.", 404, key ? { Key: key } : {});
    if (e.code === "NoSuchUpload")
      return new S3RestError("NoSuchUpload", "The specified upload does not exist. The upload ID may be invalid, or the upload may have been aborted or completed.", 404);
    if (e.code === "InvalidPartOrder" || /InvalidPartOrder/.test(m))
      return new S3RestError("InvalidPartOrder", "The list of parts was not in ascending order. Parts must be ordered by part number.", 400);
    if (e.code === "InvalidPart") return new S3RestError("InvalidPart", m, 400);
    if (e.code === "EntityTooSmall") return new S3RestError("EntityTooSmall", "Your proposed upload is smaller than the minimum allowed object size.", 400);
    if (e.status === 413)
      return /quota/i.test(m)
        ? new S3RestError("QuotaExceeded", m, 403)
        : new S3RestError("EntityTooLarge", "Your proposed upload exceeds the maximum allowed object size.", 400);
    if (e.code === "PreconditionFailed")
      return new S3RestError("PreconditionFailed", "At least one of the pre-conditions you specified did not hold", 412);
    if (e.code === "AccessDenied") return new S3RestError("AccessDenied", "Access Denied", 403);
    if (e.code === "InvalidObjectState")
      return new S3RestError("InvalidObjectState", "The operation is not valid for the object's storage class", 403);
    if (field === "versionId") return new S3RestError("InvalidArgument", "Invalid version id specified", 400);
    if (field === "key") return new S3RestError("KeyTooLongError", m, 400);
    if (/Object Lock|retention|legal hold/i.test(m) && e.status === 403) return new S3RestError("AccessDenied", m, 403);
    return new S3RestError(e.code === "InvalidRequest" ? "InvalidRequest" : e.code, m, e.status);
  }
  if (e instanceof SyntaxError) return new S3RestError("MalformedXML", "The XML you provided was not well-formed or did not validate against our published schema.", 400);
  console.error("S3 REST request failed", e);
  return new S3RestError("InternalError", "We encountered an internal error. Please try again.", 500);
}

function errorResult(err: S3RestError, requestId: string, resource: string, head: boolean): RestResult {
  const headers: Record<string, string> = { "Content-Type": "application/xml" };
  // Extra fields named x-amz-* (delete markers, content ranges) travel as headers, not XML.
  const extra = Object.fromEntries(Object.entries(err.extra).filter(([k]) => !k.startsWith("x-amz-")));
  for (const [k, v] of Object.entries(err.extra)) if (k.startsWith("x-amz-")) headers[k] = v;
  return {
    status: err.status,
    headers,
    body: head ? null : toXml("Error", { Code: err.code, Message: err.message, ...extra, Resource: resource, RequestId: requestId }, false),
  };
}

function policyContextFor(req: RestRequest, query: Map<string, string>): PolicyContext {
  const h = req.headers;
  const context: PolicyContext = {
    "aws:SourceIp": req.ip,
    "aws:SecureTransport": req.protocol === "https",
    "aws:Referer": h.referer,
    "aws:UserAgent": h["user-agent"],
    "s3:prefix": query.get("prefix") ?? "",
    "s3:delimiter": query.get("delimiter") ?? "",
    "s3:max-keys": Number(query.get("max-keys") ?? 1000),
    "s3:x-amz-acl": h["x-amz-acl"],
    "s3:x-amz-server-side-encryption": h["x-amz-server-side-encryption"],
    "s3:object-lock-mode": h["x-amz-object-lock-mode"],
  };
  for (const [k, v] of new URLSearchParams(h["x-amz-tagging"] ?? "")) context[`s3:RequestObjectTag/${k}`] = v;
  return context;
}

// ---------------- Header → store option mapping ----------------

export function checksumHeader(headers: Record<string, string>): { algorithm: ChecksumAlgorithm; value: string } | null {
  for (const algorithm of CHECKSUMS) {
    const value = headers[`x-amz-checksum-${algorithm.toLowerCase()}`];
    if (value) return { algorithm, value };
  }
  return null;
}

function storageClassHeader(value: string | undefined): StorageClass {
  if (!value) return "STANDARD";
  const v = value.toUpperCase();
  if (v === "REDUCED_REDUNDANCY") return "STANDARD";
  if (!(v in S3_CLASS_PRICING))
    throw new S3RestError("InvalidStorageClass", "The storage class you specified is not valid", 400);
  return v as StorageClass;
}

/** PutObject / CreateMultipartUpload / CopyObject (REPLACE) request headers → PutOptions. */
export function putOptionsFromHeaders(headers: Record<string, string>, trailerAlgorithm?: ChecksumAlgorithm): PutOptions {
  const metadata: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) if (k.startsWith("x-amz-meta-")) metadata[k.slice(11)] = v;
  const systemMetadata: Record<string, string> = {};
  for (const [header, canonical] of SYSTEM_HEADERS) if (headers[header] !== undefined) systemMetadata[canonical] = headers[header];
  // aws-chunked is a transfer detail, not object metadata.
  if (systemMetadata["Content-Encoding"]) {
    const encodings = systemMetadata["Content-Encoding"]
      .split(",")
      .map((e) => e.trim())
      .filter((e) => e && e !== "aws-chunked");
    if (encodings.length) systemMetadata["Content-Encoding"] = encodings.join(", ");
    else delete systemMetadata["Content-Encoding"];
  }
  if (headers["x-amz-website-redirect-location"])
    systemMetadata["x-amz-website-redirect-location"] = headers["x-amz-website-redirect-location"];
  const encryption = headers["x-amz-server-side-encryption"];
  if (encryption && !["AES256", "aws:kms", "aws:kms:dsse"].includes(encryption))
    throw new S3RestError("InvalidArgument", "The encryption method specified is not supported", 400, {
      ArgumentName: "x-amz-server-side-encryption",
      ArgumentValue: encryption,
    });
  if (headers["x-amz-server-side-encryption-customer-algorithm"])
    throw new S3RestError("NotImplemented", "SSE-C is not supported by Rivan S3.", 501);
  const mode = headers["x-amz-object-lock-mode"];
  const retain = headers["x-amz-object-lock-retain-until-date"];
  const hold = headers["x-amz-object-lock-legal-hold"];
  if (mode && !["GOVERNANCE", "COMPLIANCE"].includes(mode))
    throw new S3RestError("InvalidArgument", "Unknown wormMode directive.", 400);
  if ((mode && !retain) || (!mode && retain))
    throw new S3RestError("InvalidArgument", "x-amz-object-lock-retain-until-date and x-amz-object-lock-mode must both be supplied", 400);
  if (hold && !["ON", "OFF"].includes(hold)) throw new S3RestError("InvalidArgument", "Legal Hold must be either of 'ON' or 'OFF'", 400);
  const sum = checksumHeader(headers);
  const declared = (headers["x-amz-sdk-checksum-algorithm"] ?? headers["x-amz-checksum-algorithm"])?.toUpperCase() as
    | ChecksumAlgorithm
    | undefined;
  if (declared && !CHECKSUMS.includes(declared))
    throw new S3RestError("InvalidRequest", "Checksum algorithm provided is unsupported.", 400);
  const algorithm = sum?.algorithm ?? trailerAlgorithm ?? declared;
  const acl = aclHeaders(headers, "");
  return {
    contentType: headers["content-type"] || undefined,
    storageClass: storageClassHeader(headers["x-amz-storage-class"]),
    metadata,
    systemMetadata,
    tags: [...new URLSearchParams(headers["x-amz-tagging"] ?? "")].map(([key, value]) => ({ key, value })),
    ...(acl ? { acl } : {}),
    ...(algorithm ? { checksumAlgorithm: algorithm } : {}),
    ...(sum ? { expectedChecksum: sum.value } : {}),
    ...(headers["if-match"] ? { ifMatch: quoteEtag(headers["if-match"]) } : {}),
    ...(headers["if-none-match"] ? { ifNoneMatch: headers["if-none-match"] } : {}),
    ...(encryption
      ? {
          encryption: {
            type: encryption === "AES256" ? "SSE-S3" : encryption === "aws:kms" ? "SSE-KMS" : "DSSE-KMS",
            kmsKeyArn: null,
            bucketKey: headers["x-amz-server-side-encryption-bucket-key-enabled"] === "true",
          },
        }
      : {}),
    ...(mode || hold
      ? {
          objectLock: {
            mode: (mode as ObjectLockMode) ?? null,
            retainUntil: retain ? Date.parse(retain) : null,
            legalHold: hold === "ON",
          },
        }
      : {}),
  } as PutOptions;
}

// ---------------- Object response headers ----------------

export function versionHeader(bucket: BucketRow, row: ObjectRow): Record<string, string> {
  return row.version_id !== null || dataOf(bucket).versioning !== "Unversioned"
    ? { "x-amz-version-id": row.version_id ?? "null" }
    : {};
}

export function encryptionHeaders(view: ReturnType<typeof objectView>): Record<string, string> {
  const e = view.encryption;
  return {
    "x-amz-server-side-encryption": e.type === "SSE-S3" ? "AES256" : e.type === "SSE-KMS" ? "aws:kms" : "aws:kms:dsse",
    ...(e.kmsKeyArn ? { "x-amz-server-side-encryption-aws-kms-key-id": e.kmsKeyArn } : {}),
    ...(e.bucketKey ? { "x-amz-server-side-encryption-bucket-key-enabled": "true" } : {}),
  };
}

function objectHeaders(ctx: RestContext, bucket: BucketRow, row: ObjectRow): Record<string, string> {
  const view = objectView(row);
  const h: Record<string, string> = {
    "Content-Type": row.content_type,
    ETag: row.etag,
    "Last-Modified": httpDate(row.created_at),
    "Accept-Ranges": "bytes",
    ...versionHeader(bucket, row),
    ...encryptionHeaders(view),
  };
  for (const [k, v] of Object.entries(view.systemMetadata)) h[k] = v;
  for (const [k, v] of Object.entries(view.metadata)) h[`x-amz-meta-${k}`] = v;
  if (row.storage_class !== "STANDARD") h["x-amz-storage-class"] = row.storage_class;
  if (view.tags.length) h["x-amz-tagging-count"] = String(view.tags.length);
  if (view.multipartParts) h["x-amz-mp-parts-count"] = String(view.multipartParts);
  if (view.replicationStatus) h["x-amz-replication-status"] = view.replicationStatus;
  if (view.objectLock.mode && view.objectLock.retainUntil) {
    h["x-amz-object-lock-mode"] = view.objectLock.mode;
    h["x-amz-object-lock-retain-until-date"] = iso(view.objectLock.retainUntil);
  }
  if (dataOf(bucket).objectLock.enabled) h["x-amz-object-lock-legal-hold"] = view.objectLock.legalHold ? "ON" : "OFF";
  if (view.restore)
    h["x-amz-restore"] = `ongoing-request="${view.restore.ongoing}"${view.restore.expiresAt ? `, expiry-date="${httpDate(view.restore.expiresAt)}"` : ""}`;
  if (view.checksum && ctx.headers["x-amz-checksum-mode"]?.toUpperCase() === "ENABLED") {
    h[`x-amz-checksum-${view.checksum.algorithm.toLowerCase()}`] = view.checksum.value;
    h["x-amz-checksum-type"] = view.checksum.type;
  }
  if (ctx.point) h["x-amz-access-point-alias"] = "true";
  return h;
}

// ---------------- Listing ----------------

type Entry = { key: string; row: ObjectRow };

function sortedRows(bucket: string, versions: boolean): Entry[] {
  return objects(bucket)
    .filter((r) => versions || (r.is_latest && !r.delete_marker))
    .map((row) => ({ key: row.key, row }))
    .sort((a, b) => {
      const c = Buffer.compare(Buffer.from(a.key), Buffer.from(b.key));
      return c !== 0 ? c : b.row.created_at - a.row.created_at;
    });
}

const keyAfter = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b)) > 0;

function maxKeys(query: Map<string, string>, name = "max-keys") {
  const raw = query.get(name);
  if (raw === undefined) return 1000;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n))
    throw new S3RestError("InvalidArgument", `Provided ${name} not an integer or within integer range`, 400, {
      ArgumentName: name,
      ArgumentValue: raw,
    });
  return Math.min(n, 1000);
}

function encodeKey(value: string, url: boolean) {
  return url ? encodeURIComponent(value).replace(/%2F/g, "/") : value;
}

function ownerXml(bucket: BucketRow) {
  const owner = accountNumber(bucket.account_id);
  return { ID: canonicalUserId(owner), DisplayName: owner };
}

/** Walk sorted entries applying prefix, delimiter (common prefixes), a start marker and max-keys. */
function page(
  entries: Entry[],
  opts: { prefix: string; delimiter: string; after: (e: Entry) => boolean; max: number },
) {
  const contents: Entry[] = [];
  const prefixes: string[] = [];
  let truncated = false;
  let last: { key: string; entry?: Entry } | null = null;
  for (const e of entries) {
    if (!e.key.startsWith(opts.prefix) || !opts.after(e)) continue;
    let common: string | null = null;
    if (opts.delimiter) {
      const i = e.key.indexOf(opts.delimiter, opts.prefix.length);
      if (i >= 0) common = e.key.slice(0, i + opts.delimiter.length);
    }
    if (common !== null && prefixes.at(-1) === common) continue;
    if (contents.length + prefixes.length >= opts.max) {
      truncated = true;
      break;
    }
    if (common !== null) {
      prefixes.push(common);
      last = { key: common };
    } else {
      contents.push(e);
      last = { key: e.key, entry: e };
    }
  }
  return { contents, prefixes, truncated, last };
}

function listObjectsResult(ctx: RestContext, bucket: BucketRow): RestResult {
  const q = ctx.query;
  const v2 = q.get("list-type") === "2";
  if (q.has("list-type") && !v2) throw new S3RestError("InvalidArgument", "Invalid List Type specified", 400);
  const prefix = q.get("prefix") ?? "";
  const delimiter = q.get("delimiter") ?? "";
  const encoding = q.get("encoding-type");
  if (encoding && encoding !== "url") throw new S3RestError("InvalidArgument", "Invalid Encoding Method specified in Request", 400);
  const url = encoding === "url";
  const max = maxKeys(q);
  ctx.authorize("s3:ListBucket");
  let marker = "";
  if (v2) {
    const token = q.get("continuation-token");
    if (token !== undefined) {
      try {
        const parsed = JSON.parse(Buffer.from(token, "base64url").toString()) as { k: string };
        if (typeof parsed.k !== "string") throw new Error();
        marker = parsed.k;
      } catch {
        throw new S3RestError("InvalidArgument", "The continuation token provided is incorrect", 400, { ArgumentName: "continuation-token" });
      }
    } else marker = q.get("start-after") ?? "";
  } else marker = q.get("marker") ?? "";
  const result = page(sortedRows(bucket.name, false), {
    prefix,
    delimiter,
    max,
    after: (e) => !marker || keyAfter(e.key, marker),
  });
  const fetchOwner = !v2 || q.get("fetch-owner") === "true";
  const contents = result.contents.map(({ row }) => {
    const view = objectView(row);
    return {
      Key: encodeKey(row.key, url),
      LastModified: iso(row.created_at),
      ETag: row.etag,
      ...(view.checksum ? { ChecksumAlgorithm: view.checksum.algorithm, ChecksumType: view.checksum.type } : {}),
      Size: row.size,
      ...(fetchOwner ? { Owner: { ID: view.ownerId, DisplayName: accountNumber(bucket.account_id) } } : {}),
      StorageClass: row.storage_class,
      ...(view.restore ? { RestoreStatus: { IsRestoreInProgress: view.restore.ongoing, ...(view.restore.expiresAt ? { RestoreExpiryDate: iso(view.restore.expiresAt) } : {}) } } : {}),
    };
  });
  const common = result.prefixes.map((p) => ({ Prefix: encodeKey(p, url) }));
  const body: XmlObject = v2
    ? {
        Name: ctx.requestedBucket,
        Prefix: encodeKey(prefix, url),
        ...(q.has("continuation-token") ? { ContinuationToken: q.get("continuation-token")! } : {}),
        ...(q.has("start-after") ? { StartAfter: encodeKey(q.get("start-after")!, url) } : {}),
        KeyCount: contents.length + common.length,
        MaxKeys: max,
        ...(delimiter ? { Delimiter: encodeKey(delimiter, url) } : {}),
        IsTruncated: result.truncated,
        ...(result.truncated && result.last
          ? { NextContinuationToken: Buffer.from(JSON.stringify({ k: result.last.key })).toString("base64url") }
          : {}),
        ...(url ? { EncodingType: "url" } : {}),
        Contents: contents,
        CommonPrefixes: common,
      }
    : {
        Name: ctx.requestedBucket,
        Prefix: encodeKey(prefix, url),
        Marker: encodeKey(marker, url),
        ...(result.truncated && delimiter && result.last ? { NextMarker: encodeKey(result.last.key, url) } : {}),
        MaxKeys: max,
        ...(delimiter ? { Delimiter: encodeKey(delimiter, url) } : {}),
        IsTruncated: result.truncated,
        ...(url ? { EncodingType: "url" } : {}),
        Contents: contents,
        CommonPrefixes: common,
      };
  return xmlResult("ListBucketResult", body);
}

function listVersionsResult(ctx: RestContext, bucket: BucketRow): RestResult {
  const q = ctx.query;
  const prefix = q.get("prefix") ?? "";
  const delimiter = q.get("delimiter") ?? "";
  const encoding = q.get("encoding-type");
  if (encoding && encoding !== "url") throw new S3RestError("InvalidArgument", "Invalid Encoding Method specified in Request", 400);
  const url = encoding === "url";
  const max = maxKeys(q);
  ctx.authorize("s3:ListBucketVersions");
  const keyMarker = q.get("key-marker") ?? "";
  const versionMarker = q.get("version-id-marker");
  if (versionMarker !== undefined && !keyMarker)
    throw new S3RestError("InvalidArgument", "A version-id marker cannot be specified without a key marker.", 400);
  const entries = sortedRows(bucket.name, true);
  let passedVersion = versionMarker === undefined;
  const result = page(entries, {
    prefix,
    delimiter,
    max,
    after: (e) => {
      if (!keyMarker) return true;
      if (keyAfter(e.key, keyMarker)) return true;
      if (e.key !== keyMarker || versionMarker === undefined) return false;
      if (passedVersion) return true;
      if ((e.row.version_id ?? "null") === versionMarker) passedVersion = true;
      return false;
    },
  });
  const owner = ownerXml(bucket);
  const versions: XmlObject[] = [];
  const markers: XmlObject[] = [];
  for (const { row } of result.contents) {
    const common = {
      Key: encodeKey(row.key, url),
      VersionId: row.version_id ?? "null",
      IsLatest: !!row.is_latest,
      LastModified: iso(row.created_at),
      Owner: owner,
    };
    if (row.delete_marker) markers.push(common);
    else {
      const view = objectView(row);
      versions.push({
        Key: common.Key,
        VersionId: common.VersionId,
        IsLatest: common.IsLatest,
        LastModified: common.LastModified,
        ETag: row.etag,
        ...(view.checksum ? { ChecksumAlgorithm: view.checksum.algorithm, ChecksumType: view.checksum.type } : {}),
        Size: row.size,
        StorageClass: row.storage_class,
        Owner: { ID: view.ownerId, DisplayName: owner.DisplayName },
      });
    }
  }
  const last = result.last;
  return xmlResult("ListVersionsResult", {
    Name: ctx.requestedBucket,
    Prefix: encodeKey(prefix, url),
    KeyMarker: encodeKey(keyMarker, url),
    VersionIdMarker: versionMarker ?? "",
    ...(result.truncated && last
      ? {
          NextKeyMarker: encodeKey(last.key, url),
          ...(last.entry ? { NextVersionIdMarker: last.entry.row.version_id ?? "null" } : {}),
        }
      : {}),
    MaxKeys: max,
    ...(delimiter ? { Delimiter: encodeKey(delimiter, url) } : {}),
    IsTruncated: result.truncated,
    ...(url ? { EncodingType: "url" } : {}),
    Version: versions,
    DeleteMarker: markers,
    CommonPrefixes: result.prefixes.map((p) => ({ Prefix: encodeKey(p, url) })),
  });
}

function listUploadsResult(ctx: RestContext, bucket: BucketRow): RestResult {
  const q = ctx.query;
  const prefix = q.get("prefix") ?? "";
  const delimiter = q.get("delimiter") ?? "";
  const url = q.get("encoding-type") === "url";
  const max = maxKeys(q, "max-uploads");
  const keyMarker = q.get("key-marker") ?? "";
  const uploadMarker = q.get("upload-id-marker");
  ctx.authorize("s3:ListBucketMultipartUploads");
  const uploads = listMultipart(ctx.actor(), bucket.name).sort(
    (a, b) => Buffer.compare(Buffer.from(a.key), Buffer.from(b.key)) || a.initiatedAt - b.initiatedAt,
  );
  let passed = uploadMarker === undefined;
  const contents: typeof uploads = [];
  const prefixes: string[] = [];
  let truncated = false;
  let last: { key: string; uploadId?: string } | null = null;
  for (const u of uploads) {
    if (!u.key.startsWith(prefix)) continue;
    if (keyMarker && !keyAfter(u.key, keyMarker)) {
      if (u.key !== keyMarker || uploadMarker === undefined) continue;
      if (!passed) {
        if (u.uploadId === uploadMarker) passed = true;
        continue;
      }
    }
    let common: string | null = null;
    if (delimiter) {
      const i = u.key.indexOf(delimiter, prefix.length);
      if (i >= 0) common = u.key.slice(0, i + delimiter.length);
    }
    if (common !== null && prefixes.at(-1) === common) continue;
    if (contents.length + prefixes.length >= max) {
      truncated = true;
      break;
    }
    if (common !== null) {
      prefixes.push(common);
      last = { key: common };
    } else {
      contents.push(u);
      last = { key: u.key, uploadId: u.uploadId };
    }
  }
  const owner = ownerXml(bucket);
  return xmlResult("ListMultipartUploadsResult", {
    Bucket: ctx.requestedBucket,
    KeyMarker: encodeKey(keyMarker, url),
    UploadIdMarker: uploadMarker ?? "",
    ...(truncated && last ? { NextKeyMarker: encodeKey(last.key, url), NextUploadIdMarker: last.uploadId ?? "" } : {}),
    Prefix: encodeKey(prefix, url),
    ...(delimiter ? { Delimiter: delimiter } : {}),
    MaxUploads: max,
    IsTruncated: truncated,
    ...(url ? { EncodingType: "url" } : {}),
    Upload: contents.map((u) => ({
      Key: encodeKey(u.key, url),
      UploadId: u.uploadId,
      Initiator: { ID: owner.ID, DisplayName: owner.DisplayName },
      Owner: owner,
      StorageClass: u.storageClass,
      Initiated: iso(u.initiatedAt),
    })),
    CommonPrefixes: prefixes.map((p) => ({ Prefix: encodeKey(p, url) })),
  });
}

// ---------------- Service and bucket operations ----------------

function listBuckets(ctx: RestContext): RestResult {
  if (!ctx.principal) throw new S3RestError("AccessDenied", "Access Denied", 403);
  const q = ctx.query;
  const prefix = q.get("prefix") ?? "";
  const region = q.get("bucket-region");
  let buckets = listBucketViews(ctx.principal)
    .filter((b) => b.name.startsWith(prefix) && (!region || b.region === region))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const max = q.has("max-buckets") ? Math.min(10000, Math.max(1, Number(q.get("max-buckets")) || 10000)) : 10000;
  const token = q.get("continuation-token");
  if (token) buckets = buckets.filter((b) => b.name > Buffer.from(token, "base64url").toString());
  const pageBuckets = buckets.slice(0, max);
  return xmlResult("ListAllMyBucketsResult", {
    Owner: { ID: canonicalUserId(ctx.principal.accountId), DisplayName: ctx.principal.accountId },
    Buckets: { Bucket: pageBuckets.map((b) => ({ Name: b.name, CreationDate: iso(b.createdAt), BucketRegion: b.region })) },
    ...(buckets.length > max ? { ContinuationToken: Buffer.from(pageBuckets.at(-1)!.name).toString("base64url") } : {}),
    ...(prefix ? { Prefix: prefix } : {}),
  });
}

async function createBucketOp(ctx: RestContext, name: string, signingRegion: string | null): Promise<RestResult> {
  if (!ctx.principal) throw new S3RestError("AccessDenied", "Access Denied", 403);
  const body = await ctx.body();
  let region = "us-east-1";
  if (body.length) {
    const doc = parseXml(body);
    if (doc.name !== "CreateBucketConfiguration") throw new S3RestError("MalformedXML", "The XML you provided was not well-formed or did not validate against our published schema.", 400);
    const constraint = textOf(doc, "LocationConstraint");
    if (constraint) region = constraint === "EU" ? "eu-west-1" : constraint;
    if (child(doc, "Bucket") || child(doc, "Location"))
      throw new S3RestError("InvalidRequest", "Directory buckets are not supported by Rivan S3.", 400);
  }
  if (!REGIONS.some((r) => r.code === region))
    throw new S3RestError("InvalidLocationConstraint", "The specified location-constraint is not valid", 400, { LocationConstraint: region });
  if (signingRegion && signingRegion !== region && signingRegion !== "us-east-1" && body.length === 0)
    throw new S3RestError("IllegalLocationConstraintException", `The unspecified location constraint is incompatible for the region specific endpoint this request was sent to.`, 400);
  const ownership = ctx.headers["x-amz-object-ownership"] as "BucketOwnerEnforced" | "BucketOwnerPreferred" | "ObjectWriter" | undefined;
  if (ownership && !["BucketOwnerEnforced", "BucketOwnerPreferred", "ObjectWriter"].includes(ownership))
    throw new S3RestError("InvalidArgument", "Invalid x-amz-object-ownership header", 400);
  const acl = aclHeaders(ctx.headers, ctx.principal.accountId);
  if (acl && (ownership ?? "BucketOwnerEnforced") === "BucketOwnerEnforced" && (typeof acl !== "string" || !["private", "bucket-owner-full-control"].includes(acl)))
    throw new S3RestError("InvalidBucketAclWithObjectOwnership", "Bucket cannot have ACLs set with ObjectOwnership's BucketOwnerEnforced setting", 400);
  const existing = rawBucket(name);
  if (existing) {
    throw existing.account_id === ctx.principal.id
      ? new S3RestError("BucketAlreadyOwnedByYou", "Your previous request to create the named bucket succeeded and you already own it.", 409, { BucketName: name })
      : new S3RestError("BucketAlreadyExists", "The requested bucket name is not available. The bucket namespace is shared by all users of the system. Please select a different name and try again.", 409, { BucketName: name });
  }
  const { normalizeAcl } = await import("./s3-acl");
  // Validate grants before creating anything: a rejected ACL must not leave a bucket.
  const normalizedAcl = acl && acl !== "private" ? normalizeAcl(acl, ctx.principal.accountId, ctx.principal.accountId, DEFAULT_BPA) : null;
  createBucket(ctx.principal, {
    name,
    region,
    versioning: false,
    blockPublicAccess: { ...DEFAULT_BPA },
    tags: [],
    objectOwnership: ownership ?? "BucketOwnerEnforced",
    objectLock: ctx.headers["x-amz-bucket-object-lock-enabled"]?.toLowerCase() === "true",
  });
  if (normalizedAcl) {
    // New buckets have Block Public Access on, so public canned ACLs fail here like AWS.
    updateBucket(ctx.principal, name, {
      op: "acl",
      acl: normalizedAcl,
    });
  }
  return emptyResult(200, { Location: `/${name}` });
}

async function deleteObjectsOp(ctx: RestContext, bucket: BucketRow): Promise<RestResult> {
  if (!ctx.headers["content-md5"] && !checksumHeader(ctx.headers) && !ctx.headers["x-amz-sdk-checksum-algorithm"])
    throw new S3RestError("InvalidRequest", "Missing required header for this request: Content-MD5 OR x-amz-checksum-*", 400);
  const doc = parseXml(await ctx.body());
  if (doc.name !== "Delete") throw new S3RestError("MalformedXML", "The XML you provided was not well-formed or did not validate against our published schema.", 400);
  const quiet = textOf(doc, "Quiet") === "true";
  const items = children(doc, "Object").map((o) => {
    const key = textOf(o, "Key");
    if (key === undefined) throw new S3RestError("MalformedXML", "The XML you provided was not well-formed or did not validate against our published schema.", 400);
    const v = textOf(o, "VersionId");
    return { key, ...(v !== undefined ? { versionId: v === "null" ? null : v } : {}) };
  });
  if (!items.length || items.length > 1000)
    throw new S3RestError("MalformedXML", "The XML you provided was not well-formed or did not validate against our published schema.", 400);
  const bypass = ctx.headers["x-amz-bypass-governance-retention"]?.toLowerCase() === "true";
  const deleted: XmlObject[] = [];
  const errors: XmlObject[] = [];
  const allowed: typeof items = [];
  for (const item of items) {
    try {
      ctx.authorize(item.versionId === undefined ? "s3:DeleteObject" : "s3:DeleteObjectVersion", item.key, item.versionId);
      if (bypass) ctx.authorize("s3:BypassGovernanceRetention", item.key, item.versionId);
      allowed.push(item);
    } catch (e) {
      const err = restError(e, bucket.name, item.key);
      errors.push({ Key: item.key, ...(item.versionId !== undefined ? { VersionId: item.versionId ?? "null" } : {}), Code: err.code, Message: err.message });
    }
  }
  if (allowed.length) {
    const result = deleteObjects(ctx.actor(), bucket.name, { objects: allowed, bypassGovernanceRetention: bypass });
    for (const d of result.deleted) {
      if (quiet) continue;
      const requested = allowed.find((i) => i.key === d.key);
      deleted.push(
        requested?.versionId !== undefined
          ? { Key: d.key, VersionId: requested.versionId ?? "null", ...(d.deleteMarker ? { DeleteMarker: true, DeleteMarkerVersionId: requested.versionId ?? "null" } : {}) }
          : { Key: d.key, ...(d.deleteMarker ? { DeleteMarker: true, DeleteMarkerVersionId: d.versionId ?? "null" } : {}) },
      );
    }
    for (const e of result.errors) {
      const err = restError(new S3Error(e.message, e.code === "AccessDenied" ? 403 : 400, undefined, e.code), bucket.name, e.key);
      errors.push({ Key: e.key, ...(e.versionId !== undefined ? { VersionId: e.versionId ?? "null" } : {}), Code: err.code, Message: err.message });
    }
  }
  return xmlResult("DeleteResult", { Deleted: deleted, Error: errors });
}

// ---------------- Object operations ----------------

function conditional(ctx: RestContext, row: ObjectRow, headers: Record<string, string>): RestResult | null {
  const h = ctx.headers;
  const etagMatches = (list: string) =>
    list.split(",").some((v) => {
      const t = v.trim().replace(/^W\//, "");
      return t === "*" || quoteEtag(t) === row.etag;
    });
  const modifiedSec = Math.floor(row.created_at / 1000);
  if (h["if-match"] && !etagMatches(h["if-match"]))
    throw new S3RestError("PreconditionFailed", "At least one of the pre-conditions you specified did not hold", 412, { Condition: "If-Match" });
  if (!h["if-match"] && h["if-unmodified-since"] && modifiedSec > Date.parse(h["if-unmodified-since"]) / 1000)
    throw new S3RestError("PreconditionFailed", "At least one of the pre-conditions you specified did not hold", 412, { Condition: "If-Unmodified-Since" });
  if (h["if-none-match"] && etagMatches(h["if-none-match"])) return { status: 304, headers, body: null };
  if (!h["if-none-match"] && h["if-modified-since"] && modifiedSec <= Date.parse(h["if-modified-since"]) / 1000)
    return { status: 304, headers, body: null };
  return null;
}

function getObjectOp(ctx: RestContext, bucket: BucketRow, key: string): RestResult {
  const head = ctx.method === "HEAD";
  ctx.authorize(ctx.versionId === undefined ? "s3:GetObject" : "s3:GetObjectVersion", key, ctx.versionId);
  const row = rawObject(bucket.name, key, ctx.versionId);
  if (!row) {
    throw ctx.versionId !== undefined
      ? new S3RestError("NoSuchVersion", "The specified version does not exist.", 404, { Key: key, VersionId: ctx.versionId ?? "null" })
      : new S3RestError("NoSuchKey", "The specified key does not exist.", 404, { Key: key });
  }
  if (row.delete_marker) {
    const markerHeaders = { "x-amz-delete-marker": "true", "x-amz-version-id": row.version_id ?? "null" };
    throw ctx.versionId !== undefined
      ? new S3RestError("MethodNotAllowed", "The specified method is not allowed against this resource.", 405, { Method: ctx.method, ResourceType: "DeleteMarker", ...markerHeaders, "x-amz-last-modified": httpDate(row.created_at) })
      : new S3RestError("NoSuchKey", "The specified key does not exist.", 404, { Key: key, ...markerHeaders });
  }
  const view = objectView(row);
  if (!view.readable)
    throw new S3RestError("InvalidObjectState", "The operation is not valid for the object's storage class", 403, { StorageClass: row.storage_class });
  const headers = objectHeaders(ctx, bucket, row);
  const overrides: [string, string][] = [
    ["response-content-type", "Content-Type"],
    ["response-content-language", "Content-Language"],
    ["response-expires", "Expires"],
    ["response-cache-control", "Cache-Control"],
    ["response-content-disposition", "Content-Disposition"],
    ["response-content-encoding", "Content-Encoding"],
  ];
  for (const [param, header] of overrides) {
    const value = ctx.query.get(param);
    if (value === undefined) continue;
    if (!ctx.principal) throw new S3RestError("InvalidRequest", "Request specific response headers cannot be used for anonymous GET requests.", 400);
    if (/[\r\n]/.test(value)) throw new S3RestError("InvalidArgument", "Invalid response header value.", 400);
    headers[header] = value;
  }
  const notModified = conditional(ctx, row, headers);
  if (notModified) { for (const name of Object.keys(headers)) if (name.startsWith("x-amz-checksum-")) delete headers[name]; return notModified; }
  let start = 0;
  let end = row.size - 1;
  let status = 200;
  const range = ctx.headers.range;
  const ifRange = ctx.headers["if-range"];
  if (range && (!ifRange || quoteEtag(ifRange) === row.etag || ifRange === headers["Last-Modified"])) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m && (m[1] || m[2])) {
      if (!m[1]) start = Math.max(0, row.size - Number(m[2]));
      else {
        start = Number(m[1]);
        if (m[2]) end = Math.min(end, Number(m[2]));
      }
      if ((!m[1] && Number(m[2]) === 0) || start >= row.size || start > end || row.size === 0)
        throw new S3RestError("InvalidRange", "The requested range is not satisfiable", 416, {
          RangeRequested: range,
          ActualObjectSize: String(row.size),
          "x-amz-content-range": `bytes */${row.size}`,
        });
      headers["Content-Range"] = `bytes ${start}-${end}/${row.size}`;
      // A whole-object checksum cannot validate a partial response.
      for (const name of Object.keys(headers)) if (name.startsWith("x-amz-checksum-")) delete headers[name];
      status = 206;
    }
  }
  headers["Content-Length"] = String(row.size === 0 ? 0 : end - start + 1);
  if (head || row.size === 0) return { status, headers, body: head ? null : Buffer.alloc(0) };
  const details = detailsOf(row);
  details.lastAccessed = Date.now();
  if (row.storage_class === "INTELLIGENT_TIERING") details.tieringTier = "FREQUENT_ACCESS";
  saveDetails(row, details);
  return { status, headers, body: readFileStream(row.file_id!, start, end, !!row.encrypted) as unknown as Readable };
}

function trailerAlgorithm(ctx: RestContext): ChecksumAlgorithm | undefined {
  const trailer = ctx.headers["x-amz-trailer"]?.trim().toLowerCase();
  if (!trailer) return undefined;
  const algorithm = trailer.replace(/^x-amz-checksum-/, "").toUpperCase() as ChecksumAlgorithm;
  return CHECKSUMS.includes(algorithm) ? algorithm : undefined;
}

function authorizePutHeaders(ctx: RestContext) {
  if (ctx.headers["x-amz-acl"] || Object.keys(ctx.headers).some(h => h.startsWith("x-amz-grant-"))) ctx.authorize("s3:PutObjectAcl");
  if (ctx.headers["x-amz-tagging"]) ctx.authorize("s3:PutObjectTagging");
  if (ctx.headers["x-amz-object-lock-mode"] || ctx.headers["x-amz-object-lock-retain-until-date"]) ctx.authorize("s3:PutObjectRetention");
  if (ctx.headers["x-amz-object-lock-legal-hold"]) ctx.authorize("s3:PutObjectLegalHold");
}

async function putObjectOp(ctx: RestContext, bucket: BucketRow, key: string): Promise<RestResult> {
  if (ctx.headers["x-amz-copy-source"]) return copyObjectOp(ctx, bucket, key);
  ctx.authorize("s3:PutObject", key);
  authorizePutHeaders(ctx);
  const options = putOptionsFromHeaders(ctx.headers, trailerAlgorithm(ctx));
  if (ctx.headers["if-none-match"] && ctx.headers["if-none-match"] !== "*")
    throw new S3RestError("NotImplemented", "A header you provided implies functionality that is not implemented", 501, { Header: "If-None-Match" });
  const view = await putObjectStream(ctx.actor(), bucket.name, key, ctx.bodyStream(), options);
  const row = rawObject(bucket.name, key, view.versionId)!;
  const headers: Record<string, string> = { ETag: view.etag, ...versionHeader(bucket, row), ...encryptionHeaders(view) };
  if (view.checksum) {
    headers[`x-amz-checksum-${view.checksum.algorithm.toLowerCase()}`] = view.checksum.value;
    headers["x-amz-checksum-type"] = view.checksum.type;
  }
  return emptyResult(200, headers);
}

/** "/bucket/key?versionId=x" (URL-encoded) → parts. */
export function parseCopySource(value: string) {
  let source = value.trim();
  let versionId: string | null | undefined;
  const q = source.indexOf("?");
  if (q >= 0) {
    const params = new URLSearchParams(source.slice(q + 1));
    if (params.has("versionId")) versionId = params.get("versionId") === "null" ? null : params.get("versionId");
    source = source.slice(0, q);
  }
  source = decodePath(source).replace(/^\//, "");
  const slash = source.indexOf("/");
  if (slash < 1 || slash === source.length - 1)
    throw new S3RestError("InvalidArgument", "Copy Source must mention the source bucket and key: sourcebucket/sourcekey", 400, { ArgumentName: "x-amz-copy-source" });
  let bucket = source.slice(0, slash);
  if (bucket.endsWith("-s3alias")) {
    const point = aliasPoint(bucket);
    if (!point) throw new S3RestError("NoSuchBucket", "The specified bucket does not exist", 404);
    bucket = point.bucket;
  }
  return { bucket, key: source.slice(slash + 1), versionId };
}

function copyConditions(ctx: RestContext, source: ObjectRow) {
  const h = ctx.headers;
  const match = (list: string) => list.split(",").some((v) => v.trim() === "*" || quoteEtag(v.trim()) === source.etag);
  const t = Math.floor(source.created_at / 1000);
  const fail = () => {
    throw new S3RestError("PreconditionFailed", "At least one of the pre-conditions you specified did not hold", 412);
  };
  if (h["x-amz-copy-source-if-match"] && !match(h["x-amz-copy-source-if-match"])) fail();
  if (h["x-amz-copy-source-if-none-match"] && match(h["x-amz-copy-source-if-none-match"])) fail();
  if (!h["x-amz-copy-source-if-match"] && h["x-amz-copy-source-if-unmodified-since"] && t > Date.parse(h["x-amz-copy-source-if-unmodified-since"]) / 1000) fail();
  if (!h["x-amz-copy-source-if-none-match"] && h["x-amz-copy-source-if-modified-since"] && t <= Date.parse(h["x-amz-copy-source-if-modified-since"]) / 1000) fail();
}

function copySourceRow(ctx: RestContext) {
  if (!ctx.principal) throw new S3RestError("AccessDenied", "Anonymous users cannot copy objects.", 403);
  const src = parseCopySource(ctx.headers["x-amz-copy-source"]);
  const srcBucket = rawBucket(src.bucket);
  if (!srcBucket) throw new S3RestError("NoSuchBucket", "The specified bucket does not exist", 404, { BucketName: src.bucket });
  if (ctx.headers["x-amz-source-expected-bucket-owner"] && ctx.headers["x-amz-source-expected-bucket-owner"] !== accountNumber(srcBucket.account_id))
    throw new S3RestError("AccessDenied", "The expected source bucket owner does not match.", 403);
  if (!canAccess(srcBucket, src.key, src.versionId === undefined ? "s3:GetObject" : "s3:GetObjectVersion", ctx.principal, ctx.policyContext, null, src.versionId))
    throw new S3RestError("AccessDenied", "Access Denied", 403);
  const row = rawObject(src.bucket, src.key, src.versionId);
  if (!row || row.delete_marker || !row.file_id)
    throw src.versionId !== undefined
      ? new S3RestError("NoSuchVersion", "The specified version does not exist.", 404)
      : new S3RestError("NoSuchKey", "The specified key does not exist.", 404, { Key: src.key });
  if (!objectView(row).readable)
    throw new S3RestError("InvalidObjectState", "The source object of the COPY action is not in the active tier and is only stored in Amazon S3 Glacier.", 403);
  copyConditions(ctx, row);
  return { src, srcBucket, row };
}

async function copyObjectOp(ctx: RestContext, bucket: BucketRow, key: string): Promise<RestResult> {
  const { src, row } = copySourceRow(ctx);
  ctx.authorize("s3:PutObject", key);
  authorizePutHeaders(ctx);
  const directive = (ctx.headers["x-amz-metadata-directive"] ?? "COPY").toUpperCase();
  const tagging = (ctx.headers["x-amz-tagging-directive"] ?? "COPY").toUpperCase();
  if (!["COPY", "REPLACE"].includes(directive) || !["COPY", "REPLACE"].includes(tagging))
    throw new S3RestError("InvalidArgument", "Unknown metadata or tagging directive.", 400);
  const sameObject = src.bucket === bucket.name && src.key === key;
  const options = putOptionsFromHeaders(ctx.headers);
  if (
    sameObject &&
    directive === "COPY" &&
    !ctx.headers["x-amz-storage-class"] &&
    !ctx.headers["x-amz-server-side-encryption"] &&
    !ctx.headers["x-amz-website-redirect-location"]
  )
    throw new S3RestError("InvalidRequest", "This copy request is illegal because it is trying to copy an object to itself without changing the object's metadata, storage class, website redirect location or encryption attributes.", 400);
  const view = await objectOperation(ctx.principal!, src.bucket, {
    op: "copy",
    key: src.key,
    ...(src.versionId !== undefined ? { versionId: src.versionId } : {}),
    targetBucket: bucket.name,
    targetKey: key,
    storageClass: ctx.headers["x-amz-storage-class"] ? options.storageClass : row.storage_class,
    metadataDirective: directive as "COPY" | "REPLACE",
    ...(directive === "REPLACE" ? { metadata: options.metadata, systemMetadata: options.systemMetadata } : {}),
    tags: tagging === "REPLACE" ? (options.tags ?? []) : null,
    copyOptions: {
      ...(directive === "REPLACE" && options.contentType ? { contentType: options.contentType } : {}),
      ...(options.encryption ? { encryption: options.encryption } : {}),
      ...(options.acl ? { acl: options.acl } : {}),
      ...(options.checksumAlgorithm ? { checksumAlgorithm: options.checksumAlgorithm } : {}),
      ...(options.objectLock ? { objectLock: options.objectLock } : {}),
    },
  });
  const target = rawObject(bucket.name, key, view.versionId)!;
  if (directive === "REPLACE" && options.contentType && target.content_type !== options.contentType)
    db.prepare("UPDATE s3_objects SET content_type = ? WHERE id = ?").run(options.contentType, target.id);
  const headers: Record<string, string> = {
    ...versionHeader(bucket, target),
    ...encryptionHeaders(view),
    ...(row.version_id ? { "x-amz-copy-source-version-id": row.version_id } : {}),
  };
  return xmlResult(
    "CopyObjectResult",
    {
      ETag: view.etag,
      LastModified: iso(view.lastModified),
      ...(view.checksum ? { [`Checksum${view.checksum.algorithm}`]: view.checksum.value, ChecksumType: view.checksum.type } : {}),
    },
    200,
    headers,
  );
}

async function deleteObjectOp(ctx: RestContext, bucket: BucketRow, key: string): Promise<RestResult> {
  ctx.authorize(ctx.versionId === undefined ? "s3:DeleteObject" : "s3:DeleteObjectVersion", key, ctx.versionId);
  const bypass = ctx.headers["x-amz-bypass-governance-retention"]?.toLowerCase() === "true";
  if (bypass) ctx.authorize("s3:BypassGovernanceRetention", key, ctx.versionId);
  if (ctx.headers["if-match"]) {
    const current = rawObject(bucket.name, key);
    if (!current || current.etag !== quoteEtag(ctx.headers["if-match"]))
      throw new S3RestError("PreconditionFailed", "At least one of the pre-conditions you specified did not hold", 412);
  }
  const before = ctx.versionId !== undefined ? rawObject(bucket.name, key, ctx.versionId) : null;
  const result = deleteObjects(ctx.actor(), bucket.name, {
    objects: [{ key, ...(ctx.versionId !== undefined ? { versionId: ctx.versionId } : {}) }],
    bypassGovernanceRetention: bypass,
  });
  if (result.errors.length) {
    const e = result.errors[0];
    throw restError(new S3Error(e.message, e.code === "AccessDenied" ? 403 : 400, undefined, e.code), bucket.name, key);
  }
  const d = result.deleted[0];
  const headers: Record<string, string> = {};
  if (ctx.versionId !== undefined) {
    headers["x-amz-version-id"] = ctx.versionId ?? "null";
    if (before?.delete_marker) headers["x-amz-delete-marker"] = "true";
  } else if (d.deleteMarker) {
    headers["x-amz-delete-marker"] = "true";
    headers["x-amz-version-id"] = d.versionId ?? "null";
  }
  return emptyResult(204, headers);
}

// ---------------- Multipart ----------------

async function createUploadOp(ctx: RestContext, bucket: BucketRow, key: string): Promise<RestResult> {
  ctx.authorize("s3:PutObject", key);
  authorizePutHeaders(ctx);
  const options = putOptionsFromHeaders(ctx.headers);
  delete options.expectedChecksum;
  const { uploadId } = createMultipart(ctx.actor(), bucket.name, key, options);
  return xmlResult(
    "InitiateMultipartUploadResult",
    { Bucket: ctx.requestedBucket, Key: key, UploadId: uploadId },
    200,
    {
      ...(options.checksumAlgorithm ? { "x-amz-checksum-algorithm": options.checksumAlgorithm, "x-amz-checksum-type": "COMPOSITE" } : {}),
      ...(options.encryption ? encryptionHeaders({ encryption: options.encryption } as never) : {}),
    },
  );
}

function partNumber(ctx: RestContext) {
  const raw = ctx.query.get("partNumber") ?? "";
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < 1 || n > 10000)
    throw new S3RestError("InvalidArgument", "Part number must be an integer between 1 and 10000, inclusive", 400, { ArgumentName: "partNumber", ArgumentValue: raw });
  return n;
}

async function uploadPartOp(ctx: RestContext, bucket: BucketRow, key: string): Promise<RestResult> {
  const uploadId = ctx.query.get("uploadId")!;
  const n = partNumber(ctx);
  ctx.authorize("s3:PutObject", key);
  const upload = db.prepare("SELECT key FROM s3_multipart WHERE id = ? AND bucket = ?").get(uploadId, bucket.name) as
    | { key: string }
    | undefined;
  if (!upload || upload.key !== key)
    throw new S3RestError("NoSuchUpload", "The specified upload does not exist. The upload ID may be invalid, or the upload may have been aborted or completed.", 404, { UploadId: uploadId });
  if (ctx.headers["x-amz-copy-source"]) {
    const { row } = copySourceRow(ctx);
    let start = 0;
    let end = row.size - 1;
    const range = ctx.headers["x-amz-copy-source-range"];
    if (range) {
      const m = /^bytes=(\d+)-(\d+)$/.exec(range.trim());
      if (!m || Number(m[1]) > Number(m[2]) || Number(m[2]) >= row.size)
        throw new S3RestError("InvalidArgument", "The x-amz-copy-source-range value must be of the form bytes=first-last where first and last are the zero-based offsets of the first and last bytes to copy", 400);
      start = Number(m[1]);
      end = Number(m[2]);
    }
    const stream = row.size === 0 ? null : (Readable.toWeb(readFileStream(row.file_id!, start, end, !!row.encrypted)) as ReadableStream<Uint8Array>);
    const part = await uploadPart(ctx.actor(), bucket.name, uploadId, n, stream);
    return xmlResult("CopyPartResult", { ETag: part.etag, LastModified: iso(Date.now()) }, 200, row.version_id ? { "x-amz-copy-source-version-id": row.version_id } : {});
  }
  const part = await uploadPart(ctx.actor(), bucket.name, uploadId, n, ctx.bodyStream());
  const stored = db.prepare("SELECT checksum FROM s3_parts WHERE upload_id = ? AND part_number = ?").get(uploadId, n) as
    | { checksum: string | null }
    | undefined;
  const options = JSON.parse((db.prepare("SELECT data FROM s3_multipart WHERE id = ?").get(uploadId) as { data: string }).data) as PutOptions;
  return emptyResult(200, {
    ETag: part.etag,
    ...(stored?.checksum && options.checksumAlgorithm ? { [`x-amz-checksum-${options.checksumAlgorithm.toLowerCase()}`]: stored.checksum } : {}),
  });
}

async function completeUploadOp(ctx: RestContext, bucket: BucketRow, key: string): Promise<RestResult> {
  const uploadId = ctx.query.get("uploadId")!;
  ctx.authorize("s3:PutObject", key);
  const doc = parseXml(await ctx.body());
  if (doc.name !== "CompleteMultipartUpload")
    throw new S3RestError("MalformedXML", "The XML you provided was not well-formed or did not validate against our published schema.", 400);
  const parts = children(doc, "Part").map((p) => {
    const number = Number(textOf(p, "PartNumber"));
    const etag = textOf(p, "ETag");
    if (!Number.isInteger(number) || !etag)
      throw new S3RestError("MalformedXML", "The XML you provided was not well-formed or did not validate against our published schema.", 400);
    return { partNumber: number, etag: quoteEtag(etag.trim()) };
  });
  if (!parts.length)
    throw new S3RestError("MalformedXML", "The XML you provided was not well-formed or did not validate against our published schema.", 400);
  for (let i = 1; i < parts.length; i++)
    if (parts[i].partNumber <= parts[i - 1].partNumber)
      throw new S3RestError("InvalidPartOrder", "The list of parts was not in ascending order. Parts must be ordered by part number.", 400, { UploadId: uploadId });
  const upload = db.prepare("SELECT key FROM s3_multipart WHERE id = ? AND bucket = ?").get(uploadId, bucket.name) as
    | { key: string }
    | undefined;
  if (!upload || upload.key !== key)
    throw new S3RestError("NoSuchUpload", "The specified upload does not exist. The upload ID may be invalid, or the upload may have been aborted or completed.", 404, { UploadId: uploadId });
  const view = await completeMultipart(ctx.actor(), bucket.name, uploadId, { parts });
  const row = rawObject(bucket.name, key, view.versionId)!;
  return xmlResult(
    "CompleteMultipartUploadResult",
    {
      Location: `/${ctx.requestedBucket}/${encodeURIComponent(key).replace(/%2F/g, "/")}`,
      Bucket: ctx.requestedBucket,
      Key: key,
      ETag: view.etag,
      ...(view.checksum ? { [`Checksum${view.checksum.algorithm}`]: view.checksum.value, ChecksumType: view.checksum.type } : {}),
    },
    200,
    { ...versionHeader(bucket, row), ...encryptionHeaders(view) },
  );
}

function abortUploadOp(ctx: RestContext, bucket: BucketRow, key: string): RestResult {
  const uploadId = ctx.query.get("uploadId")!;
  ctx.authorize("s3:AbortMultipartUpload", key);
  const upload = db.prepare("SELECT key FROM s3_multipart WHERE id = ? AND bucket = ?").get(uploadId, bucket.name) as
    | { key: string }
    | undefined;
  if (!upload || upload.key !== key)
    throw new S3RestError("NoSuchUpload", "The specified upload does not exist. The upload ID may be invalid, or the upload may have been aborted or completed.", 404, { UploadId: uploadId });
  abortMultipart(ctx.actor(), bucket.name, uploadId);
  return emptyResult(204);
}

function listPartsOp(ctx: RestContext, bucket: BucketRow, key: string): RestResult {
  const uploadId = ctx.query.get("uploadId")!;
  ctx.authorize("s3:ListMultipartUploadParts", key);
  const upload = listMultipart(bucket.account_id === ctx.actor().id ? ctx.actor() : ctx.owner!, bucket.name).find(
    (u) => u.uploadId === uploadId && u.key === key,
  );
  if (!upload)
    throw new S3RestError("NoSuchUpload", "The specified upload does not exist. The upload ID may be invalid, or the upload may have been aborted or completed.", 404, { UploadId: uploadId });
  const marker = Number(ctx.query.get("part-number-marker") ?? 0) || 0;
  const max = Math.min(1000, Number(ctx.query.get("max-parts") ?? 1000) || 1000);
  const rest = upload.parts.filter((p) => p.partNumber > marker);
  const shown = rest.slice(0, max);
  const owner = ownerXml(bucket);
  const options = JSON.parse((db.prepare("SELECT data FROM s3_multipart WHERE id = ?").get(uploadId) as { data: string }).data) as PutOptions;
  const sums = new Map(
    (db.prepare("SELECT part_number, checksum FROM s3_parts WHERE upload_id = ?").all(uploadId) as { part_number: number; checksum: string | null }[]).map((p) => [p.part_number, p.checksum]),
  );
  return xmlResult("ListPartsResult", {
    Bucket: ctx.requestedBucket,
    Key: key,
    UploadId: uploadId,
    PartNumberMarker: marker,
    ...(rest.length > max ? { NextPartNumberMarker: shown.at(-1)!.partNumber } : {}),
    MaxParts: max,
    IsTruncated: rest.length > max,
    ...(options.checksumAlgorithm ? { ChecksumAlgorithm: options.checksumAlgorithm, ChecksumType: "COMPOSITE" } : {}),
    Part: shown.map((p) => ({
      PartNumber: p.partNumber,
      LastModified: iso(upload.initiatedAt),
      ETag: p.etag,
      ...(options.checksumAlgorithm && sums.get(p.partNumber) ? { [`Checksum${options.checksumAlgorithm}`]: sums.get(p.partNumber)! } : {}),
      Size: p.sizeBytes,
    })),
    Initiator: { ID: owner.ID, DisplayName: owner.DisplayName },
    Owner: owner,
    StorageClass: upload.storageClass,
  });
}

// ---------------- Dispatch ----------------

const BUCKET_CORE: Record<string, SubresourceHandlers> = {
  location: {
    GET: (ctx) => {
      ctx.authorize("s3:GetBucketLocation");
      const region = ctx.bucket!.region;
      return xmlResult("LocationConstraint", region === "us-east-1" ? {} : { "#text": region });
    },
  },
  versions: { GET: (ctx) => listVersionsResult(ctx, ctx.bucket!) },
  uploads: { GET: (ctx) => listUploadsResult(ctx, ctx.bucket!) },
  delete: { POST: (ctx) => deleteObjectsOp(ctx, ctx.bucket!) },
};

/** Subresource = the first query parameter that names a registered handler. */
function findSubresource(query: Map<string, string>, table: Record<string, SubresourceHandlers>) {
  for (const name of query.keys()) if (Object.prototype.hasOwnProperty.call(table, name)) return name;
  return null;
}

/** S3 Control path -> [IAM action, resource ARN] for the identity-policy check. */
function controlAction(method: string, path: string, region: string, accountId: string): [string, string] {
  const read = method === "GET" || method === "HEAD";
  if (path.startsWith("configuration/publicAccessBlock")) return [read ? "s3:GetAccountPublicAccessBlock" : "s3:PutAccountPublicAccessBlock", "*"];
  if (path === "accesspoint") return ["s3:ListAccessPoints", "*"];
  const ap = /^accesspoint\/([^/]+)(\/.*)?$/.exec(path);
  if (ap) {
    const arn = `arn:aws:s3:${region}:${accountId}:accesspoint/${decodeURIComponent(ap[1])}`;
    if (ap[2]?.startsWith("/policyStatus")) return ["s3:GetAccessPointPolicyStatus", arn];
    if (ap[2]?.startsWith("/policy")) return [read ? "s3:GetAccessPointPolicy" : method === "DELETE" ? "s3:DeleteAccessPointPolicy" : "s3:PutAccessPointPolicy", arn];
    return [read ? "s3:GetAccessPoint" : method === "DELETE" ? "s3:DeleteAccessPoint" : "s3:CreateAccessPoint", arn];
  }
  if (path === "jobs") return [read ? "s3:ListJobs" : "s3:CreateJob", "*"];
  if (path.startsWith("jobs/")) {
    const arn = `arn:aws:s3:${region}:${accountId}:job/${path.split("/")[1]}`;
    if (path.includes("/priority")) return ["s3:UpdateJobPriority", arn];
    if (path.includes("/status")) return ["s3:UpdateJobStatus", arn];
    return ["s3:DescribeJob", arn];
  }
  return [read ? "s3:GetStorageLensConfiguration" : "s3:PutStorageLensConfiguration", "*"];
}

function listAllBuckets(ctx: RestContext) {
  ctx.iamGate("s3:ListAllMyBuckets", "*");
  return listBuckets(ctx);
}

/** Actions whose resource is an object ARN (bucket/key) rather than the bucket. */
const OBJECT_ACTION = /Object|MultipartUpload/;

async function bucketRequest(ctx: RestContext, signingRegion: string | null): Promise<RestResult> {
  const name = ctx.requestedBucket;
  const sub = findSubresource(ctx.query, BUCKET_CORE) ?? findSubresource(ctx.query, BUCKET_SUBRESOURCES);
  if (!ctx.bucket) {
    if (ctx.method === "PUT" && !sub) {
      ctx.iamGate("s3:CreateBucket", `arn:aws:s3:::${name}`);
      return createBucketOp(ctx, name, signingRegion);
    }
    throw new S3RestError("NoSuchBucket", "The specified bucket does not exist", 404, { BucketName: name });
  }
  const bucket = ctx.bucket;
  if (sub) {
    const handlers = BUCKET_CORE[sub] ?? BUCKET_SUBRESOURCES[sub];
    const handler = handlers[ctx.method as keyof SubresourceHandlers];
    if (!handler)
      throw new S3RestError("MethodNotAllowed", "The specified method is not allowed against this resource.", 405, { Method: ctx.method, ResourceType: sub.toUpperCase() });
    return handler(ctx);
  }
  switch (ctx.method) {
    case "GET":
      return listObjectsResult(ctx, bucket);
    case "HEAD":
      ctx.authorize("s3:ListBucket");
      return emptyResult(200, { "x-amz-bucket-region": bucket.region, "x-amz-access-point-alias": String(!!ctx.point) });
    case "PUT":
      if (!ctx.principal) throw new S3RestError("AccessDenied", "Access Denied", 403);
      throw bucket.account_id === ctx.principal.id
        ? new S3RestError("BucketAlreadyOwnedByYou", "Your previous request to create the named bucket succeeded and you already own it.", 409, { BucketName: name })
        : new S3RestError("BucketAlreadyExists", "The requested bucket name is not available. The bucket namespace is shared by all users of the system. Please select a different name and try again.", 409, { BucketName: name });
    case "DELETE":
      ctx.requireOwner();
      ctx.authorize("s3:DeleteBucket");
      deleteBucket(ctx.principal!, bucket.name);
      return emptyResult(204);
    case "POST":
      throw new S3RestError("NotImplemented", "Browser-based POST uploads are not supported by Rivan S3; use PUT or a presigned PUT URL.", 501);
    default:
      throw new S3RestError("MethodNotAllowed", "The specified method is not allowed against this resource.", 405);
  }
}

async function objectRequest(ctx: RestContext): Promise<RestResult> {
  const bucket = ctx.bucket;
  if (!bucket) throw new S3RestError("NoSuchBucket", "The specified bucket does not exist", 404, { BucketName: ctx.requestedBucket });
  const key = ctx.key!;
  const q = ctx.query;
  if (q.has("uploadId")) {
    if (ctx.method === "PUT") return uploadPartOp(ctx, bucket, key);
    if (ctx.method === "POST") return completeUploadOp(ctx, bucket, key);
    if (ctx.method === "DELETE") return abortUploadOp(ctx, bucket, key);
    if (ctx.method === "GET") return listPartsOp(ctx, bucket, key);
  }
  if (q.has("uploads") && ctx.method === "POST") return createUploadOp(ctx, bucket, key);
  const sub = findSubresource(q, OBJECT_SUBRESOURCES);
  if (sub) {
    const handler = OBJECT_SUBRESOURCES[sub][ctx.method as keyof SubresourceHandlers];
    if (!handler)
      throw new S3RestError("MethodNotAllowed", "The specified method is not allowed against this resource.", 405, { Method: ctx.method, ResourceType: sub.toUpperCase() });
    return handler(ctx);
  }
  switch (ctx.method) {
    case "GET":
    case "HEAD":
      return getObjectOp(ctx, bucket, key);
    case "PUT":
      return putObjectOp(ctx, bucket, key);
    case "DELETE":
      return deleteObjectOp(ctx, bucket, key);
    default:
      throw new S3RestError("MethodNotAllowed", "The specified method is not allowed against this resource.", 405);
  }
}

function requesterPays(ctx: RestContext) {
  const bucket = ctx.bucket;
  if (!bucket || !dataOf(bucket).requesterPays) return;
  if (!ctx.principal) throw new S3RestError("AccessDenied", "Anonymous requests are not allowed on Requester Pays buckets.", 403);
  if (ctx.principal.id !== bucket.account_id && ctx.headers["x-amz-request-payer"] !== "requester")
    throw new S3RestError("AccessDenied", "Access Denied: Requester Pays requires x-amz-request-payer: requester.", 403);
}

/** Handle one REST request end to end. Never throws. */
export async function handleS3Rest(req: RestRequest, now = Date.now()): Promise<RestResult> {
  if (isEksHost(req.headers.host ?? "")) return handleEksRest(req, now);
  if (isIamHost(req.headers.host ?? "") || isStsHost(req.headers.host ?? "")) return handleIamRest(req, now);
  const requestId = randomBytes(8).toString("hex").toUpperCase();
  const started = Date.now();
  const head = req.method === "HEAD";
  const pairs = (() => {
    try {
      return parseQuery(req.rawQuery);
    } catch {
      return null;
    }
  })();
  const query = new Map<string, string>();
  for (const [k, v] of pairs ?? []) if (!query.has(k)) query.set(k, v);
  let ctx: RestContext | null = null;
  let result: RestResult;
  try {
    if (!pairs) throw new S3RestError("InvalidURI", "Couldn't parse the specified URI.", 400);
    if (!["GET", "HEAD", "PUT", "POST", "DELETE", "OPTIONS"].includes(req.method))
      throw new S3RestError("MethodNotAllowed", "The specified method is not allowed against this resource.", 405);
    const auth: SigV4Auth = verifySigV4(req, now);
    if (auth.kind === "anonymous" && !rateLimit(`s3rest:${req.ip}`, 600, 60_000))
      throw new S3RestError("SlowDown", "Please reduce your request rate.", 503);
    const principal: Account | null = auth.kind === "signed" ? { id: auth.key.accountUuid, accountId: auth.key.accountId } : null;
    if (auth.kind === "signed") markAccessKeyUsed(auth.key.accessKeyId, "s3", auth.region, now);
    const caller = auth.kind === "signed" ? principalOf(auth.key) : null;
    if (caller && auth.kind === "signed") markPrincipalUsed(caller, auth.region);
    /** IAM identity policies of IAM users and role sessions (root keys always pass). */
    const iamGate = (action: string, resource: string, extra?: PolicyContext) => {
      if (!caller || caller.type === "root") return;
      const info = { ip: req.ip, secure: req.protocol === "https", region: auth.kind === "signed" ? auth.region : undefined, userAgent: req.headers["user-agent"], context: { ...policyContextFor(req, query), ...extra } };
      if (authorizeIam(caller, action, resource, info) !== "allowed") throw new S3RestError("AccessDenied", "Access Denied", 403);
    };

    const path = req.rawPath || "/";
    if (path.startsWith(CONTROL_PREFIX)) {
      const [action, resource] = controlAction(req.method, path.slice(CONTROL_PREFIX.length), auth.kind === "signed" ? auth.region : "ap-southeast-1", principal?.accountId ?? "");
      iamGate(action, resource);
      result = await controlRequest({ req, query, principal, requestId, auth });
      return finalize(result, requestId);
    }
    const slash = path.indexOf("/", 1);
    const bucketPart = slash < 0 ? path.slice(1) : path.slice(1, slash);
    const keyPart = slash < 0 ? "" : path.slice(slash + 1);
    const requestedBucket = decodePath(bucketPart);
    const key = keyPart ? decodePath(keyPart) : null;
    const versionId = query.has("versionId") ? (query.get("versionId") === "null" ? null : query.get("versionId")!) : undefined;
    let point = null;
    let bucket: BucketRow | null = null;
    if (requestedBucket) {
      if (requestedBucket.endsWith("-s3alias")) {
        point = aliasPoint(requestedBucket);
        if (!point) throw new S3RestError("NoSuchBucket", "The specified bucket does not exist", 404, { BucketName: requestedBucket });
        if (point.networkOrigin === "VPC")
          throw new S3RestError("AccessDenied", "Access Denied: this access point only accepts requests from its VPC.", 403);
        bucket = rawBucket(point.bucket);
      } else {
        try {
          bucket = rawBucket(requestedBucket);
        } catch {
          if (!(req.method === "PUT" && !key)) throw new S3RestError("NoSuchBucket", "The specified bucket does not exist", 404, { BucketName: requestedBucket });
          throw new S3RestError("InvalidBucketName", "The specified bucket is not valid.", 400, { BucketName: requestedBucket });
        }
      }
    }
    const owner = bucket ? { id: bucket.account_id, accountId: accountNumber(bucket.account_id) } : null;
    if (owner && req.headers["x-amz-expected-bucket-owner"] && req.headers["x-amz-expected-bucket-owner"] !== owner.accountId)
      throw new S3RestError("AccessDenied", "The expected bucket owner does not match the bucket owner.", 403);
    const policyContext = policyContextFor(req, query);
    let bodyUsed = false;
    const checks = () => ({
      contentMd5: req.headers["content-md5"],
      expectChecksum: checksumHeader(req.headers) ?? undefined,
      decodedLength: req.headers["x-amz-decoded-content-length"] !== undefined ? Number(req.headers["x-amz-decoded-content-length"]) : undefined,
      trailer: req.headers["x-amz-trailer"] ? req.headers["x-amz-trailer"].split(",").map((t) => t.trim()).filter(Boolean) : undefined,
    });
    let authorized = false;
    const context: RestContext = {
      raw: req,
      method: req.method,
      query,
      headers: req.headers,
      requestId,
      auth,
      principal,
      requestedBucket,
      bucket,
      owner,
      point,
      key,
      versionId,
      policyContext,
      iamGate,
      authorize(action: PolicyAction, k = key, v = versionId) {
        if (!bucket) throw new S3RestError("NoSuchBucket", "The specified bucket does not exist", 404);
        iamGate(action, k && OBJECT_ACTION.test(action) ? `arn:aws:s3:::${bucket.name}/${k}` : `arn:aws:s3:::${bucket.name}`);
        if (!canAccess(rawBucket(bucket.name)!, k ?? null, action, principal, policyContext, point, v))
          throw new S3RestError("AccessDenied", "Access Denied", 403);
        authorized = true;
      },
      requireOwner() {
        if (!bucket) throw new S3RestError("NoSuchBucket", "The specified bucket does not exist", 404);
        if (!principal || principal.id !== bucket.account_id) throw new S3RestError("AccessDenied", "Access Denied", 403);
        authorized = true;
        return principal;
      },
      actor() {
        if (principal) return principal;
        if (!authorized || !owner) throw new S3RestError("AccessDenied", "Access Denied", 403);
        return owner;
      },
      async body(limit) {
        if (bodyUsed) throw new Error("Request body already consumed.");
        bodyUsed = true;
        return readSmallBody(decodePayload(req.body, auth, checks()), limit);
      },
      bodyStream() {
        if (bodyUsed) throw new Error("Request body already consumed.");
        bodyUsed = true;
        const sum = checksumHeader(req.headers);
        return decodePayload(req.body, auth, { ...checks(), ...(sum ? { expectChecksum: sum } : {}) });
      },
    };
    ctx = context;
    if (principal) settleS3(principal);
    if (owner && owner.id !== principal?.id) settleS3(owner);
    if (bucket) bucket = context.bucket = rawBucket(bucket.name);
    if (req.method === "OPTIONS") {
      result = await corsPreflight(context);
    } else {
      requesterPays(context);
      result = await withRequestContext(policyContext, () =>
        !requestedBucket ? (req.method === "GET" ? listAllBuckets(context) : Promise.reject(new S3RestError("MethodNotAllowed", "The specified method is not allowed against this resource.", 405))) : key === null ? bucketRequest(context, auth.kind === "signed" ? auth.region : null) : objectRequest(context),
      );
    }
  } catch (e) {
    const err = restError(e, ctx?.requestedBucket, ctx?.key);
    result = errorResult(err, requestId, req.rawPath, head);
  }
  if (ctx?.bucket) {
    observe(ctx, result, started);
    if (ctx.method !== "OPTIONS") result = { ...result, headers: { ...corsResponseHeaders(ctx), ...result.headers } };
  }
  return finalize(result, requestId);
}

function finalize(result: RestResult, requestId: string): RestResult {
  return {
    ...result,
    headers: {
      ...result.headers,
      "x-amz-request-id": requestId,
      "x-amz-id-2": Buffer.from(requestId).toString("base64"),
      Server: "RivanS3",
    },
  };
}

/** Request metrics, server access logs and download billing, like the console endpoints. */
function observe(ctx: RestContext, result: RestResult, started: number) {
  try {
    const bucket = rawBucket(ctx.bucket!.name);
    if (!bucket) return;
    const latency = Date.now() - started;
    const downloaded = ctx.method === "GET" && result.status < 300 ? Number(result.headers?.["Content-Length"] ?? 0) : 0;
    const uploaded = ["PUT", "POST"].includes(ctx.method) && result.status < 300 ? Number(ctx.headers["x-amz-decoded-content-length"] ?? ctx.headers["content-length"] ?? 0) : 0;
    const method = ctx.method === "GET" && ctx.key === null ? "LIST" : ctx.method;
    requestMetric(bucket, method, result.status, ctx.key ?? "", uploaded, downloaded, latency, ctx.point?.name ?? null);
    const logReq = new Request(`http://s3.rivan.internal${ctx.raw.rawPath}${ctx.raw.rawQuery ? `?${ctx.raw.rawQuery}` : ""}`, {
      method: ctx.method === "OPTIONS" ? "OPTIONS" : ctx.method,
      headers: { ...(ctx.headers.referer ? { referer: ctx.headers.referer } : {}), ...(ctx.headers["user-agent"] ? { "user-agent": ctx.headers["user-agent"] } : {}) },
    });
    logRequest(bucket, logReq, result.status, ctx.key ?? "", ctx.principal?.accountId ?? "-", ctx.raw.headers["x-real-ip"] ?? "-", downloaded, latency);
    if (downloaded && ctx.key) {
      const row = rawObject(bucket.name, ctx.key, ctx.versionId);
      const retrieval = row ? S3_CLASS_PRICING[row.storage_class].retrievalPerGb : 0;
      const payer = dataOf(bucket).requesterPays && ctx.principal ? ctx.principal : null;
      chargeUsage(payer ? payer.id : bucket.account_id, (downloaded / 1024 ** 3) * (retrieval + (payer ? 0.09 : 0)));
    }
  } catch (e) {
    console.error("S3 REST metrics failed", e);
  }
}
