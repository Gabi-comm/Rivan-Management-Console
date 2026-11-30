import { normalizeAcl } from "./s3-acl";
import { dataOf, effectiveBpa } from "./s3-config";
import { parseCors } from "./s3-cors";
import { isPublicPolicy, parsePolicy } from "./s3-policy";
import { updateBucket } from "./s3-store";
import { S3RestError } from "./s3-sigv4";
import type { RestContext, SubresourceHandlers } from "./s3-rest-types";
import type { BucketOp, ObjectOwnership, ObjectLockMode } from "./s3-types";
import { child, children, textOf } from "./s3-xml";
import { aclOf, aclXml, boolOf, bpaOf, bpaXml, document, empty, invalid, lifecycleOf, lifecycleXml, missing, numberOf, required, tagsOf, tagsXml, websiteOf, websiteXml, xml } from "./s3-rest-codecs";
import { MANAGEMENT_SUBRESOURCES } from "./s3-rest-management";

function owner(ctx: RestContext, action: string) {
  ctx.requireOwner();
  ctx.authorize(`s3:${action}`);
}
export function mutate(ctx: RestContext, op: BucketOp) {
  updateBucket(ctx.requireOwner(), ctx.bucket!.name, op);
}
export const BUCKET_SUBRESOURCES: Record<string, SubresourceHandlers> = {
  ...MANAGEMENT_SUBRESOURCES,
  versioning: {
    GET: ctx => { owner(ctx, "GetBucketVersioning"); const d = dataOf(ctx.bucket!); return xml("VersioningConfiguration", d.versioning === "Unversioned" ? {} : { Status: d.versioning, MFADelete: "Disabled" }); },
    PUT: async ctx => {
      owner(ctx, "PutBucketVersioning");
      const n = await document(ctx, "VersioningConfiguration"), status = required(n, "Status");
      if (status !== "Enabled" && status !== "Suspended") invalid();
      if (textOf(n, "MfaDelete") === "Enabled" || textOf(n, "MFADelete") === "Enabled")
        throw new S3RestError("NotImplemented", "MFA delete is outside the lab scope.", 501);
      mutate(ctx, { op: "versioning", status: status as "Enabled" | "Suspended" }); return empty();
    },
  },
  policy: {
    GET: ctx => { owner(ctx, "GetBucketPolicy"); const p = dataOf(ctx.bucket!).policy ?? missing("NoSuchBucketPolicy"); return { status: 200, headers: { "Content-Type": "application/json" }, body: p }; },
    PUT: async ctx => { owner(ctx, "PutBucketPolicy"); const policy = (await ctx.body(20 * 1024)).toString("utf8"); try { parsePolicy(policy, ctx.bucket!.name); } catch (e) { throw new S3RestError("MalformedPolicy", e instanceof Error ? e.message : "Invalid policy", 400); } mutate(ctx, { op: "policy", policy }); return empty(204); },
    DELETE: async ctx => { owner(ctx, "DeleteBucketPolicy"); await ctx.body(); mutate(ctx, { op: "policy", policy: null }); return empty(204); },
  },
  policyStatus: {
    GET: ctx => { owner(ctx, "GetBucketPolicyStatus"); const p = dataOf(ctx.bucket!).policy ?? missing("NoSuchBucketPolicy"); return xml("PolicyStatus", { IsPublic: isPublicPolicy(parsePolicy(p, ctx.bucket!.name)) }); },
  },
  tagging: {
    GET: ctx => { owner(ctx, "GetBucketTagging"); const tags = dataOf(ctx.bucket!).tags; if (!tags.length) missing("NoSuchTagSet"); return xml("Tagging", { TagSet: { Tag: tagsXml(tags) } }); },
    PUT: async ctx => { owner(ctx, "PutBucketTagging"); const n = await document(ctx, "Tagging"); if (!child(n, "TagSet")) invalid(); mutate(ctx, { op: "tags", tags: tagsOf(child(n, "TagSet")) }); return empty(204); },
    DELETE: async ctx => { owner(ctx, "PutBucketTagging"); await ctx.body(); mutate(ctx, { op: "tags", tags: [] }); return empty(204); },
  },
  acl: {
    GET: ctx => { ctx.authorize("s3:GetBucketAcl"); return xml("AccessControlPolicy", aclXml(dataOf(ctx.bucket!).acl)); },
    PUT: async ctx => { owner(ctx, "PutBucketAcl"); const input = await aclOf(ctx, ctx.owner!.accountId); const acl = normalizeAcl(input, ctx.owner!.accountId, ctx.owner!.accountId, effectiveBpa(ctx.bucket!, dataOf(ctx.bucket!))); mutate(ctx, { op: "acl", acl }); return empty(); },
  },
  cors: {
    GET: ctx => { owner(ctx, "GetBucketCORS"); const cors = dataOf(ctx.bucket!).cors ?? missing("NoSuchCORSConfiguration"); return xml("CORSConfiguration", { CORSRule: parseCors(cors).map(r => ({ ID: r.id, AllowedOrigin: r.allowedOrigins, AllowedMethod: r.allowedMethods, AllowedHeader: r.allowedHeaders, ExposeHeader: r.exposeHeaders, MaxAgeSeconds: r.maxAgeSeconds })) }); },
    PUT: async ctx => { owner(ctx, "PutBucketCORS"); const n = await document(ctx, "CORSConfiguration"); const rules = children(n, "CORSRule").map(r => ({ ID: textOf(r, "ID"), AllowedOrigins: children(r, "AllowedOrigin").map(n => n.text), AllowedMethods: children(r, "AllowedMethod").map(n => n.text), AllowedHeaders: children(r, "AllowedHeader").map(n => n.text), ExposeHeaders: children(r, "ExposeHeader").map(n => n.text), MaxAgeSeconds: numberOf(r, "MaxAgeSeconds") })); mutate(ctx, { op: "cors", cors: JSON.stringify(rules) }); return empty(); },
    DELETE: async ctx => { owner(ctx, "PutBucketCORS"); await ctx.body(); mutate(ctx, { op: "cors", cors: null }); return empty(204); },
  },
  lifecycle: {
    GET: ctx => { owner(ctx, "GetLifecycleConfiguration"); const rules = dataOf(ctx.bucket!).lifecycleRules; if (!rules.length) missing("NoSuchLifecycleConfiguration"); return xml("LifecycleConfiguration", lifecycleXml(rules)); },
    PUT: async ctx => { owner(ctx, "PutLifecycleConfiguration"); const rules = lifecycleOf(await document(ctx, "LifecycleConfiguration")); if (!rules.length) invalid(); mutate(ctx, { op: "lifecycle", rules }); return empty(); },
    DELETE: async ctx => { owner(ctx, "PutLifecycleConfiguration"); await ctx.body(); mutate(ctx, { op: "lifecycle", rules: [] }); return empty(204); },
  },
  encryption: {
    GET: ctx => { owner(ctx, "GetEncryptionConfiguration"); const e = dataOf(ctx.bucket!).encryption; return xml("ServerSideEncryptionConfiguration", { Rule: { ApplyServerSideEncryptionByDefault: { SSEAlgorithm: e.type === "SSE-S3" ? "AES256" : e.type === "SSE-KMS" ? "aws:kms" : "aws:kms:dsse", KMSMasterKeyID: e.kmsKeyArn?.replace(/^arn:rivan:/, "arn:aws:") }, BucketKeyEnabled: e.bucketKey } }); },
    PUT: async ctx => {
      owner(ctx, "PutEncryptionConfiguration");
      const n = await document(ctx, "ServerSideEncryptionConfiguration");
      if (children(n, "Rule").length !== 1) invalid();
      const r = child(n, "Rule"), d = child(r, "ApplyServerSideEncryptionByDefault"), a = required(d, "SSEAlgorithm");
      if (!["AES256", "aws:kms", "aws:kms:dsse"].includes(a)) invalid();
      let kms = textOf(d, "KMSMasterKeyID") ?? null;
      if (kms === "alias/aws/s3") kms = null;
      mutate(ctx, { op: "encryption", encryption: { type: a === "AES256" ? "SSE-S3" : a === "aws:kms" ? "SSE-KMS" : "DSSE-KMS", kmsKeyArn: kms?.replace(/^arn:aws:/, "arn:rivan:") ?? null, bucketKey: boolOf(r, "BucketKeyEnabled") } }); return empty();
    },
    DELETE: async ctx => { owner(ctx, "PutEncryptionConfiguration"); await ctx.body(); mutate(ctx, { op: "encryption", encryption: { type: "SSE-S3", kmsKeyArn: null, bucketKey: false } }); return empty(204); },
  },
  website: {
    GET: ctx => { owner(ctx, "GetBucketWebsite"); return xml("WebsiteConfiguration", websiteXml(dataOf(ctx.bucket!).website ?? missing("NoSuchWebsiteConfiguration"))); },
    PUT: async ctx => { owner(ctx, "PutBucketWebsite"); mutate(ctx, { op: "website", website: websiteOf(await document(ctx, "WebsiteConfiguration")) }); return empty(); },
    DELETE: async ctx => { owner(ctx, "DeleteBucketWebsite"); await ctx.body(); mutate(ctx, { op: "website", website: null }); return empty(204); },
  },
  logging: {
    GET: ctx => { owner(ctx, "GetBucketLogging"); const l = dataOf(ctx.bucket!).logging; return xml("BucketLoggingStatus", l ? { LoggingEnabled: { TargetBucket: l.targetBucket, TargetPrefix: l.targetPrefix } } : {}); },
    PUT: async ctx => { owner(ctx, "PutBucketLogging"); const n = await document(ctx, "BucketLoggingStatus"), l = child(n, "LoggingEnabled"); if (child(l, "TargetGrants") || child(l, "TargetObjectKeyFormat")) throw new S3RestError("NotImplemented", "Logging grants and partitioned prefixes are outside the lab logging model.", 501); mutate(ctx, { op: "logging", logging: l ? { targetBucket: required(l, "TargetBucket"), targetPrefix: textOf(l, "TargetPrefix") ?? "" } : null }); return empty(); },
  },
  ownershipControls: {
    GET: ctx => { owner(ctx, "GetBucketOwnershipControls"); const d = dataOf(ctx.bucket!); if (d.ownershipControlsConfigured === false) missing("OwnershipControlsNotFoundError"); return xml("OwnershipControls", { Rule: { ObjectOwnership: d.objectOwnership } }); },
    PUT: async ctx => { owner(ctx, "PutBucketOwnershipControls"); const n = await document(ctx, "OwnershipControls"); if (children(n, "Rule").length !== 1) invalid(); mutate(ctx, { op: "object-ownership", objectOwnership: required(child(n, "Rule"), "ObjectOwnership") as ObjectOwnership }); return empty(); },
    DELETE: async ctx => { owner(ctx, "PutBucketOwnershipControls"); await ctx.body(); mutate(ctx, { op: "object-ownership", objectOwnership: "ObjectWriter", deleted: true }); return empty(204); },
  },
  publicAccessBlock: {
    GET: ctx => { owner(ctx, "GetBucketPublicAccessBlock"); const d = dataOf(ctx.bucket!); if (d.publicAccessBlockConfigured === false) missing("NoSuchPublicAccessBlockConfiguration"); return xml("PublicAccessBlockConfiguration", bpaXml(d.blockPublicAccess)); },
    PUT: async ctx => { owner(ctx, "PutBucketPublicAccessBlock"); mutate(ctx, { op: "block-public-access", settings: bpaOf(await document(ctx, "PublicAccessBlockConfiguration")) }); return empty(); },
    DELETE: async ctx => { owner(ctx, "PutBucketPublicAccessBlock"); await ctx.body(); mutate(ctx, { op: "block-public-access", settings: bpaOf({ name: "", attrs: {}, children: [], text: "" }), deleted: true }); return empty(204); },
  },
  accelerate: {
    GET: ctx => { owner(ctx, "GetAccelerateConfiguration"); return xml("AccelerateConfiguration", { Status: dataOf(ctx.bucket!).transferAcceleration }); },
    PUT: async ctx => { owner(ctx, "PutAccelerateConfiguration"); const status = required(await document(ctx, "AccelerateConfiguration"), "Status"); if (status !== "Enabled" && status !== "Suspended") invalid(); mutate(ctx, { op: "transfer-acceleration", status: status as "Enabled" | "Suspended" }); return empty(); },
  },
  requestPayment: {
    GET: ctx => { owner(ctx, "GetBucketRequestPayment"); return xml("RequestPaymentConfiguration", { Payer: dataOf(ctx.bucket!).requesterPays ? "Requester" : "BucketOwner" }); },
    PUT: async ctx => { owner(ctx, "PutBucketRequestPayment"); const p = required(await document(ctx, "RequestPaymentConfiguration"), "Payer"); if (p !== "Requester" && p !== "BucketOwner") invalid(); mutate(ctx, { op: "requester-pays", enabled: p === "Requester" }); return empty(); },
  },
  "object-lock": {
    GET: ctx => { owner(ctx, "GetBucketObjectLockConfiguration"); const c = dataOf(ctx.bucket!).objectLock; if (!c.enabled) missing("ObjectLockConfigurationNotFoundError"); return xml("ObjectLockConfiguration", { ObjectLockEnabled: "Enabled", Rule: c.defaultRetention ? { DefaultRetention: { Mode: c.defaultRetention.mode, Days: c.defaultRetention.days, Years: c.defaultRetention.years } } : undefined }); },
    PUT: async ctx => { owner(ctx, "PutBucketObjectLockConfiguration"); const n = await document(ctx, "ObjectLockConfiguration"); if (required(n, "ObjectLockEnabled") !== "Enabled") invalid(); const r = child(child(n, "Rule"), "DefaultRetention"); mutate(ctx, { op: "object-lock", config: { enabled: true, defaultRetention: r ? { mode: required(r, "Mode") as ObjectLockMode, days: numberOf(r, "Days"), years: numberOf(r, "Years") } : null } }); return empty(); },
  },
};
