import { db } from "./db";
import { batchRequest } from "./s3-rest-batch";
import { accessPoints, createAccessPoint, updateAccessPoint } from "./s3-access-points";
import { accountSettings, emptyBpa, updateAccountSettings } from "./s3-config";
import { isPublicPolicy, parsePolicy } from "./s3-policy";
import { decodePayload, readSmallBody, S3RestError, type SigV4Auth } from "./s3-sigv4";
import type { Account } from "./s3-store";
import type { RestRequest } from "./s3-rest";
import type { RestResult } from "./s3-rest-types";
import { child, parseXml, textOf, toXml, type XmlObject } from "./s3-xml";
import { bpaOf, bpaXml, empty, invalid, missing, required } from "./s3-rest-codecs";

export const CONTROL_PREFIX = "/v20180820/";
export type ControlInput = { req: RestRequest; query: Map<string, string>; principal: Account | null; requestId: string; auth: SigV4Auth };
const xml = (root: string, value: XmlObject, status = 200): RestResult => ({ status, headers: { "Content-Type": "application/xml" }, body: toXml(root, value, "http://awss3control.amazonaws.com/doc/2018-08-20/") });
export async function controlRequest({ req, query, principal, auth }: ControlInput): Promise<RestResult> {
  if (!principal || req.headers["x-amz-account-id"] !== principal.accountId) throw new S3RestError("AccessDenied", "The account ID must match the signed-in account.", 403);
  const path = req.rawPath.slice(CONTROL_PREFIX.length), method = req.method;
  const body = () => readSmallBody(decodePayload(req.body, auth, { contentMd5: req.headers["content-md5"] }));
  const document = async (root: string) => { const n = parseXml(await body()); if (n.name !== root) invalid(); return n; };
  if (path === "jobs" || path.startsWith("jobs/")) return batchRequest({ path, method, query, account: principal, region: auth.kind === "signed" ? auth.region : "ap-southeast-1", body, xml });
  if (path === "configuration/publicAccessBlock") {
    if (method === "GET") {
      if (!db.prepare("SELECT 1 FROM s3_account_settings WHERE account_id = ?").get(principal.id)) missing("NoSuchPublicAccessBlockConfiguration");
      return xml("PublicAccessBlockConfiguration", bpaXml(accountSettings(principal).blockPublicAccess));
    }
    if (method === "PUT") {
      const n = await document("PublicAccessBlockConfiguration");
      updateAccountSettings(principal, bpaOf(n)); return empty(201);
    }
    if (method === "DELETE") { await body(); db.prepare("DELETE FROM s3_account_settings WHERE account_id = ?").run(principal.id); return empty(204); }
  }
  if (path === "accesspoint" && method === "GET") {
    const all = accessPoints(principal).filter(p => !query.has("bucket") || p.bucket === query.get("bucket"));
    const rawMax = query.get("maxResults") ?? "1000", max = Number(rawMax);
    if (!/^\d+$/.test(rawMax) || max < 1 || max > 1000) throw new S3RestError("InvalidArgument", "Invalid maxResults.", 400);
    let start = 0;
    if (query.has("nextToken")) {
      start = all.findIndex(p => p.name === Buffer.from(query.get("nextToken")!, "base64url").toString()) + 1;
      if (start === 0) throw new S3RestError("InvalidToken", "Invalid pagination token.", 400);
    }
    const page = all.slice(start, start + max);
    return xml("ListAccessPointsResult", { AccessPointList: { AccessPoint: page.map(p => ({ Name: p.name, NetworkOrigin: p.networkOrigin, VpcConfiguration: p.vpcId ? { VpcId: p.vpcId } : undefined, Bucket: p.bucket, AccessPointArn: p.arn.replace(/^arn:rivan:/, "arn:aws:"), Alias: p.alias, BucketAccountId: p.bucketAccountId })) }, NextToken: start + page.length < all.length ? Buffer.from(page.at(-1)!.name).toString("base64url") : undefined });
  }
  const match = /^accesspoint\/([^/]+)(?:\/(policy|policyStatus))?$/.exec(path);
  if (match) {
    const name = decodeURIComponent(match[1]), sub = match[2];
    if (!sub && method === "PUT") {
      const n = await document("CreateAccessPointRequest"), vpc = child(n, "VpcConfiguration");
      const p = createAccessPoint(principal, { name, bucket: required(n, "Bucket"), networkOrigin: vpc ? "VPC" : "Internet", vpcId: textOf(vpc, "VpcId") ?? null, blockPublicAccess: child(n, "PublicAccessBlockConfiguration") ? bpaOf(child(n, "PublicAccessBlockConfiguration")!) : { ...emptyBpa(), blockPublicAcls: true, ignorePublicAcls: true, blockPublicPolicy: true, restrictPublicBuckets: true }, policy: null });
      return xml("CreateAccessPointResult", { AccessPointArn: p.arn.replace(/^arn:rivan:/, "arn:aws:"), Alias: p.alias });
    }
    const p = accessPoints(principal).find(p => p.name === name) ?? missing("NoSuchAccessPoint");
    if (!sub && method === "GET") return xml("GetAccessPointResult", { Name: p.name, Bucket: p.bucket, NetworkOrigin: p.networkOrigin, VpcConfiguration: p.vpcId ? { VpcId: p.vpcId } : undefined, PublicAccessBlockConfiguration: bpaXml(p.blockPublicAccess), CreationDate: new Date(p.createdAt).toISOString(), Alias: p.alias, AccessPointArn: p.arn.replace(/^arn:rivan:/, "arn:aws:"), BucketAccountId: p.bucketAccountId });
    if (!sub && method === "DELETE") { await body(); updateAccessPoint(principal, name, null); return empty(204); }
    if (sub === "policy") {
      if (method === "GET") return xml("GetAccessPointPolicyResult", { Policy: p.policy ?? missing("NoSuchAccessPointPolicy") });
      if (method === "PUT") { const n = await document("PutAccessPointPolicyRequest"); const policy = required(n, "Policy"); try { parsePolicy(policy, p.arn); } catch (e) { throw new S3RestError("MalformedPolicy", e instanceof Error ? e.message : "Invalid policy.", 400); } updateAccessPoint(principal, name, { policy }); return empty(); }
      if (method === "DELETE") { await body(); updateAccessPoint(principal, name, { policy: null }); return empty(204); }
    }
    if (sub === "policyStatus" && method === "GET") return xml("GetAccessPointPolicyStatusResult", { PolicyStatus: { IsPublic: isPublicPolicy(parsePolicy(p.policy ?? missing("NoSuchAccessPointPolicy"), p.arn)) } });
  }
  throw new S3RestError("NotImplemented", "This S3 Control operation is not implemented.", 501);
}
