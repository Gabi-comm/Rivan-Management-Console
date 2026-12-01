import "server-only";
import { BlockList, isIP } from "node:net";
import { invalid } from "./s3-validation";

export type PolicyAction = `s3:${string}`;

type Principal = string | { AWS: string | string[] };

export type PolicyStatement = {
  Sid?: string;
  Effect: "Allow" | "Deny";
  Principal?: Principal;
  NotPrincipal?: Principal;
  Action?: PolicyAction | PolicyAction[];
  NotAction?: PolicyAction | PolicyAction[];
  Resource?: string | string[];
  NotResource?: string | string[];
  Condition?: Record<string, Record<string, string | number | boolean | (string | number | boolean)[]>>;
};

export type BucketPolicy = { Version: "2012-10-17"; Statement: PolicyStatement[] };

export type PolicyContext = Record<string, string | number | boolean | string[] | undefined>;
const array = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

export const principalValues = (p: Principal | undefined) => (typeof p === "string" ? [p] : array(p?.AWS));
const ACTIONS = new Set([
  "s3:GetObject",
  "s3:GetObjectAttributes",
  "s3:GetObjectVersionAttributes",
  "s3:DeleteBucket",
  "s3:PutObject",
  "s3:DeleteObject",
  "s3:GetObjectVersion",
  "s3:DeleteObjectVersion",
  "s3:GetObjectTagging",
  "s3:PutObjectTagging",
  "s3:DeleteObjectTagging",
  "s3:GetObjectVersionTagging",
  "s3:PutObjectVersionTagging",
  "s3:DeleteObjectVersionTagging",
  "s3:GetObjectAcl",
  "s3:PutObjectAcl",
  "s3:GetObjectVersionAcl",
  "s3:PutObjectVersionAcl",
  "s3:ListBucket",
  "s3:ListBucketVersions",
  "s3:ListBucketMultipartUploads",
  "s3:ListMultipartUploadParts",
  "s3:AbortMultipartUpload",
  "s3:RestoreObject",
  "s3:GetObjectRetention",
  "s3:PutObjectRetention",
  "s3:GetObjectLegalHold",
  "s3:PutObjectLegalHold",
  "s3:BypassGovernanceRetention",
  "s3:ReplicateObject",
  "s3:ReplicateDelete",
  "s3:ReplicateTags",
  "s3:ObjectOwnerOverrideToBucketOwner",
  "s3:GetBucketLocation",
  "s3:GetBucketPolicy",
  "s3:GetBucketPolicyStatus",
  "s3:PutBucketPolicy",
  "s3:DeleteBucketPolicy",
  "s3:GetBucketCORS",
  "s3:PutBucketCORS",
  "s3:GetBucketAcl",
  "s3:PutBucketAcl",
  "s3:GetBucketVersioning",
  "s3:PutBucketVersioning",
  "s3:GetBucketWebsite",
  "s3:PutBucketWebsite",
  "s3:DeleteBucketWebsite",
  "s3:GetLifecycleConfiguration",
  "s3:PutLifecycleConfiguration",
  "s3:GetReplicationConfiguration",
  "s3:PutReplicationConfiguration",
  "s3:GetInventoryConfiguration",
  "s3:PutInventoryConfiguration",
  "s3:GetBucketLogging",
  "s3:PutBucketLogging",
  "s3:GetBucketNotification",
  "s3:PutBucketNotification",
  "s3:GetEncryptionConfiguration",
  "s3:PutEncryptionConfiguration",
  "s3:GetBucketObjectLockConfiguration",
  "s3:PutBucketObjectLockConfiguration",
  "s3:GetBucketRequestPayment",
  "s3:PutBucketRequestPayment",
  "s3:GetAccelerateConfiguration",
  "s3:PutAccelerateConfiguration",
  "s3:GetBucketAccelerateConfiguration",
  "s3:PutBucketAccelerateConfiguration",
  "s3:GetBucketPublicAccessBlock",
  "s3:PutBucketPublicAccessBlock",
  "s3:GetBucketOwnershipControls",
  "s3:PutBucketOwnershipControls",
  "s3:GetBucketTagging",
  "s3:PutBucketTagging",
  "s3:GetMetricsConfiguration",
  "s3:PutMetricsConfiguration",
  "s3:GetIntelligentTieringConfiguration",
  "s3:PutIntelligentTieringConfiguration",
]);
const KEYS = new Set([
  "aws:SourceIp",
  "aws:SecureTransport",
  "aws:Referer",
  "aws:UserAgent",
  "aws:PrincipalAccount",
  "aws:CurrentTime",
  "aws:SourceVpce",
  "s3:prefix",
  "s3:delimiter",
  "s3:max-keys",
  "s3:x-amz-acl",
  "s3:x-amz-server-side-encryption",
  "s3:object-lock-mode",
  "s3:DataAccessPointArn",
  "s3:DataAccessPointAccount",
  "s3:AccessPointNetworkOrigin",
]);
const OPS = new Set([
  "StringEquals",
  "StringNotEquals",
  "StringLike",
  "StringNotLike",
  "Bool",
  "IpAddress",
  "NotIpAddress",
  "NumericEquals",
  "NumericNotEquals",
  "NumericLessThan",
  "NumericLessThanEquals",
  "NumericGreaterThan",
  "NumericGreaterThanEquals",
  "DateEquals",
  "DateNotEquals",
  "DateLessThan",
  "DateLessThanEquals",
  "DateGreaterThan",
  "DateGreaterThanEquals",
  "Null",
]);

