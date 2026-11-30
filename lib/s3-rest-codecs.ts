import { privateAcl } from "./s3-acl";
import { S3RestError } from "./s3-sigv4";
import { child, children, parseXml, textOf, toXml, type XmlNode, type XmlObject } from "./s3-xml";
import type { RestContext, RestResult } from "./s3-rest-types";
import type { Acl, AclGrant, BlockPublicAccess, CannedAcl, LifecycleRule, StorageClass, WebsiteConfig } from "./s3-types";

export const invalid = (message = "The XML you provided was not well-formed or did not validate against our published schema."): never => {
  throw new S3RestError("MalformedXML", message, 400);
};
export const required = (n: XmlNode | undefined, name: string): string => textOf(n, name) ?? invalid();
export function numberOf(n: XmlNode | undefined, name: string): number | null {
  const s = textOf(n, name);
  if (s === undefined) return null;
  const v = Number(s);
  return /^\d+$/.test(s) && Number.isSafeInteger(v) ? v : invalid();
}
export function boolOf(n: XmlNode | undefined, name: string, fallback = false) {
  const s = textOf(n, name);
  return s === undefined ? fallback : s === "true" ? true : s === "false" ? false : invalid();
}
export function statusOf(n: XmlNode | undefined) {
  const s = required(n, "Status");
  if (s !== "Enabled" && s !== "Disabled") invalid();
  return s === "Enabled";
}
export async function document(ctx: RestContext, root: string) {
  const n = parseXml(await ctx.body());
  if (n.name !== root) invalid();
  return n;
}
export const xml = (root: string, value: XmlObject, status = 200, headers: Record<string, string> = {}): RestResult =>
  ({ status, headers: { "Content-Type": "application/xml", ...headers }, body: toXml(root, value) });
export const empty = (status = 200): RestResult => ({ status, body: null });
export const missing = (code: string): never => { throw new S3RestError(code, "The specified configuration does not exist.", 404); };
export const tagsOf = (n: XmlNode | undefined) => children(n, "Tag").map(t => ({ key: required(t, "Key"), value: required(t, "Value") }));
export const tagsXml = (tags: { key: string; value: string }[]) => tags.map(t => ({ Key: t.key, Value: t.value }));
export function filterOf(n: XmlNode | undefined) {
  const a = child(n, "And") ?? n;
  return { prefix: textOf(a, "Prefix") ?? "", tags: tagsOf(a), objectSizeGreaterThan: numberOf(a, "ObjectSizeGreaterThan"), objectSizeLessThan: numberOf(a, "ObjectSizeLessThan") };
}
export function filterXml(f: { prefix: string; tags: { key: string; value: string }[]; objectSizeGreaterThan?: number | null; objectSizeLessThan?: number | null; accessPoint?: string | null }): XmlObject {
  const parts: XmlObject = {
    ...(f.prefix ? { Prefix: f.prefix } : {}),
    ...(f.tags.length ? { Tag: tagsXml(f.tags) } : {}),
    ...(f.objectSizeGreaterThan != null ? { ObjectSizeGreaterThan: f.objectSizeGreaterThan } : {}),
    ...(f.objectSizeLessThan != null ? { ObjectSizeLessThan: f.objectSizeLessThan } : {}),
    ...(f.accessPoint ? { AccessPointArn: f.accessPoint.replace(/^arn:rivan:/, "arn:aws:") } : {}),
  };
  return Object.keys(parts).length + Math.max(0, f.tags.length - 1) > 1 ? { And: parts } : parts;
}
const BPA = { BlockPublicAcls: "blockPublicAcls", IgnorePublicAcls: "ignorePublicAcls", BlockPublicPolicy: "blockPublicPolicy", RestrictPublicBuckets: "restrictPublicBuckets" } as const;
export const bpaOf = (n: XmlNode): BlockPublicAccess => Object.fromEntries(Object.entries(BPA).map(([aws, local]) => [local, boolOf(n, aws)])) as BlockPublicAccess;
export const bpaXml = (bpa: BlockPublicAccess): XmlObject => Object.fromEntries(Object.entries(BPA).map(([aws, local]) => [aws, bpa[local]]));

