import { randomUUID } from "node:crypto";
import { dataOf } from "./s3-config";
import { updateBucket } from "./s3-store";
import { S3RestError } from "./s3-sigv4";
import type { RestContext, SubresourceHandlers } from "./s3-rest-types";
import type { IntelligentTieringConfig, InventoryConfig, InventoryField, MetricsConfig, NotificationConfig, ReplicationRule, S3EventType, StorageClass } from "./s3-types";
import { child, children, textOf, type XmlNode, type XmlObject } from "./s3-xml";
import { boolOf, document, empty, filterOf, filterXml, invalid, missing, numberOf, required, statusOf, xml } from "./s3-rest-codecs";

function owner(ctx: RestContext, action: string) { ctx.requireOwner(); ctx.authorize(`s3:${action}`); }
const bucketName = (arn: string) => arn.replace(/^arn:(aws|rivan):s3:::/, "");
const bucketArn = (name: string) => `arn:aws:s3:::${name}`;
const DESTINATIONS = [["TopicConfiguration", "Topic", "SNS"], ["QueueConfiguration", "Queue", "SQS"], ["CloudFunctionConfiguration", "CloudFunction", "Lambda"]] as const;

function notificationXml(configs: NotificationConfig[], eventBridge: boolean): XmlObject {
  return {
    ...Object.fromEntries(DESTINATIONS.map(([node, field, type]) => [node, configs.filter(n => n.destination.type === type).map(n => ({ Id: n.id, [field]: n.destination.arn, Event: n.events, Filter: n.prefix || n.suffix ? { S3Key: { FilterRule: [...(n.prefix ? [{ Name: "prefix", Value: n.prefix }] : []), ...(n.suffix ? [{ Name: "suffix", Value: n.suffix }] : [])] } } : undefined }))])),
    EventBridgeConfiguration: eventBridge ? {} : undefined,
  };
}
function notificationOf(n: XmlNode): NotificationConfig[] {
  return DESTINATIONS.flatMap(([node, field, type]) => children(n, node).map(c => {
    const rules = children(child(child(c, "Filter"), "S3Key"), "FilterRule");
    if (rules.some(r => !["prefix", "suffix"].includes(required(r, "Name"))) || new Set(rules.map(r => textOf(r, "Name"))).size !== rules.length) invalid();
    return { id: textOf(c, "Id") ?? randomUUID(), events: children(c, "Event").map(e => e.text as S3EventType), prefix: textOf(rules.find(r => textOf(r, "Name") === "prefix"), "Value") ?? "", suffix: textOf(rules.find(r => textOf(r, "Name") === "suffix"), "Value") ?? "", destination: { type, arn: required(c, field) } };
  }));
}
function replicationOf(n: XmlNode): ReplicationRule[] {
  return children(n, "Rule").map((r, i) => {
    const d = child(r, "Destination") ?? invalid();
    if (child(r, "SourceSelectionCriteria") || child(r, "ExistingObjectReplication")) throw new S3RestError("NotImplemented", "This replication selector is outside the lab replication model.", 501);
    return { id: textOf(r, "ID") ?? randomUUID(), priority: numberOf(r, "Priority") ?? i, enabled: statusOf(r),
      filter: child(r, "Filter") ? filterOf(child(r, "Filter")) : { prefix: textOf(r, "Prefix") ?? "", tags: [] },
      destinationBucket: bucketName(required(d, "Bucket")), destinationAccountId: textOf(d, "Account") ?? "", storageClass: textOf(d, "StorageClass") as StorageClass ?? null,
      replicateDeleteMarkers: textOf(child(r, "DeleteMarkerReplication"), "Status") === "Enabled",
      ownerOverride: textOf(child(d, "AccessControlTranslation"), "Owner") === "Destination",
      rtc: textOf(child(d, "ReplicationTime"), "Status") === "Enabled" || textOf(child(d, "Metrics"), "Status") === "Enabled" };
  });
}
function replicationXml(rules: ReplicationRule[]): XmlObject[] {
  return rules.map(r => ({ ID: r.id, Priority: r.priority, Status: r.enabled ? "Enabled" : "Disabled", Filter: filterXml(r.filter),
    DeleteMarkerReplication: { Status: r.replicateDeleteMarkers ? "Enabled" : "Disabled" },
    Destination: { Bucket: bucketArn(r.destinationBucket), Account: r.destinationAccountId, StorageClass: r.storageClass,
      AccessControlTranslation: r.ownerOverride ? { Owner: "Destination" } : undefined,
      ReplicationTime: r.rtc ? { Status: "Enabled", Time: { Minutes: 15 } } : undefined,
      Metrics: r.rtc ? { Status: "Enabled", EventThreshold: { Minutes: 15 } } : undefined } }));
}

