import { jwtVerify } from "jose";
import { db } from "@/lib/db";
import { getInstanceView } from "@/lib/ec2-store";
import { createRoleSession, getInstanceProfile, roleForInstanceProfile } from "@/lib/iam-store";
import { statementsOf } from "@/lib/iam-policy-doc";
import type { PolicyDocument } from "@/lib/iam-types";

export const runtime = "nodejs";

/**
 * Instance role credentials for the EC2 metadata service. Called only by ec2-agent (60-second
 * JWT, audience "ec2-imds"; Nginx doesn't route /api/internal). Like AWS, the role must trust
 * ec2.amazonaws.com, and the session is named after the instance.
 */
export async function POST(req: Request) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) return Response.json({ error: "Unavailable" }, { status: 503 });
  let instanceId: string;
  let accountId: string;
  try {
    const { payload } = await jwtVerify((req.headers.get("authorization") ?? "").replace(/^Bearer /, ""), new TextEncoder().encode(secret), {
      algorithms: ["HS256"], audience: "ec2-imds", issuer: "rivan-ec2-agent", subject: "rivan-ec2-agent", maxTokenAge: "60s",
    });
    if (typeof payload.instanceId !== "string" || typeof payload.accountId !== "string") throw new Error("claims");
    instanceId = payload.instanceId;
    accountId = payload.accountId;
  } catch {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const row = db.prepare("SELECT id FROM accounts WHERE account_id = ?").get(accountId) as { id: string } | undefined;
  if (!row) return Response.json({ error: "Not found" }, { status: 404 });
  const account = { id: row.id, accountId };
  const instance = getInstanceView(account, instanceId);
  if (!instance || !instance.iamInstanceProfile || !["running", "pending"].includes(instance.state)) return Response.json({ error: "No role" }, { status: 404 });
  const role = roleForInstanceProfile(account.id, instance.iamInstanceProfile);
  if (!role) return Response.json({ error: "No role" }, { status: 404 });
  const trustsEc2 = statementsOf(JSON.parse(role.trustPolicy) as PolicyDocument).some(
    (s) => s.Effect === "Allow" && s.Principal && s.Principal !== "*" && [s.Principal.Service].flat().includes("ec2.amazonaws.com"),
  );
  if (!trustsEc2) return Response.json({ error: "The role's trust policy doesn't allow ec2.amazonaws.com" }, { status: 404 });
  const profile = getInstanceProfile(account, instance.iamInstanceProfile);
  const creds = createRoleSession(account, role.id, instanceId, Math.min(6 * 3600, role.maxSessionDuration), `ec2:${instanceId}`);
  return Response.json(
    {
      roleName: role.name,
      instanceProfileArn: profile.arn,
      instanceProfileId: profile.id,
      AccessKeyId: creds.accessKeyId,
      SecretAccessKey: creds.secretAccessKey,
      Token: creds.sessionToken,
      Expiration: new Date(creds.expiration).toISOString().replace(/\.\d{3}Z$/, "Z"),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
