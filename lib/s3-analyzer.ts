import "server-only";
import { db } from "./db";
import { dataOf, effectiveBpa, accountNumber } from "./s3-config";
import { publicAcl, canonicalUserId } from "./s3-acl";
import { accessPoints } from "./s3-access-points";
import { isPublicPolicy, parsePolicy, principalValues } from "./s3-policy";
import type { AccessAnalyzerFinding } from "./s3-types";
import { objects, objectView, type Account, type BucketRow } from "./s3-store";
import { S3Error } from "./s3-validation";

export function analyzerFindings(account: Account): AccessAnalyzerFinding[] {
  const buckets = db.prepare("SELECT * FROM s3_buckets WHERE account_id = ?").all(account.id) as BucketRow[];
  return buckets.flatMap((bucket) => {
    const data = dataOf(bucket);
    const bpa = effectiveBpa(bucket, data);
    const policy = data.policy ? parsePolicy(data.policy, bucket.name) : null;
    const sharedThrough: AccessAnalyzerFinding["sharedThrough"] = [];
    const external = new Set<string>();
    const actions = new Set<string>();
    let publiclyAccessible = isPublicPolicy(policy) && !bpa.restrictPublicBuckets;
    for (const s of policy?.Statement ?? []) {
      if (s.Effect !== "Allow") continue;
      for (const principal of principalValues(s.Principal)) {
        const id = /^\d{12}$/.test(principal) ? principal : /::(\d{12}):root$/.exec(principal)?.[1];
        if (id && id !== account.accountId) external.add(id);
      }
      if (publiclyAccessible)
        for (const action of Array.isArray(s.Action) ? s.Action : s.Action ? [s.Action] : ["s3:*"])
          actions.add(action);
    }
    if (publiclyAccessible || external.size) sharedThrough.push("Bucket policy");
    if (data.objectOwnership !== "BucketOwnerEnforced") {
      const acls = [
        data.acl,
        ...objects(bucket.name)
          .filter((r) => !r.delete_marker)
          .map((r) => objectView(r).acl),
      ];
      if (acls.some(publicAcl) && !bpa.ignorePublicAcls) {
        publiclyAccessible = true;
        sharedThrough.push("Bucket ACL");
        actions.add("s3:ListBucket");
      }
      const accounts = db.prepare("SELECT account_id FROM accounts WHERE id != ?").all(account.id) as {
        account_id: string;
      }[];
      for (const other of accounts) {
        if (
          acls.some((acl) =>
            acl.grants.some(
              (g) => g.grantee.type === "CanonicalUser" && g.grantee.id === canonicalUserId(other.account_id),
            ),
          )
        ) {
          external.add(other.account_id);
          if (!sharedThrough.includes("Bucket ACL")) sharedThrough.push("Bucket ACL");
        }
      }
    }
    for (const point of accessPoints(account, bucket.name)) {
      const p = point.policy ? parsePolicy(point.policy, point.arn) : null;
      if (point.networkOrigin !== "Internet") continue;
      const pointPublic =
        isPublicPolicy(p) && !effectiveBpa(bucket, data, point.blockPublicAccess).restrictPublicBuckets;
      if (pointPublic && policy) {
        publiclyAccessible = true;
        if (!sharedThrough.includes("Access point")) sharedThrough.push("Access point");
      }
      for (const s of p?.Statement ?? [])
        for (const principal of principalValues(s.Principal)) {
          const id = /^\d{12}$/.test(principal) ? principal : /::(\d{12}):root$/.exec(principal)?.[1];
          if (s.Effect === "Allow" && id && id !== accountNumber(bucket.account_id)) {
            external.add(id);
            if (!sharedThrough.includes("Access point")) sharedThrough.push("Access point");
          }
        }
    }
    if (!publiclyAccessible && !external.size) return [];
    const archived = !!db
      .prepare("SELECT 1 FROM s3_analyzer_archives WHERE account_id = ? AND bucket = ?")
      .get(account.id, bucket.name);
    return [
      {
        bucket: bucket.name,
        region: bucket.region,
        access: publiclyAccessible ? "Public" : "Shared",
        sharedThrough,
        externalAccounts: [...external],
        publicActions: [...actions],
        blockPublicAccessOn: Object.values(bpa).every(Boolean),
        status: archived ? "Archived" : "Active",
        updatedAt: Date.now(),
      } as AccessAnalyzerFinding,
    ];
  });
}

export function archiveFinding(account: Account, bucket: string, action: string) {
  if (!db.prepare("SELECT 1 FROM s3_buckets WHERE name = ? AND account_id = ?").get(bucket, account.id))
    throw new S3Error("Bucket not found.", 404);
  if (action === "archive")
    db.prepare("INSERT OR IGNORE INTO s3_analyzer_archives VALUES (?, ?)").run(account.id, bucket);
  else if (action === "unarchive")
    db.prepare("DELETE FROM s3_analyzer_archives WHERE account_id = ? AND bucket = ?").run(
      account.id,
      bucket,
    );
  else throw new S3Error("Invalid analyzer action.");
  return { ok: true };
}
