import { createHash } from "node:crypto";
import { db } from "./db";
import { batchJobs, createBatchJob, updateBatchJob } from "./s3-batch";
import { rawObject, type Account } from "./s3-store";
import { S3RestError } from "./s3-sigv4";
import type { BatchJobView, BatchManifest, BatchOperation, CannedAcl, ObjectLockMode, RestoreTier, StorageClass } from "./s3-types";
import { child, children, parseXml, textOf, type XmlNode, type XmlObject, type XmlValue } from "./s3-xml";
import { boolOf, invalid, missing, numberOf, required } from "./s3-rest-codecs";
import type { RestResult } from "./s3-rest-types";

const unsupported = (): never => { throw new S3RestError("NotImplemented", "This Batch Operations option is outside the lab batch model.", 501); };
const bucketName = (arn: string) => arn.replace(/^arn:(aws|rivan):s3:::/, "");
const OP_NAMES = { Copy: "S3PutObjectCopy", ReplaceTags: "S3PutObjectTagging", DeleteTags: "S3DeleteObjectTagging", ReplaceAcl: "S3PutObjectAcl", Restore: "S3InitiateRestoreObject", ObjectLockRetention: "S3PutObjectRetention", ObjectLockLegalHold: "S3PutObjectLegalHold", Replicate: "S3ReplicateObject" };
function operationOf(n: XmlNode): BatchOperation {
  if (n.children.length !== 1) invalid();
  const op = n.children[0];
  switch (op.name) {
    case "S3PutObjectCopy":
      if (op.children.some(c => !["TargetResource", "TargetKeyPrefix", "StorageClass"].includes(c.name))) unsupported();
      return { type: "Copy", destinationBucket: bucketName(required(op, "TargetResource")), prefix: textOf(op, "TargetKeyPrefix") ?? "", storageClass: textOf(op, "StorageClass") as StorageClass ?? null };
    case "S3PutObjectTagging": return { type: "ReplaceTags", tags: children(child(op, "TagSet"), "member").map(t => ({ key: required(t, "Key"), value: required(t, "Value") })) };
    case "S3DeleteObjectTagging": return { type: "DeleteTags" };
    case "S3PutObjectAcl": {
      const acl = child(op, "AccessControlPolicy");
      if (child(acl, "AccessControlList")) unsupported();
      return { type: "ReplaceAcl", acl: required(acl, "CannedAccessControlList") as CannedAcl };
    }
    case "S3InitiateRestoreObject": { const tier = required(op, "GlacierJobTier"); if (!["STANDARD", "BULK"].includes(tier)) invalid(); return { type: "Restore", days: numberOf(op, "ExpirationInDays") ?? invalid(), tier: (tier === "STANDARD" ? "Standard" : "Bulk") as RestoreTier }; }
    case "S3PutObjectRetention": { const r = child(op, "Retention"); return { type: "ObjectLockRetention", mode: required(r, "Mode") as ObjectLockMode, retainUntil: Date.parse(required(r, "RetainUntilDate")), bypassGovernanceRetention: boolOf(op, "BypassGovernanceRetention") }; }
    case "S3PutObjectLegalHold": { const status = required(child(op, "LegalHold"), "Status"); if (!["ON", "OFF"].includes(status)) invalid(); return { type: "ObjectLockLegalHold", legalHold: status === "ON" }; }
    case "S3ReplicateObject": return { type: "Replicate" };
    default: return unsupported();
  }
}
function manifestOf(n: XmlNode, account: Account): BatchManifest {
  const manifest = child(n, "Manifest"), generator = child(child(n, "ManifestGenerator"), "S3JobManifestGenerator");
  if (!!manifest === !!generator) invalid();
  if (manifest) {
    const spec = child(manifest, "Spec"), fields = children(child(spec, "Fields"), "member").map(f => f.text);
    if (required(spec, "Format") !== "S3BatchOperations_CSV_20180820" || !["Bucket,Key", "Bucket,Key,VersionId"].includes(fields.join(","))) unsupported();
    const loc = child(manifest, "Location") ?? invalid(), arn = required(loc, "ObjectArn");
    const match = /^arn:(?:aws|rivan):s3:::([^/]+)\/(.+)$/.exec(arn) ?? invalid();
    if (child(loc, "ObjectVersionId")) unsupported();
    const row = rawObject(match[1], match[2]);
    if (!row || row.etag.replaceAll('"', "") !== required(loc, "ETag").replaceAll('"', "")) throw new S3RestError("InvalidRequest", "The manifest ETag does not match the object.", 400);
    return { type: "CSV", bucket: match[1], key: match[2] };
  }
  const g = generator!, f = child(g, "Filter"), key = child(f, "KeyNameConstraint");
  if (textOf(g, "ExpectedBucketOwner") && textOf(g, "ExpectedBucketOwner") !== account.accountId) throw new S3RestError("AccessDenied", "Incorrect expected bucket owner.", 403);
  if (boolOf(g, "EnableManifestOutput") || child(g, "ManifestOutputLocation") || children(key, "MatchAnySuffix").length || children(key, "MatchAnySubstring").length || child(f, "ObjectSizeGreaterThanBytes") || child(f, "ObjectSizeLessThanBytes") || child(f, "EligibleForReplication")) unsupported();
  const prefixes = children(child(key, "MatchAnyPrefix"), "member").map(n => n.text);
  if (prefixes.length > 1) unsupported();
  const statuses = children(child(f, "ObjectReplicationStatuses"), "member").map(n => n.text);
  if (statuses.length > 1) unsupported();
  return { type: "Generated", bucket: bucketName(required(g, "SourceBucket")), prefix: prefixes[0] ?? "", includedVersions: "Current",
    storageClasses: children(child(f, "MatchAnyStorageClass"), "member").map(n => n.text as StorageClass),
    createdAfter: textOf(f, "CreatedAfter") ? Date.parse(textOf(f, "CreatedAfter")!) : null,
    createdBefore: textOf(f, "CreatedBefore") ? Date.parse(textOf(f, "CreatedBefore")!) : null,
    replicationStatus: statuses[0] as Extract<BatchManifest, {type:"Generated"}>["replicationStatus"] ?? null };
}
/** Retain AWS request fields alongside the existing job; execution always uses s3-batch. */
function tree(n: XmlNode | undefined): XmlValue {
  if (!n) return undefined;
  if (!n.children.length) return n.text;
  const out: XmlObject = {};
  for (const c of n.children) {
    const v = tree(c), prev = out[c.name];
    out[c.name] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
  }
  return out;
}
function summary(job: BatchJobView, account: Account): XmlObject {
  return { JobId: job.id, Description: job.description, Operation: OP_NAMES[job.operation.type], Priority: job.priority, Status: job.status, CreationTime: new Date(job.createdAt).toISOString(), TerminationDate: job.terminatedAt ? new Date(job.terminatedAt).toISOString() : undefined,
    ProgressSummary: { TotalNumberOfTasks: job.progress.total, NumberOfTasksSucceeded: job.progress.succeeded, NumberOfTasksFailed: job.progress.failed },
    JobArn: `arn:aws:s3:${job.region}:${account.accountId}:job/${job.id}` };
}
type BatchInput = { path: string; method: string; query: Map<string,string>; account: Account; region: string; body(): Promise<Buffer>; xml(root: string, value: XmlObject, status?: number): RestResult };
export async function batchRequest(input: BatchInput): Promise<RestResult> {
  const { path, method, query, account, region, body, xml } = input;
  if (path === "jobs" && method === "POST") {
    const bytes = await body(), n = parseXml(bytes);
    if (n.name !== "CreateJobRequest") invalid();
    if (child(n, "Tags")) unsupported();
    const token = required(n, "ClientRequestToken"), requestHash = createHash("sha256").update(bytes).digest("hex");
    if (!token || token.length > 64) invalid();
    const existing = (db.prepare("SELECT data FROM s3_batch_jobs WHERE account_id = ?").all(account.id) as {data:string}[]).map(r => JSON.parse(r.data) as BatchJobView).find(j => j.rest?.clientRequestToken === token);
    if (existing) {
      if (existing.rest?.requestHash !== requestHash) throw new S3RestError("IdempotencyException", "The idempotency token was used for a different request.", 400);
      return xml("CreateJobResult", { JobId: existing.id });
    }
    const report = child(n, "Report") ?? invalid(), role = required(n, "RoleArn");
    if (!/^arn:(aws|rivan):iam::\d{12}:role\/.+/.test(role)) invalid();
    const enabled = boolOf(report, "Enabled"), format = textOf(report, "Format");
    if (enabled && format !== "Report_CSV_20180820") unsupported();
    const scope = textOf(report, "ReportScope") ?? "AllTasks";
    if (!["AllTasks", "FailedTasksOnly"].includes(scope)) invalid();
    const job = createBatchJob(account, { region, description: textOf(n, "Description") ?? "", priority: numberOf(n, "Priority") ?? invalid(), requireConfirmation: boolOf(n, "ConfirmationRequired", true),
      operation: operationOf(child(n, "Operation") ?? invalid()), manifest: manifestOf(n, account),
      report: enabled ? { bucket: bucketName(required(report, "Bucket")), prefix: textOf(report, "Prefix") ?? "", scope: scope as "AllTasks" | "FailedTasksOnly" } : null,
      rest: { clientRequestToken: token, requestHash, requestXml: bytes.toString() } });
    return xml("CreateJobResult", { JobId: job.id });
  }
  if (path === "jobs" && method === "GET") {
    const all = (await batchJobs(account)).filter(j => !query.has("jobStatuses") || query.get("jobStatuses")!.split(",").includes(j.status));
    const max = Number(query.get("maxResults") ?? 1000);
    if (!Number.isInteger(max) || max < 1 || max > 1000) throw new S3RestError("InvalidRequest", "Invalid maxResults.", 400);
    let start = 0;
    if (query.has("nextToken")) { start = all.findIndex(j => j.id === Buffer.from(query.get("nextToken")!, "base64url").toString()) + 1; if (start === 0) throw new S3RestError("InvalidRequest", "Invalid pagination token.", 400); }
    const page = all.slice(start, start + max);
    return xml("ListJobsResult", { Jobs: { member: page.map(j => summary(j, account)) }, NextToken: start + page.length < all.length ? Buffer.from(page.at(-1)!.id).toString("base64url") : undefined });
  }
  const match = /^jobs\/([^/]+)(?:\/(status|priority))?$/.exec(path);
  if (!match) unsupported();
  const id = match![1], sub = match![2];
  if (method === "POST" && sub) {
    await body();
    if (sub === "priority") { const job = await updateBatchJob(account, id, { priority: Number(query.get("priority")) }); return xml("UpdateJobPriorityResult", { JobId: id, Priority: job.priority }); }
    const status = query.get("requestedJobStatus");
    if (!["Ready", "Cancelled"].includes(status ?? "")) throw new S3RestError("InvalidRequest", "Requested status must be Ready or Cancelled.", 400);
    const job = await updateBatchJob(account, id, { action: status === "Ready" ? "confirm" : "cancel" });
    return xml("UpdateJobStatusResult", { JobId: id, Status: job.status, StatusUpdateReason: query.get("statusUpdateReason") });
  }
  if (method === "GET" && !sub) {
    const job = (await batchJobs(account)).find(j => j.id === id) ?? missing("NoSuchJob");
    const n = job.rest ? parseXml(job.rest.requestXml) : undefined;
    const value = summary(job, account);
    delete value.Operation;
    return xml("DescribeJobResult", { Job: { ...value, ConfirmationRequired: job.requireConfirmation, RoleArn: textOf(n, "RoleArn"), Operation: n ? tree(child(n, "Operation")) : { [OP_NAMES[job.operation.type]]: {} },
      Manifest: tree(child(n, "Manifest")), ManifestGenerator: tree(child(n, "ManifestGenerator")), Report: tree(child(n, "Report")),
      FailureReasons: job.failureReasons.length ? { member: job.failureReasons.map(reason => ({ FailureCode: "JobFailed", FailureReason: reason })) } : undefined } });
  }
  return unsupported();
}
