import "server-only";
import { jwtVerify } from "jose";
import { db } from "./db";
import { verifySigV4, EMPTY_SHA256 } from "./s3-sigv4";
import { markAccessKeyUsed } from "./access-keys";
import { accessBindings, describeAccessEntry } from "./eks-store";

export type EksTokenReview = { apiVersion: "authentication.k8s.io/v1beta1" | "authentication.k8s.io/v1"; kind: "TokenReview"; status: { authenticated: boolean; user?: { username: string; uid: string; groups: string[] }; error?: string } };
export async function verifyWebhookCaller(req: Request) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("Webhook unavailable");
  const result = await jwtVerify((req.headers.get("authorization") ?? "").replace(/^Bearer /, ""), new TextEncoder().encode(secret), { algorithms: ["HS256"], audience: "eks-token-review", issuer: "rivan-eks-agent", subject: "rivan-eks-agent", maxTokenAge: "60s" });
  if (typeof result.payload.clusterId !== "string") throw new Error("Missing cluster binding");
  return result.payload.clusterId;
}
/** Offline STS signature verification: no attacker-controlled URL is ever fetched. */
export function reviewEksToken(clusterId: string, token: string, apiVersion: EksTokenReview["apiVersion"] = "authentication.k8s.io/v1beta1", now = Date.now()) {
  const review: EksTokenReview = { apiVersion, kind: "TokenReview", status: { authenticated: false } };
  try {
    if (typeof token !== "string" || token.length > 16384 || !/^k8s-aws-v1\.[A-Za-z0-9_-]+$/.test(token)) throw new Error("Invalid token");
    const url = new URL(Buffer.from(token.slice(11), "base64url").toString("utf8"));
    const q = url.searchParams;
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash || url.pathname !== "/" || !/^sts(?:\.[a-z0-9-]+)?\.amazonaws\.com$/.test(url.hostname)) throw new Error("Invalid STS endpoint");
    if (new Set([...q.keys()]).size !== [...q.keys()].length) throw new Error("Duplicate token parameters");
    const allowed = ["Action", "Version", "X-Amz-Algorithm", "X-Amz-Credential", "X-Amz-Date", "X-Amz-Expires", "X-Amz-SignedHeaders", "X-Amz-Signature"];
    if ([...q.keys()].some((k) => !allowed.includes(k)) || q.get("Action") !== "GetCallerIdentity" || q.get("Version") !== "2011-06-15" || !/^(host;x-k8s-aws-id)$/.test(q.get("X-Amz-SignedHeaders") ?? "")) throw new Error("Invalid STS request");
    const expires = Number(q.get("X-Amz-Expires"));
    if (!Number.isInteger(expires) || expires < 1 || expires > 60) throw new Error("Invalid token lifetime");
    const row = db.prepare("SELECT account_id, region, name, state FROM vpc_resources WHERE id = ? AND type = 'eks-cluster'").get(clusterId) as { account_id: string; region: string; name: string; state: string } | undefined;
    if (!row || !["ACTIVE", "UPDATING"].includes(row.state)) throw new Error("Cluster unavailable");
    // EKS IAM tokens are valid 15 minutes from X-Amz-Date (awscli caches for 14),
    // even though awscli signs the STS URL with X-Amz-Expires=60.
    const auth = verifySigV4({ method: "GET", rawPath: "/", rawQuery: url.search.slice(1), headers: { host: url.host, "x-k8s-aws-id": row.name } }, now, undefined, "sts", EMPTY_SHA256, 15 * 60);
    if (auth.kind !== "signed" || !auth.presigned || auth.key.accountUuid !== row.account_id) throw new Error("Cluster ownership mismatch");
    // The SigV4 generic verifier allows clock skew. EKS tokens may be at most 60s in the future.
    const date = auth.amzDate.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, "$1-$2-$3T$4:$5:$6Z");
    if (Date.parse(date) > now + 60_000) throw new Error("Token not yet valid");
    const entry = describeAccessEntry({ id: row.account_id, accountId: auth.key.accountId }, row.region, row.name, auth.key.session ? `arn:aws:iam::${auth.key.accountId}:role/${auth.key.session.roleName}` : auth.key.principalArn);
    const bindings = accessBindings(entry);
    review.status = { authenticated: true, user: { username: entry.username, uid: entry.accessEntryArn, groups: [...new Set([...entry.kubernetesGroups, ...bindings.map((b) => b.group)])] } };
    markAccessKeyUsed(auth.key.accessKeyId, "eks", row.region, now);
    return { review, bindings };
  } catch {
    review.status.error = "Invalid EKS token or access entry.";
    return { review, bindings: [] };
  }
}
