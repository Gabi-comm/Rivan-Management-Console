import "server-only";
import { dataOf } from "./s3-config";
import { corsHeaders } from "./s3-cors";
import { S3RestError } from "./s3-sigv4";
import type { RestContext, RestResult } from "./s3-rest-types";

/**
 * S3 REST configuration subresources (F4.2 Task 3): ?versioning, ?policy, ?tagging, ...
 * The dispatcher in lib/s3-rest.ts picks the first query parameter that names an entry
 * here. Core operations (listing, objects, multipart, ?location, ?versions, ?uploads,
 * ?delete) live in the dispatcher itself.
 */
export { BUCKET_SUBRESOURCES } from "./s3-rest-bucket";

/** Object-level subresources (?tagging, ?acl, ?retention, ?legal-hold, ?restore, ?attributes). */
export { OBJECT_SUBRESOURCES } from "./s3-rest-object";

/** S3 Control API paths (account-level Block Public Access, access points). */
export { CONTROL_PREFIX, controlRequest, type ControlInput } from "./s3-rest-control";

/** CORS preflight (OPTIONS) against the bucket's CORS configuration. */
export function corsPreflight(ctx: RestContext): RestResult {
  if (!ctx.bucket) throw new S3RestError("NoSuchBucket", "The specified bucket does not exist", 404);
  if (!ctx.headers.origin || !ctx.headers["access-control-request-method"])
    throw new S3RestError("BadRequest", "Insufficient information. Origin request header needed.", 400);
  const cors = dataOf(ctx.bucket).cors;
  if (!cors) throw new S3RestError("CORSResponse", "CORS is not enabled for this bucket.", 403);
  try {
    const headers = corsHeaders(corsRequest(ctx), cors);
    return { status: 200, headers: Object.fromEntries(headers.entries()), body: null };
  } catch {
    throw new S3RestError("CORSResponse", "This CORS request is not allowed. This is usually because the evalution of Origin, request method / Access-Control-Request-Method or Access-Control-Request-Headers are not whitelisted by the resource's CORS spec.", 403);
  }
}

/** CORS headers for an actual (non-preflight) request with an Origin header. */
export function corsResponseHeaders(ctx: RestContext): Record<string, string> {
  if (!ctx.bucket || !ctx.headers.origin) return {};
  const cors = dataOf(ctx.bucket).cors;
  if (!cors) return {};
  try {
    return Object.fromEntries(corsHeaders(corsRequest(ctx), cors).entries());
  } catch {
    return {};
  }
}

function corsRequest(ctx: RestContext) {
  const headers: Record<string, string> = {};
  for (const name of ["origin", "access-control-request-method", "access-control-request-headers"])
    if (ctx.headers[name]) headers[name] = ctx.headers[name];
  return new Request("http://s3.rivan.internal/", { method: ctx.method === "HEAD" ? "HEAD" : ctx.method, headers });
}
