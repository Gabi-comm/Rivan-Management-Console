import "server-only";
import { db } from "./db";
import { privateAcl, canonicalUserId } from "./s3-acl";
import { migrateLifecycle } from "./s3-lifecycle";
import { DEFAULT_BPA, validateBpa, S3Error } from "./s3-validation";
import type { BlockPublicAccess, BucketView, EncryptionConfig, S3AccountSettings } from "./s3-types";

export type BucketData = Pick<
  BucketView,
  | "versioning"
  | "blockPublicAccess"
  | "policy"
  | "website"
  | "lifecycleRules"
  | "tags"
  | "objectOwnership"
  | "acl"
  | "encryption"
  | "cors"
  | "replicationRules"
  | "replicationRole"
  | "inventoryConfigs"
  | "logging"
  | "notifications"
  | "eventBridge"
  | "intelligentTiering"
  | "metricsConfigs"
  | "objectLock"
  | "transferAcceleration"
  | "requesterPays"
> & { publicAccessBlockConfigured?: boolean; ownershipControlsConfigured?: boolean };

export const emptyBpa = (): BlockPublicAccess => ({
  blockPublicAcls: false,
  ignorePublicAcls: false,
  blockPublicPolicy: false,
  restrictPublicBuckets: false,
});

export function mergeBpa(...settings: BlockPublicAccess[]): BlockPublicAccess {
  return Object.fromEntries(
    Object.keys(DEFAULT_BPA).map((k) => [k, settings.some((s) => s[k as keyof BlockPublicAccess])]),
  ) as BlockPublicAccess;
}

export function accountNumber(id: string) {
  const row = db.prepare("SELECT account_id FROM accounts WHERE id = ?").get(id) as
    { account_id: string } | undefined;
  if (!row) throw new S3Error("Account not found.", 404);
  return row.account_id;
}

export function accountSettings(account: { id: string; accountId: string }): S3AccountSettings {
  const row = db.prepare("SELECT data FROM s3_account_settings WHERE account_id = ?").get(account.id) as
    { data: string } | undefined;
  return {
    accountId: account.accountId,
    canonicalUserId: canonicalUserId(account.accountId),
    blockPublicAccess: row ? JSON.parse(row.data) : emptyBpa(),
  };
}

export function updateAccountSettings(
  account: { id: string; accountId: string },
  settings: BlockPublicAccess,
) {
  db.prepare(
    "INSERT INTO s3_account_settings VALUES (?, ?) ON CONFLICT(account_id) DO UPDATE SET data = excluded.data",
  ).run(account.id, JSON.stringify(validateBpa(settings)));
  return accountSettings(account);
}

export function effectiveBpa(bucket: { account_id: string }, data: BucketData, point?: BlockPublicAccess) {
  return mergeBpa(
    data.blockPublicAccess,
    accountSettings({ id: bucket.account_id, accountId: accountNumber(bucket.account_id) }).blockPublicAccess,
    point ?? emptyBpa(),
  );
}

export function encryptionConfig(input: EncryptionConfig, region: string, owner: string): EncryptionConfig {
  if (
    !input ||
    !["SSE-S3", "SSE-KMS", "DSSE-KMS"].includes(input.type) ||
    typeof input.bucketKey !== "boolean"
  )
    throw new S3Error("Invalid encryption configuration.");
  const kmsKeyArn = input.type === "SSE-S3" ? null : `arn:rivan:kms:${region}:${owner}:alias/aws/s3`;
  if (input.kmsKeyArn && input.kmsKeyArn !== kmsKeyArn)
    throw new S3Error("Only the AWS managed alias/aws/s3 key is available.");
  return { type: input.type, bucketKey: input.type === "SSE-S3" ? false : input.bucketKey, kmsKeyArn };
}

/** Supply F4 defaults on read so existing bucket JSON remains valid. */
export function dataOf(bucket: { data: string; account_id: string }): BucketData {
  const owner = accountNumber(bucket.account_id);
  const stored = JSON.parse(bucket.data);
  return {
    objectOwnership: "BucketOwnerEnforced",
    acl: privateAcl(owner),
    encryption: { type: "SSE-S3", kmsKeyArn: null, bucketKey: false },
    cors: null,
    replicationRules: [],
    inventoryConfigs: [],
    logging: null,
    notifications: [],
    eventBridge: false,
    intelligentTiering: [],
    metricsConfigs: [{ id: "EntireBucket", filter: { prefix: "", tags: [], accessPoint: null } }],
    objectLock: { enabled: false, defaultRetention: null },
    transferAcceleration: null,
    requesterPays: false,
    ...stored,
    lifecycleRules: (stored.lifecycleRules ?? []).map(migrateLifecycle),
    website: stored.website ? { mode: "host", routingRules: [], ...stored.website } : null,
  };
}