export function glob(pattern: string, value: string) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*")
    .replaceAll("?", ".");
  return new RegExp(`^${escaped}$`).test(value);
}

function validCidr(cidr: string) {
  const [ip, mask, extra] = cidr.split("/");
  return (
    !extra &&
    !!isIP(ip) &&
    (mask === undefined || (/^\d+$/.test(mask) && Number(mask) <= (isIP(ip) === 4 ? 32 : 128)))
  );
}

/** Validate the S3 policy vocabulary, including inverse selectors and conditions. */
export function parsePolicy(text: string, bucket: string): BucketPolicy {
  if (typeof text !== "string" || Buffer.byteLength(text) > 20 * 1024)
    invalid("policy", "Policy must be at most 20 KB.");
  let policy: BucketPolicy;
  try {
    policy = JSON.parse(text);
  } catch {
    invalid("policy", "Policy must be valid JSON.");
  }
  if (!policy || policy.Version !== "2012-10-17") invalid("Version", "Version must be 2012-10-17.");
  if (!Array.isArray(policy.Statement) || !policy.Statement.length)
    invalid("Statement", "Statement must be a nonempty array.");
  for (const [i, statement] of policy.Statement.entries()) {
    const fail = (field: string, message: string): never =>
      invalid(`Statement[${i}].${field}`, `Statement[${i}].${field}: Invalid policy: ${message}`);
    if (!statement || typeof statement !== "object") fail("Statement", "must be an object.");
    for (const key of Object.keys(statement)) {
      if (
        ![
          "Sid",
          "Effect",
          "Principal",
          "NotPrincipal",
          "Action",
          "NotAction",
          "Resource",
          "NotResource",
          "Condition",
        ].includes(key)
      )
        fail(key, "unsupported field.");
    }
    if (!["Allow", "Deny"].includes(statement.Effect)) fail("Effect", "must be Allow or Deny.");
    if (statement.Sid !== undefined && typeof statement.Sid !== "string") fail("Sid", "must be a string.");
    for (const [positive, negative] of [
      ["Principal", "NotPrincipal"],
      ["Action", "NotAction"],
      ["Resource", "NotResource"],
    ] as const) {
      if ((statement[positive] === undefined) === (statement[negative] === undefined))
        fail(positive, `specify exactly one of ${positive}/${negative}.`);
    }
    const principal = statement.Principal ?? statement.NotPrincipal;
    const principals = principalValues(principal);
    if (
      !principals.length ||
      (typeof principal === "object" && Object.keys(principal).some((k) => k !== "AWS")) ||
      principals.some(
        (p) =>
          typeof p !== "string" ||
          (p !== "*" && !/^\d{12}$/.test(p) && !/^arn:(rivan|aws):iam::\d{12}:root$/.test(p)),
      )
    )
      fail("Principal", "use *, a 12-digit account ID or an AWS root account ARN.");
    const actions = array(statement.Action ?? statement.NotAction);
    if (
      !actions.length ||
      actions.some(
        (a) => typeof a !== "string" || !a.startsWith("s3:") || ![...ACTIONS].some((known) => glob(a, known)),
      )
    )
      fail("Action", "unsupported S3 action.");
    const base = (bucket.startsWith("arn:") ? bucket : `arn:rivan:s3:::${bucket}`).replace(/^arn:aws:/, "arn:rivan:");
    const resources = array(statement.Resource ?? statement.NotResource);
    if (
      !resources.length ||
      resources.some((r) => typeof r !== "string" || (r !== "*" && r.replace(/^arn:aws:/, "arn:rivan:") !== base && !r.replace(/^arn:aws:/, "arn:rivan:").startsWith(`${base}/`)))
    )
      fail("Resource", "must reference this bucket or access point.");
    if (statement.Condition !== undefined) {
      if (
        !statement.Condition ||
        Array.isArray(statement.Condition) ||
        !Object.keys(statement.Condition).length
      )
        fail("Condition", "must be a nonempty object.");
      for (const [op, conditions] of Object.entries(statement.Condition)) {
        if (!OPS.has(op) || !conditions || !Object.keys(conditions).length)
          fail("Condition", "unsupported operator.");
        for (const [key, input] of Object.entries(conditions)) {
          if (!KEYS.has(key) && !/^s3:(ExistingObjectTag|RequestObjectTag)\/.+/.test(key))
            fail("Condition", `unknown key ${key}.`);
          const values = array(input);
          if (!values.length || values.some((v) => !["string", "boolean", "number"].includes(typeof v)))
            fail("Condition", "values must be scalar or scalar arrays.");
          if ((op === "IpAddress" || op === "NotIpAddress") && values.some((v) => !validCidr(String(v))))
            fail("Condition", "requires valid IPv4/IPv6 CIDRs.");
          if ((op === "Bool" || op === "Null") && values.some((v) => !["true", "false"].includes(String(v))))
            fail("Condition", "requires true or false.");
          if (op.startsWith("Numeric") && values.some((v) => !Number.isFinite(Number(v))))
            fail("Condition", "requires numbers.");
          if (op.startsWith("Date") && values.some((v) => !Number.isFinite(Date.parse(String(v)))))
            fail("Condition", "requires ISO dates.");
        }
      }
    }
  }
  return policy;
}