type Config = IntelligentTieringConfig | MetricsConfig | InventoryConfig;
function collection<T extends Config>(name: "intelligent-tiering" | "metrics" | "inventory", root: string, action: string, read: (ctx: RestContext) => T[], decode: (n: XmlNode) => T, encode: (v: T) => XmlObject): SubresourceHandlers {
  const put = (ctx: RestContext, configs: T[]) => {
    const account = ctx.requireOwner(), bucket = ctx.bucket!.name;
    if (name === "intelligent-tiering") updateBucket(account, bucket, { op: name, configs: configs as IntelligentTieringConfig[] });
    else if (name === "metrics") updateBucket(account, bucket, { op: name, configs: configs as MetricsConfig[] });
    else updateBucket(account, bucket, { op: name, configs: configs as InventoryConfig[] });
  };
  const idOf = (ctx: RestContext) => ctx.query.get("id") || invalid("A configuration ID is required.");
  return {
    GET: ctx => {
      owner(ctx, `Get${action}Configuration`);
      const configs = read(ctx), id = ctx.query.get("id");
      if (id !== undefined) return xml(root, encode(configs.find(c => c.id === id) ?? missing("NoSuchConfiguration")));
      const token = ctx.query.get("continuation-token");
      let start = 0;
      if (token) {
        const decoded = Buffer.from(token, "base64url").toString();
        start = configs.findIndex(c => c.id === decoded) + 1;
        if (start === 0) throw new S3RestError("InvalidArgument", "Invalid continuation token.", 400);
      }
      const page = configs.slice(start, start + 1000), truncated = start + page.length < configs.length;
      return xml(`ListBucket${action}ConfigurationsResult`, { IsTruncated: truncated, ContinuationToken: token, NextContinuationToken: truncated ? Buffer.from(page.at(-1)!.id).toString("base64url") : undefined, [root]: page.map(encode) });
    },
    PUT: async ctx => { owner(ctx, `Put${action}Configuration`); const id = idOf(ctx), value = decode(await document(ctx, root)); if (value.id !== id) throw new S3RestError("InvalidArgument", "The ID in the request must match the ID in the configuration.", 400); put(ctx, [...read(ctx).filter(c => c.id !== id), value]); return empty(); },
    DELETE: async ctx => { owner(ctx, `Put${action}Configuration`); const id = idOf(ctx); await ctx.body(); put(ctx, read(ctx).filter(c => c.id !== id)); return empty(204); },
  };
}
export const MANAGEMENT_SUBRESOURCES: Record<string, SubresourceHandlers> = {
  notification: {
    GET: ctx => { owner(ctx, "GetBucketNotification"); const d = dataOf(ctx.bucket!); return xml("NotificationConfiguration", notificationXml(d.notifications, d.eventBridge)); },
    PUT: async ctx => { owner(ctx, "PutBucketNotification"); const n = await document(ctx, "NotificationConfiguration"); updateBucket(ctx.requireOwner(), ctx.bucket!.name, { op: "notifications", notifications: notificationOf(n), eventBridge: !!child(n, "EventBridgeConfiguration") }); return empty(); },
  },
  replication: {
    GET: ctx => { owner(ctx, "GetReplicationConfiguration"); const d = dataOf(ctx.bucket!); if (!d.replicationRules.length) missing("ReplicationConfigurationNotFoundError"); return xml("ReplicationConfiguration", { Role: d.replicationRole, Rule: replicationXml(d.replicationRules) }); },
    PUT: async ctx => { owner(ctx, "PutReplicationConfiguration"); const n = await document(ctx, "ReplicationConfiguration"), role = required(n, "Role"), rules = replicationOf(n); if (!rules.length) invalid(); updateBucket(ctx.requireOwner(), ctx.bucket!.name, { op: "replication", rules, role }); return empty(); },
    DELETE: async ctx => { owner(ctx, "PutReplicationConfiguration"); await ctx.body(); updateBucket(ctx.requireOwner(), ctx.bucket!.name, { op: "replication", rules: [], role: null }); return empty(204); },
  },
  "intelligent-tiering": collection("intelligent-tiering", "IntelligentTieringConfiguration", "IntelligentTiering", ctx => dataOf(ctx.bucket!).intelligentTiering,
    n => {
      const tiers = children(n, "Tiering");
      if (!tiers.length || tiers.some(t => !["ARCHIVE_ACCESS", "DEEP_ARCHIVE_ACCESS"].includes(required(t, "AccessTier"))) || new Set(tiers.map(t => textOf(t, "AccessTier"))).size !== tiers.length) invalid();
      return { id: required(n, "Id"), enabled: statusOf(n), filter: filterOf(child(n, "Filter")), archiveAccessDays: numberOf(tiers.find(t => textOf(t, "AccessTier") === "ARCHIVE_ACCESS"), "Days"), deepArchiveAccessDays: numberOf(tiers.find(t => textOf(t, "AccessTier") === "DEEP_ARCHIVE_ACCESS"), "Days") };
    },
    c => ({ Id: c.id, Status: c.enabled ? "Enabled" : "Disabled", Filter: filterXml(c.filter), Tiering: [...(c.archiveAccessDays !== null ? [{ Days: c.archiveAccessDays, AccessTier: "ARCHIVE_ACCESS" }] : []), ...(c.deepArchiveAccessDays !== null ? [{ Days: c.deepArchiveAccessDays, AccessTier: "DEEP_ARCHIVE_ACCESS" }] : [])] })),
  metrics: collection("metrics", "MetricsConfiguration", "Metrics", ctx => dataOf(ctx.bucket!).metricsConfigs,
    n => { const f = child(n, "Filter"), a = child(f, "And") ?? f; return { id: required(n, "Id"), filter: { ...filterOf(f), accessPoint: textOf(a, "AccessPointArn")?.replace(/^arn:aws:/, "arn:rivan:") ?? null } }; },
    c => ({ Id: c.id, Filter: filterXml(c.filter) })),
  inventory: collection("inventory", "InventoryConfiguration", "Inventory", ctx => dataOf(ctx.bucket!).inventoryConfigs,
    n => { const d = child(child(n, "Destination"), "S3BucketDestination") ?? invalid(); if (child(d, "Encryption")) throw new S3RestError("NotImplemented", "Inventory destination encryption overrides are outside the lab inventory model.", 501); return { id: required(n, "Id"), enabled: boolOf(n, "IsEnabled"), prefix: textOf(child(n, "Filter"), "Prefix") ?? "", destinationBucket: bucketName(required(d, "Bucket")), destinationPrefix: textOf(d, "Prefix") ?? "", frequency: required(child(n, "Schedule"), "Frequency") as "Daily" | "Weekly", includedVersions: required(n, "IncludedObjectVersions") as "Current" | "All", format: required(d, "Format") as "CSV", fields: children(child(n, "OptionalFields"), "Field").map(f => f.text as InventoryField), lastDeliveredAt: null }; },
    c => ({ Id: c.id, IsEnabled: c.enabled, IncludedObjectVersions: c.includedVersions, Filter: c.prefix ? { Prefix: c.prefix } : undefined, Destination: { S3BucketDestination: { Bucket: bucketArn(c.destinationBucket), Prefix: c.destinationPrefix, Format: c.format } }, Schedule: { Frequency: c.frequency }, OptionalFields: c.fields.length ? { Field: c.fields } : undefined })),
};
