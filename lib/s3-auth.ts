import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { aclAllows } from "./s3-acl";
import { accountNumber, dataOf, effectiveBpa } from "./s3-config";
import {
  parsePolicy,
  policyDecision,
  isPublicPolicy,
  type PolicyAction,
  type PolicyContext,
} from "./s3-policy";
import { objectView, rawObject, type Account, type BucketRow } from "./s3-store";
import type { AccessPointView, AclPermission } from "./s3-types";
import { S3Error } from "./s3-validation";
const requestStorage = new AsyncLocalStorage<PolicyContext>();

const ACL_ACTION_PERMISSION: Record<string, AclPermission> = {
  "s3:ListBucket": "READ",
  "s3:ListBucketVersions": "READ",
  "s3:ListBucketMultipartUploads": "READ",
  "s3:GetObject": "READ",
  "s3:GetObjectVersion": "READ",
  "s3:PutObject": "WRITE",
  "s3:DeleteObject": "WRITE",
  "s3:DeleteObjectVersion": "WRITE",
  "s3:GetBucketAcl": "READ_ACP",
  "s3:GetObjectAcl": "READ_ACP",
  "s3:GetObjectVersionAcl": "READ_ACP",
  "s3:PutBucketAcl": "WRITE_ACP",
  "s3:PutObjectAcl": "WRITE_ACP",
  "s3:PutObjectVersionAcl": "WRITE_ACP",
};

export const withRequestContext = <T>(context: PolicyContext, callback: () => T) =>
  requestStorage.run(context, callback);

/** One decision path for console, public, website and cross-account requests. */
export function canAccess(
  bucket: BucketRow,
  key: string | null,
  action: PolicyAction,
  account?: Account | null,
  context: PolicyContext = {},
  point?: AccessPointView | null,
  versionId?: string | null,
) {
  const data = dataOf(bucket);
  const bpa = effectiveBpa(bucket, data, point?.blockPublicAccess);
  const owner = accountNumber(bucket.account_id);
  const sameAccount = account?.accountId === owner;
  if (point?.networkOrigin === "VPC") return false;
  const object = key === null ? null : rawObject(bucket.name, key, versionId);
  const fullContext: PolicyContext = {
    "aws:PrincipalAccount": account?.accountId,
    "aws:CurrentTime": new Date().toISOString(),
    ...requestStorage.getStore(),
    ...context,
  };
  if (object) {
    for (const tag of objectView(object).tags) fullContext[`s3:ExistingObjectTag/${tag.key}`] = tag.value;
  }
  if (point) {
    fullContext["s3:DataAccessPointArn"] = point.arn;
    fullContext["s3:DataAccessPointAccount"] = point.accountId;
    fullContext["s3:AccessPointNetworkOrigin"] = point.networkOrigin;
  }
  const policy = data.policy ? parsePolicy(data.policy, bucket.name) : null;
  const decision = policyDecision(
    policy,
    action,
    `arn:rivan:s3:::${bucket.name}${key === null ? "" : `/${key}`}`,
    account?.accountId,
    fullContext,
  );
  if (decision === "Deny") return false;
  if (bpa.restrictPublicBuckets && isPublicPolicy(policy) && !sameAccount) return false;
  let allowed = sameAccount || decision === "Allow";
  if (!allowed && data.objectOwnership !== "BucketOwnerEnforced") {
    const permission = ACL_ACTION_PERMISSION[action];
    if (permission) {
      const acl =
        key === null || action === "s3:PutObject" || action === "s3:DeleteObject" || action === "s3:DeleteObjectVersion"
          ? data.acl
          : object
            ? objectView(object).acl
            : data.acl;
      allowed = aclAllows(acl, permission, account?.accountId, bpa.ignorePublicAcls);
    }
  }
  if (!point) return allowed;
  const pointPolicy = point.policy ? parsePolicy(point.policy, point.arn) : null;
  if (bpa.restrictPublicBuckets && isPublicPolicy(pointPolicy) && !sameAccount) return false;
  const pointDecision = policyDecision(
    pointPolicy,
    action,
    `${point.arn}${key === null ? "" : `/object/${key}`}`,
    account?.accountId,
    fullContext,
  );
  if (pointDecision === "Deny") return false;
  const samePointAccount = sameAccount && point.accountId === owner;
  return allowed && (samePointAccount || pointDecision === "Allow");
}

export function requireAccess(
  bucket: BucketRow,
  key: string | null,
  action: PolicyAction,
  account: Account,
  context: PolicyContext = {},
  versionId?: string | null,
) {
  if (!canAccess(bucket, key, action, account, context, undefined, versionId))
    throw new S3Error("AccessDenied: bucket policy, ACL or Block Public Access denied this request.", 403);
}
