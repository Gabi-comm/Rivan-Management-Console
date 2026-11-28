import "server-only";
import { BlockList, isIP } from "node:net";
import { invalid } from "./s3-validation";

export type PolicyAction = "s3:GetObject" | "s3:PutObject" | "s3:ListBucket" | "s3:DeleteObject" | "s3:*";
type Statement = {
  Sid?: string;
  Effect: "Allow" | "Deny";
  Principal: "*" | { AWS: string | string[] };
  Action: PolicyAction | PolicyAction[];
  Resource: string | string[];
  Condition?: Partial<Record<"IpAddress" | "NotIpAddress", { "aws:SourceIp": string | string[] }>>;
};
export type BucketPolicy = { Version: "2012-10-17"; Statement: Statement[] };
const array = <T>(v: T | T[]) => (Array.isArray(v) ? v : [v]);
function validCidr(cidr: string) {
  if (typeof cidr !== "string") {
    return false;
  }
  const [ip, mask, extra] = cidr.split("/");
  return !extra && !!isIP(ip) && /^\d+$/.test(mask || "") && Number(mask) <= (isIP(ip) === 4 ? 32 : 128);
}

/** Validate the supported bucket-policy subset with field-specific errors. */
export function parsePolicy(text: string, bucket: string): BucketPolicy {
  if (typeof text !== "string" || Buffer.byteLength(text) > 20 * 1024) {
    invalid("policy", "Policy must be at most 20 KB.");
  }
  let p: BucketPolicy;
  try {
    p = JSON.parse(text);
  } catch {
    invalid("policy", "Policy must be valid JSON.");
  }
  if (!p || p.Version !== "2012-10-17") {
    invalid("Version", "Version must be 2012-10-17.");
  }
  if (!Array.isArray(p.Statement) || !p.Statement.length) {
    invalid("Statement", "Statement must be a nonempty array.");
  }
  for (const [i, s] of p.Statement.entries()) {
    const fail = (field: string, msg: string): never =>
      invalid(`Statement[${i}].${field}`, `Statement[${i}].${field}: ${msg}`);
    if (!s || typeof s !== "object") {
      fail("Statement", "must be an object.");
    }
    for (const k of Object.keys(s)) {
      if (!["Sid", "Effect", "Principal", "Action", "Resource", "Condition"].includes(k)) {
        fail(k, "unsupported field.");
      }
    }
    if (s.Sid !== undefined && typeof s.Sid !== "string") {
      fail("Sid", "must be a string.");
    }
    if (!["Allow", "Deny"].includes(s.Effect)) {
      fail("Effect", "must be Allow or Deny.");
    }
    const principals =
      s.Principal === "*"
        ? ["*"]
        : s.Principal && typeof s.Principal === "object" && Object.keys(s.Principal).length === 1
          ? array(s.Principal.AWS)
          : [];
    if (
      !principals.length ||
      principals.some(v => typeof v !== "string" || (v !== "*" && !/^arn:rivan:iam::\d{12}:root$/.test(v)))
    ) {
      fail("Principal", "use * or AWS root account ARNs.");
    }
    if (
      !array(s.Action).length ||
      array(s.Action).some(
        a => !["s3:GetObject", "s3:PutObject", "s3:ListBucket", "s3:DeleteObject", "s3:*"].includes(a),
      )
    ) {
      fail("Action", "unsupported S3 action.");
    }
    const base = `arn:rivan:s3:::${bucket}`;
    if (
      !array(s.Resource).length ||
      array(s.Resource).some(
        r =>
          typeof r !== "string" ||
          (r !== base && !r.startsWith(`${base}/`)) ||
          (r.includes("*") && r.indexOf("*") !== r.length - 1),
      )
    ) {
      fail("Resource", "must reference this bucket; only a trailing * wildcard is supported.");
    }
    if (s.Condition !== undefined) {
      if (!s.Condition || typeof s.Condition !== "object" || !Object.keys(s.Condition).length) {
        fail("Condition", "must specify IpAddress or NotIpAddress.");
      }
      for (const [op, condition] of Object.entries(s.Condition)) {
        if (
          !["IpAddress", "NotIpAddress"].includes(op) ||
          !condition ||
          Object.keys(condition).length !== 1 ||
          !("aws:SourceIp" in condition)
        ) {
          fail("Condition", "only IpAddress/NotIpAddress with aws:SourceIp are supported.");
        }
        const cidrs = array(condition["aws:SourceIp"]);
        if (!cidrs.length || cidrs.some(c => !validCidr(c))) {
          fail("Condition", "aws:SourceIp requires valid IPv4/IPv6 CIDRs.");
        }
      }
    }
  }
  return p;
}

function wildcardPrincipal(s: Statement) {
  return s.Principal === "*" || array(s.Principal.AWS).includes("*");
}

/** Classify wildcard grants using the supported fixed-IP condition subset. */
export function isPublicPolicy(p: BucketPolicy | null) {
  return !!p?.Statement.some(s => {
    if (s.Effect !== "Allow" || !wildcardPrincipal(s)) {
      return false;
    }
    if (!s.Condition) {
      return true;
    }
    return !Object.entries(s.Condition).every(([op, condition]) => {
      if (op !== "IpAddress") {
        return false;
      }
      return array(condition["aws:SourceIp"]).every(cidr => {
        const [ip, prefix] = cidr.split("/");
        return Number(prefix) >= (isIP(ip) === 4 ? 8 : 32);
      });
    });
  });
}

function inCidr(ip: string, cidr: string) {
  if (ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4) {
    ip = ip.slice(7);
  }
  const [network, mask] = cidr.split("/");
  const type = isIP(network) === 4 ? "ipv4" : "ipv6";
  if (isIP(ip) !== isIP(network)) {
    return false;
  }
  const block = new BlockList();
  block.addSubnet(network, Number(mask), type);
  return block.check(ip, type);
}

/** Evaluate principals, actions, resources and IP conditions; explicit denies win. */
export function policyAllows(
  p: BucketPolicy | null,
  action: PolicyAction,
  bucket: string,
  key: string | null,
  ip: string,
  restrictPublicBuckets: boolean,
  accountId?: string,
) {
  if (!p) {
    return false;
  }
  const resource = `arn:rivan:s3:::${bucket}${key === null ? "" : `/${key}`}`;
  let allowed = false;
  for (const s of p.Statement) {
    const principals = s.Principal === "*" ? ["*"] : array(s.Principal.AWS);
    if (!principals.includes("*") && (!accountId || !principals.includes(`arn:rivan:iam::${accountId}:root`))) {
      continue;
    }
    if (!array(s.Action).some(a => a === action || a === "s3:*")) {
      continue;
    }
    if (!array(s.Resource).some(r => (r.endsWith("*") ? resource.startsWith(r.slice(0, -1)) : resource === r))) {
      continue;
    }
    if (
      s.Condition &&
      !Object.entries(s.Condition).every(([op, c]) => {
        const matches = array(c["aws:SourceIp"]).some(cidr => inCidr(ip, cidr));
        return op === "IpAddress" ? matches : !matches;
      })
    ) {
      continue;
    }
    if (s.Effect === "Deny") {
      return false;
    }
    if (!(restrictPublicBuckets && wildcardPrincipal(s))) {
      allowed = true;
    }
  }
  return allowed;
}