const GROUPS = { AllUsers: "http://acs.amazonaws.com/groups/global/AllUsers", AuthenticatedUsers: "http://acs.amazonaws.com/groups/global/AuthenticatedUsers", LogDelivery: "http://acs.amazonaws.com/groups/s3/LogDelivery" } as const;
function grantee(type: string, value: string): AclGrant["grantee"] {
  if (type === "id") return { type: "CanonicalUser", id: value, displayName: "" };
  if (type === "emailAddress") throw new S3RestError("NotImplemented", "Email grantees are not supported.", 501);
  const group = (Object.keys(GROUPS) as (keyof typeof GROUPS)[]).find(g => GROUPS[g] === value);
  if (type !== "uri" || !group) throw new S3RestError("InvalidArgument", "Invalid ACL grantee.", 400);
  return { type: "Group", group };
}
export function aclHeaders(headers: Record<string, string>, owner: string): Acl | CannedAcl | undefined {
  const grants: AclGrant[] = [];
  for (const [header, permission] of Object.entries({ "x-amz-grant-read": "READ", "x-amz-grant-write": "WRITE", "x-amz-grant-read-acp": "READ_ACP", "x-amz-grant-write-acp": "WRITE_ACP", "x-amz-grant-full-control": "FULL_CONTROL" } as const)) {
    if (headers[header] === undefined) continue;
    for (const part of headers[header].split(",")) {
      const m = /^\s*(id|uri|emailAddress)="([^"]+)"\s*$/.exec(part);
      if (!m) throw new S3RestError("InvalidArgument", "Invalid ACL grant header.", 400);
      grants.push({ permission, grantee: grantee(m[1], m[2]) });
    }
  }
  if (headers["x-amz-acl"] && grants.length) throw new S3RestError("InvalidRequest", "Specifying both Canned ACLs and Header Grants is not allowed.", 400);
  return grants.length ? { ...privateAcl(owner), grants } : headers["x-amz-acl"] as CannedAcl | undefined;
}
export async function aclOf(ctx: RestContext, owner: string): Promise<Acl | CannedAcl> {
  const header = aclHeaders(ctx.headers, owner);
  if (header) { await ctx.body(); return header; }
  const n = await document(ctx, "AccessControlPolicy");
  return { ...privateAcl(owner), grants: children(child(n, "AccessControlList"), "Grant").map(g => {
    const who = child(g, "Grantee") ?? invalid();
    return { permission: required(g, "Permission") as AclGrant["permission"], grantee: grantee(who.attrs.type === "Group" ? "uri" : "id", required(who, who.attrs.type === "Group" ? "URI" : "ID")) };
  }) };
}
export const aclXml = (acl: Acl): XmlObject => ({
  Owner: { ID: acl.ownerId, DisplayName: acl.ownerDisplayName },
  AccessControlList: { Grant: acl.grants.map(g => ({ Grantee: { "@attrs": { "xmlns:xsi": "http://www.w3.org/2001/XMLSchema-instance", "xsi:type": g.grantee.type }, ...(g.grantee.type === "Group" ? { URI: GROUPS[g.grantee.group] } : { ID: g.grantee.id, DisplayName: g.grantee.displayName }) }, Permission: g.permission })) },
});