/** AWS considers only fixed trusted principals/conditions to bound a public grant. */
export function isPublicPolicy(policy: BucketPolicy | null) {
  return !!policy?.Statement.some((s) => {
    if (s.Effect !== "Allow") return false;
    if (!s.NotPrincipal && principalValues(s.Principal).every((p) => p !== "*")) return false;
    for (const [op, condition] of Object.entries(s.Condition ?? {})) {
      for (const [key, raw] of Object.entries(condition)) {
        const values = array(raw).map(String);
        if (
          op === "IpAddress" &&
          key === "aws:SourceIp" &&
          values.every((cidr) => {
            const [ip, mask] = cidr.split("/");
            return Number(mask ?? (isIP(ip) === 4 ? 32 : 128)) >= (isIP(ip) === 4 ? 8 : 32);
          })
        )
          return false;
        if (
          ["StringEquals", "StringLike"].includes(op) &&
          ["aws:PrincipalAccount", "aws:SourceVpce", "s3:DataAccessPointAccount"].includes(key) &&
          values.every((v) => !/[?*]/.test(v))
        )
          return false;
        if (
          ["StringEquals", "StringLike"].includes(op) &&
          key === "s3:DataAccessPointArn" &&
          values.every((v) => /^arn:(rivan|aws):s3:[^:]+:\d{12}:accesspoint\//.test(v))
        )
          return false;
      }
    }
    return true;
  });
}

function inCidr(ip: string, cidr: string) {
  if (ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  const [network, mask] = cidr.split("/");
  if (isIP(ip) !== isIP(network)) return false;
  const type = isIP(network) === 4 ? "ipv4" : "ipv6";
  const block = new BlockList();
  block.addSubnet(network, Number(mask ?? (type === "ipv4" ? 32 : 128)), type);
  return block.check(ip, type);
}

export function conditionMatches(op: string, actual: PolicyContext[string], expected: unknown[]) {
  if (op === "Null") return expected.some((v) => String(actual === undefined) === String(v));
  const negative = [
    "StringNotEquals",
    "StringNotLike",
    "NotIpAddress",
    "NumericNotEquals",
    "DateNotEquals",
  ].includes(op);
  if (actual === undefined) return negative;
  const values = Array.isArray(actual) ? actual : [actual];
  const matches = values.some((value) =>
    expected.some((input) => {
      const a = String(value),
        b = String(input);
      if (op.includes("Like")) return glob(b, a);
      if (op.includes("IpAddress")) return inCidr(a, b);
      if (op.startsWith("String") || op === "Bool") return a === b;
      const left = op.startsWith("Date") ? Date.parse(a) : Number(a);
      const right = op.startsWith("Date") ? Date.parse(b) : Number(b);
      if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
      if (op.endsWith("LessThanEquals")) return left <= right;
      if (op.endsWith("GreaterThanEquals")) return left >= right;
      if (op.endsWith("LessThan")) return left < right;
      if (op.endsWith("GreaterThan")) return left > right;
      return left === right;
    }),
  );
  return negative ? !matches : matches;
}

/** Tri-state result lets the request engine honor denies before owner and ACL grants. */
export function policyDecision(
  policy: BucketPolicy | null,
  action: PolicyAction,
  resource: string,
  accountId: string | undefined,
  context: PolicyContext = {},
): "Allow" | "Deny" | null {
  let allowed = false;
  for (const s of policy?.Statement ?? []) {
    const principalMatch = principalValues(s.Principal ?? s.NotPrincipal).some(
      (p) => p === "*" || (!!accountId && (p === accountId || p.endsWith(`::${accountId}:root`))),
    );
    if (s.NotPrincipal ? principalMatch : !principalMatch) continue;
    const actionMatch = array(s.Action ?? s.NotAction).some((a) => glob(a, action));
    if (s.NotAction ? actionMatch : !actionMatch) continue;
    const resourceMatch = array(s.Resource ?? s.NotResource).some((r) => glob(r.replace(/^arn:aws:/, "arn:rivan:"), resource.replace(/^arn:aws:/, "arn:rivan:")));
    if (s.NotResource ? resourceMatch : !resourceMatch) continue;
    if (
      !Object.entries(s.Condition ?? {}).every(([op, condition]) =>
        Object.entries(condition).every(([key, value]) => conditionMatches(op, typeof context[key] === "string" ? (context[key] as string).replace(/^arn:aws:/, "arn:rivan:") : context[key], array(value).map(v => typeof v === "string" ? v.replace(/^arn:aws:/, "arn:rivan:") : v))),
      )
    )
      continue;
    if (s.Effect === "Deny") return "Deny";
    allowed = true;
  }
  return allowed ? "Allow" : null;
}

export function policyAllows(
  policy: BucketPolicy | null,
  action: PolicyAction,
  bucket: string,
  key: string | null,
  ip: string,
  restrictPublicBuckets: boolean,
  accountId?: string,
  context: PolicyContext = {},
) {
  if (restrictPublicBuckets && isPublicPolicy(policy)) return false;
  return (
    policyDecision(policy, action, `arn:rivan:s3:::${bucket}${key === null ? "" : `/${key}`}`, accountId, {
      "aws:SourceIp": ip,
      "aws:PrincipalAccount": accountId,
      ...context,
    }) === "Allow"
  );
}
