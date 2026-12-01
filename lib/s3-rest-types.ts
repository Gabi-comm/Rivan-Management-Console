import type { Readable } from "node:stream";
import type { AccessPointView } from "./s3-types";
import type { PolicyAction, PolicyContext } from "./s3-policy";
import type { Account, BucketRow } from "./s3-store";
import type { RawRequest, SigV4Auth } from "./s3-sigv4";

/**
 * Contract between the S3 REST dispatcher (lib/s3-rest.ts) and subresource handlers
 * (lib/s3-rest-config.ts). Handlers never touch the socket: they return a RestResult.
 */

export type RestResult = {
  status: number;
  headers?: Record<string, string>;
  /** XML text, raw bytes, a Node stream (object downloads) or nothing. */
  body?: string | Buffer | Readable | null;
};

export type RestContext = {
  raw: RawRequest;
  /** GET/HEAD/PUT/POST/DELETE/OPTIONS */
  method: string;
  /** Decoded query parameters (first value wins for duplicates). */
  query: Map<string, string>;
  /** Lowercase header names. */
  headers: Record<string, string>;
  requestId: string;
  auth: SigV4Auth;
  /** Signed requester, or null for anonymous requests. */
  principal: Account | null;
  /** Bucket name as requested (may be an access point alias ending in -s3alias). */
  requestedBucket: string;
  /** Resolved bucket (alias → underlying bucket). Null only for service-level requests. */
  bucket: BucketRow | null;
  /** Bucket owner, when bucket is set. */
  owner: Account | null;
  point: AccessPointView | null;
  /** Decoded object key, or null for bucket-level requests. */
  key: string | null;
  /** versionId query: undefined = latest, null = the "null" version. */
  versionId: string | null | undefined;
  /** IAM condition keys of this request (aws:SourceIp, s3:prefix, ...). */
  policyContext: PolicyContext;
  /** Throws AccessDenied unless policy/ACL/BPA/access point allow this action for the requester. */
  authorize(action: PolicyAction, key?: string | null, versionId?: string | null): void;
  /** Throws AccessDenied unless the requester is the bucket owner (bucket configuration APIs). */
  requireOwner(): Account;
  /** IAM identity-policy check for IAM users and role sessions; throws AccessDenied. */
  iamGate(action: string, resource: string, extra?: PolicyContext): void;
  /** Requester the store acts as: the signed principal, or the owner after authorize() passed for anonymous. */
  actor(): Account;
  /** Verified request body (payload hash, aws-chunked signatures, Content-MD5). For small XML/JSON documents. */
  body(limit?: number): Promise<Buffer>;
  /** Verified body as a stream, for object data. Call at most once, and not together with body(). */
  bodyStream(): ReadableStream<Uint8Array> | null;
};

export type RestHandler = (ctx: RestContext) => Promise<RestResult> | RestResult;

/** Handlers for one subresource (query parameter such as ?versioning), keyed by HTTP method. */
export type SubresourceHandlers = Partial<Record<"GET" | "PUT" | "POST" | "DELETE" | "HEAD", RestHandler>>;