export function lifecycleOf(n: XmlNode): LifecycleRule[] {
  return children(n, "Rule").map((r, i) => {
    for (const date of ["Expiration", "Transition"]) if (children(r, date).some(t => child(t, "Date")))
      throw new S3RestError("NotImplemented", "Date-based lifecycle rules are outside the lab's day-based lifecycle model.", 501);
    const expiration = child(r, "Expiration"), noncurrent = child(r, "NoncurrentVersionExpiration");
    return {
      id: textOf(r, "ID") ?? `rule-${i + 1}`, enabled: statusOf(r),
      filter: child(r, "Filter") ? filterOf(child(r, "Filter")) : { ...filterOf(undefined), prefix: textOf(r, "Prefix") ?? "" },
      transitions: children(r, "Transition").map(t => ({ days: numberOf(t, "Days") ?? invalid(), storageClass: required(t, "StorageClass") as StorageClass })),
      expirationDays: numberOf(expiration, "Days"), expiredObjectDeleteMarker: boolOf(expiration, "ExpiredObjectDeleteMarker"),
      noncurrentTransitions: children(r, "NoncurrentVersionTransition").map(t => ({ noncurrentDays: numberOf(t, "NoncurrentDays") ?? invalid(), storageClass: required(t, "StorageClass") as StorageClass, newerNoncurrentVersions: numberOf(t, "NewerNoncurrentVersions") })),
      noncurrentExpiration: noncurrent ? { noncurrentDays: numberOf(noncurrent, "NoncurrentDays") ?? invalid(), newerNoncurrentVersions: numberOf(noncurrent, "NewerNoncurrentVersions") } : null,
      abortIncompleteMultipartDays: numberOf(child(r, "AbortIncompleteMultipartUpload"), "DaysAfterInitiation"),
    };
  });
}
export const lifecycleXml = (rules: LifecycleRule[]): XmlObject => ({ Rule: rules.map(r => ({
  ID: r.id, Status: r.enabled ? "Enabled" : "Disabled", Filter: filterXml(r.filter),
  Transition: r.transitions.map(t => ({ Days: t.days, StorageClass: t.storageClass })),
  Expiration: r.expirationDays !== null ? { Days: r.expirationDays } : r.expiredObjectDeleteMarker ? { ExpiredObjectDeleteMarker: true } : undefined,
  NoncurrentVersionTransition: r.noncurrentTransitions.map(t => ({ NoncurrentDays: t.noncurrentDays, StorageClass: t.storageClass, NewerNoncurrentVersions: t.newerNoncurrentVersions })),
  NoncurrentVersionExpiration: r.noncurrentExpiration ? { NoncurrentDays: r.noncurrentExpiration.noncurrentDays, NewerNoncurrentVersions: r.noncurrentExpiration.newerNoncurrentVersions } : undefined,
  AbortIncompleteMultipartUpload: r.abortIncompleteMultipartDays !== null ? { DaysAfterInitiation: r.abortIncompleteMultipartDays } : undefined,
})) });
export function websiteOf(n: XmlNode): WebsiteConfig {
  const redirect = child(n, "RedirectAllRequestsTo");
  if (redirect) return { mode: "redirect", hostName: required(redirect, "HostName"), protocol: textOf(redirect, "Protocol") as "http" | "https" ?? null };
  return { mode: "host", indexDocument: required(child(n, "IndexDocument"), "Suffix"), errorDocument: textOf(child(n, "ErrorDocument"), "Key") ?? null,
    routingRules: children(child(n, "RoutingRules"), "RoutingRule").map(r => {
      const c = child(r, "Condition"), d = child(r, "Redirect") ?? invalid();
      return { condition: c ? { keyPrefixEquals: textOf(c, "KeyPrefixEquals"), httpErrorCodeReturnedEquals: textOf(c, "HttpErrorCodeReturnedEquals") } : null,
        redirect: { hostName: textOf(d, "HostName"), protocol: textOf(d, "Protocol") as "http" | "https" | undefined, replaceKeyPrefixWith: textOf(d, "ReplaceKeyPrefixWith"), replaceKeyWith: textOf(d, "ReplaceKeyWith"), httpRedirectCode: textOf(d, "HttpRedirectCode") } };
    }) };
}
export const websiteXml = (w: WebsiteConfig): XmlObject => w.mode === "redirect" ? { RedirectAllRequestsTo: { HostName: w.hostName, Protocol: w.protocol } } : {
  IndexDocument: { Suffix: w.indexDocument }, ErrorDocument: w.errorDocument ? { Key: w.errorDocument } : undefined,
  RoutingRules: w.routingRules.length ? { RoutingRule: w.routingRules.map(r => ({ Condition: r.condition ? { KeyPrefixEquals: r.condition.keyPrefixEquals, HttpErrorCodeReturnedEquals: r.condition.httpErrorCodeReturnedEquals } : undefined, Redirect: { HostName: r.redirect.hostName, Protocol: r.redirect.protocol, ReplaceKeyPrefixWith: r.redirect.replaceKeyPrefixWith, ReplaceKeyWith: r.redirect.replaceKeyWith, HttpRedirectCode: r.redirect.httpRedirectCode } })) } : undefined,
};
