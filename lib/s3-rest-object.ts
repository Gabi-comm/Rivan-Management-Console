import { dataOf } from "./s3-config";
import { detailsOf, objectOperation, objectView, rawObject } from "./s3-store";
import { S3RestError } from "./s3-sigv4";
import type { RestContext, SubresourceHandlers } from "./s3-rest-types";
import type { ObjectLockMode, RestoreTier } from "./s3-types";
import { child, textOf } from "./s3-xml";
import { aclOf, aclXml, document, empty, invalid, missing, numberOf, required, tagsOf, tagsXml, xml } from "./s3-rest-codecs";

function rowOf(ctx: RestContext, action: string) {
  ctx.authorize(`s3:${action}`, ctx.key, ctx.versionId);
  const row = rawObject(ctx.bucket!.name, ctx.key!, ctx.versionId);
  if (!row || row.delete_marker) {
    if (row?.delete_marker) throw new S3RestError(ctx.versionId === undefined ? "NoSuchKey" : "MethodNotAllowed", "The specified method is not allowed against a delete marker.", ctx.versionId === undefined ? 404 : 405, { "x-amz-delete-marker": "true", "x-amz-version-id": row.version_id ?? "null" });
    missing(ctx.versionId === undefined ? "NoSuchKey" : "NoSuchVersion");
  }
  return row!;
}
const action = (ctx: RestContext, verb: string, suffix: string) => `${verb}Object${ctx.versionId === undefined ? "" : "Version"}${suffix}`;
const version = (ctx: RestContext, id: string | null): Record<string, string> => dataOf(ctx.bucket!).versioning !== "Unversioned" || id !== null ? { "x-amz-version-id": id ?? "null" } : {};
function locked(ctx: RestContext) { if (!dataOf(ctx.bucket!).objectLock.enabled) missing("ObjectLockConfigurationNotFoundError"); }
export const OBJECT_SUBRESOURCES: Record<string, SubresourceHandlers> = {
  tagging: {
    GET: ctx => { const r = rowOf(ctx, action(ctx, "Get", "Tagging")); return xml("Tagging", { TagSet: { Tag: tagsXml(objectView(r).tags) } }, 200, version(ctx, r.version_id)); },
    PUT: async ctx => { const r = rowOf(ctx, action(ctx, "Put", "Tagging")); const n = await document(ctx, "Tagging"); if (!child(n, "TagSet")) invalid(); await objectOperation(ctx.actor(), ctx.bucket!.name, { op: "tags", key: ctx.key!, versionId: ctx.versionId, tags: tagsOf(child(n, "TagSet")) }); return { ...empty(), headers: version(ctx, r.version_id) }; },
    DELETE: async ctx => { const r = rowOf(ctx, action(ctx, "Delete", "Tagging")); await ctx.body(); await objectOperation(ctx.actor(), ctx.bucket!.name, { op: "tags", key: ctx.key!, versionId: ctx.versionId, tags: [], delete: true }); return { ...empty(204), headers: version(ctx, r.version_id) }; },
  },
  acl: {
    GET: ctx => { const r = rowOf(ctx, action(ctx, "Get", "Acl")); return xml("AccessControlPolicy", aclXml(objectView(r).acl), 200, version(ctx, r.version_id)); },
    PUT: async ctx => { const r = rowOf(ctx, action(ctx, "Put", "Acl")); const acl = await aclOf(ctx, objectView(r).acl.ownerDisplayName); await objectOperation(ctx.actor(), ctx.bucket!.name, { op: "acl", key: ctx.key!, versionId: ctx.versionId, acl }); return { ...empty(), headers: version(ctx, r.version_id) }; },
  },
  retention: {
    GET: ctx => { const r = rowOf(ctx, "GetObjectRetention"); locked(ctx); const lock = objectView(r).objectLock; if (!lock.mode) missing("NoSuchObjectLockConfiguration"); return xml("Retention", { Mode: lock.mode, RetainUntilDate: new Date(lock.retainUntil!).toISOString() }); },
    PUT: async ctx => { rowOf(ctx, "PutObjectRetention"); locked(ctx); const n = await document(ctx, "Retention"), mode = textOf(n, "Mode") as ObjectLockMode ?? null, date = textOf(n, "RetainUntilDate"); const bypass = ctx.headers["x-amz-bypass-governance-retention"] === "true"; if (bypass) ctx.authorize("s3:BypassGovernanceRetention"); await objectOperation(ctx.actor(), ctx.bucket!.name, { op: "retention", key: ctx.key!, versionId: ctx.versionId, mode, retainUntil: date === undefined ? null : Date.parse(date), bypassGovernanceRetention: bypass }); return empty(); },
  },
  "legal-hold": {
    GET: ctx => { const r = rowOf(ctx, "GetObjectLegalHold"); locked(ctx); return xml("LegalHold", { Status: objectView(r).objectLock.legalHold ? "ON" : "OFF" }); },
    PUT: async ctx => { rowOf(ctx, "PutObjectLegalHold"); locked(ctx); const status = required(await document(ctx, "LegalHold"), "Status"); if (status !== "ON" && status !== "OFF") invalid(); await objectOperation(ctx.actor(), ctx.bucket!.name, { op: "legal-hold", key: ctx.key!, versionId: ctx.versionId, legalHold: status === "ON" }); return empty(); },
  },
  restore: {
    POST: async ctx => {
      const r = rowOf(ctx, "RestoreObject"), before = objectView(r);
      const n = await document(ctx, "RestoreRequest");
      if (child(n, "SelectParameters") || textOf(n, "Type") === "SELECT") throw new S3RestError("NotImplemented", "S3 Select is outside the lab scope.", 501);
      const days = numberOf(n, "Days") ?? (r.storage_class === "INTELLIGENT_TIERING" ? 1 : invalid());
      const tier = textOf(child(n, "GlacierJobParameters"), "Tier") ?? textOf(n, "Tier") ?? "Standard";
      await objectOperation(ctx.actor(), ctx.bucket!.name, { op: "restore", key: ctx.key!, versionId: ctx.versionId, days, tier: tier as RestoreTier });
      return empty(before.restore && !before.restore.ongoing ? 200 : 202);
    },
  },
  attributes: {
    GET: ctx => {
      // AWS evaluates both GetObject[Version] and GetObject[Version]Attributes.
      const r = rowOf(ctx, action(ctx, "Get", "")); ctx.authorize(`s3:${action(ctx, "Get", "Attributes")}`);
      const requested = ctx.headers["x-amz-object-attributes"]?.split(",").map(s => s.trim());
      if (!requested?.length || requested.some(s => !["ETag", "Checksum", "ObjectParts", "StorageClass", "ObjectSize"].includes(s))) throw new S3RestError("InvalidArgument", "Invalid or missing x-amz-object-attributes header.", 400);
      const v = objectView(r), result: import("./s3-xml").XmlObject = {};
      if (requested.includes("ETag")) result.ETag = r.etag.replaceAll('"', "");
      if (requested.includes("ObjectSize")) result.ObjectSize = r.size;
      if (requested.includes("StorageClass")) result.StorageClass = r.storage_class;
      if (requested.includes("Checksum") && v.checksum) result.Checksum = { [`Checksum${v.checksum.algorithm}`]: v.checksum.value, ChecksumType: v.checksum.type };
      if (requested.includes("ObjectParts") && v.multipartParts) {
        const parts = detailsOf(r).multipartPartDetails;
        if (!parts) throw new S3RestError("NotImplemented", "Part details are unavailable for multipart objects created before the REST upgrade.", 501);
        const marker = Number(ctx.headers["x-amz-part-number-marker"] ?? 0), max = Number(ctx.headers["x-amz-max-parts"] ?? 1000);
        if (!Number.isInteger(marker) || marker < 0 || !Number.isInteger(max) || max < 1 || max > 1000) throw new S3RestError("InvalidArgument", "Invalid part pagination.", 400);
        const rest = parts.filter(p => p.partNumber > marker), page = rest.slice(0, max), truncated = rest.length > page.length;
        result.ObjectParts = { PartsCount: parts.length, PartNumberMarker: marker, NextPartNumberMarker: truncated ? page.at(-1)!.partNumber : undefined, MaxParts: max, IsTruncated: truncated,
          Part: page.map(p => ({ PartNumber: p.partNumber, Size: p.size, ...(p.checksum && v.checksum ? { [`Checksum${v.checksum.algorithm}`]: p.checksum } : {}) })) };
      }
      return xml("GetObjectAttributesOutput", result, 200, { "Last-Modified": new Date(r.created_at).toUTCString(), ...version(ctx, r.version_id) });
    },
  },
};
