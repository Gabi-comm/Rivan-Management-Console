import "server-only";
import { randomBytes } from "node:crypto";
import { db } from "./db";
import { dataOf, effectiveBpa } from "./s3-config";
import { isPublicPolicy, parsePolicy } from "./s3-policy";
import { S3Error, validateBpa } from "./s3-validation";
import { rawBucket, type Account } from "./s3-store";
import type { AccessPointView, CreateAccessPointInput } from "./s3-types";

export function accessPoints(account: Account, bucket?: string): AccessPointView[] {
  const rows = db
    .prepare("SELECT data FROM s3_access_points WHERE account_id = ? ORDER BY name")
    .all(account.id) as { data: string }[];
  return rows.map((r) => JSON.parse(r.data) as AccessPointView).filter((p) => !bucket || p.bucket === bucket);
}

export function aliasPoint(alias: string): AccessPointView | null {
  const row = db.prepare("SELECT data FROM s3_access_points WHERE alias = ?").get(alias) as
    { data: string } | undefined;
  return row ? JSON.parse(row.data) : null;
}

export function createAccessPoint(account: Account, input: CreateAccessPointInput) {
  if (!input || typeof input.name !== "string" || !/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/.test(input.name))
    throw new S3Error("Access point names require 3?50 lowercase letters, digits or hyphens.");
  const bucket = rawBucket(input.bucket);
  if (!bucket || bucket.account_id !== account.id) throw new S3Error("Bucket not found.", 404);
  if (
    !["Internet", "VPC"].includes(input.networkOrigin) ||
    (input.networkOrigin === "VPC" &&
      !db
        .prepare(
          "SELECT 1 FROM vpc_resources WHERE id = ? AND account_id = ? AND region = ? AND type = 'vpc'",
        )
        .get(input.vpcId, account.id, bucket.region))
  )
    throw new S3Error("Choose a valid network origin and VPC.");
  if (accessPoints(account).some((p) => p.name === input.name))
    throw new S3Error("Access point already exists.", 409);
  const point: AccessPointView = {
    ...input,
    blockPublicAccess: validateBpa(input.blockPublicAccess),
    bucketAccountId: account.accountId,
    accountId: account.accountId,
    region: bucket.region,
    alias: `${input.name}-${randomBytes(8).toString("hex")}-s3alias`,
    arn: `arn:rivan:s3:${bucket.region}:${account.accountId}:accesspoint/${input.name}`,
    access: "Not public",
    createdAt: Date.now(),
  };
  validatePoint(point);
  db.prepare("INSERT INTO s3_access_points VALUES (?, ?, ?, ?)").run(
    point.name,
    account.id,
    point.alias,
    JSON.stringify(point),
  );
  return point;
}

function validatePoint(point: AccessPointView) {
  const policy = point.policy ? parsePolicy(point.policy, point.arn) : null;
  const bucket = rawBucket(point.bucket)!;
  const bpa = effectiveBpa(bucket, dataOf(bucket), point.blockPublicAccess);
  if (bpa.blockPublicPolicy && isPublicPolicy(policy))
    throw new S3Error("Block Public Access prevents a public access point policy.", 403);
  point.access = isPublicPolicy(policy) && !bpa.restrictPublicBuckets ? "Public" : "Not public";
}

export function updateAccessPoint(
  account: Account,
  name: string,
  input: { policy?: string | null; blockPublicAccess?: AccessPointView["blockPublicAccess"] } | null,
) {
  const point = accessPoints(account).find((p) => p.name === name);
  if (!point) throw new S3Error("Access point not found.", 404);
  if (input === null) {
    db.prepare("DELETE FROM s3_access_points WHERE account_id = ? AND name = ?").run(account.id, name);
    return { ok: true };
  }
  if (input.policy !== undefined) point.policy = input.policy;
  if (input.blockPublicAccess !== undefined) point.blockPublicAccess = validateBpa(input.blockPublicAccess);
  validatePoint(point);
  db.prepare("UPDATE s3_access_points SET data = ? WHERE account_id = ? AND name = ?").run(
    JSON.stringify(point),
    account.id,
    name,
  );
  return point;
}
