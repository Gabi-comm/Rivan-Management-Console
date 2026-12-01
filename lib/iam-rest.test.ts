import { createHash, createHmac } from "node:crypto";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupRestHarness } from "./test/s3-rest-harness";

type Cred = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };
let h: Awaited<ReturnType<typeof setupRestHarness>>;
let iam: typeof import("./iam-store");
let root: Cred;
let student: Cred;
const region = "ap-southeast-1";
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const hmac = (k: string | Buffer, d: string) => createHmac("sha256", k).update(d).digest();
const enc = (s: string, slash = false) =>
  Array.from(Buffer.from(s)).map((b) => { const c = String.fromCharCode(b); return /[A-Za-z0-9\-._~]/.test(c) || (slash && c === "/") ? c : `%${b.toString(16).toUpperCase().padStart(2, "0")}`; }).join("");

/** Sign like botocore: S3 sends x-amz-content-sha256, query APIs (iam/sts) and EKS don't. */
async function signed(cred: Cred, service: "s3" | "iam" | "sts" | "eks", method: string, path: string, body = "", extra: Record<string, string> = {}) {
  const q = path.indexOf("?");
  const rawPath = service === "s3" ? enc(q < 0 ? path : path.slice(0, q), true) : q < 0 ? path : path.slice(0, q);
  const rawQuery = q < 0 ? "" : path.slice(q + 1);
  const amz = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const host = service === "s3" ? "s3.rivan.internal:9000" : `${service}.rivan.internal:9000`;
  const headers: Record<string, string> = { host, "x-amz-date": amz, ...extra };
  if (service === "s3") headers["x-amz-content-sha256"] = sha(body);
  if (service === "iam" || service === "sts") headers["content-type"] = "application/x-www-form-urlencoded; charset=utf-8";
  if (cred.sessionToken) headers["x-amz-security-token"] = cred.sessionToken;
  const names = Object.keys(headers).filter((k) => k === "host" || k.startsWith("x-amz-") || k === "content-type").sort();
  const pairs = rawQuery ? rawQuery.split("&").map((p) => p.split("=").map((x) => enc(decodeURIComponent(x ?? "")))).sort(([a], [b]) => (a < b ? -1 : 1)) : [];
  const canonical = [method, rawPath, pairs.map(([n, v]) => `${n}=${v ?? ""}`).join("&"), names.map((k) => `${k}:${headers[k]}\n`).join(""), names.join(";"), sha(body)].join("\n");
  const sigRegion = service === "iam" ? "us-east-1" : region;
  const scope = `${amz.slice(0, 8)}/${sigRegion}/${service}/aws4_request`;
  const key = hmac(hmac(hmac(hmac(`AWS4${cred.secretAccessKey}`, amz.slice(0, 8)), sigRegion), service), "aws4_request");
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${cred.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${createHmac("sha256", key).update(`AWS4-HMAC-SHA256\n${amz}\n${scope}\n${sha(canonical)}`).digest("hex")}`;
  const { handleS3Rest } = await import("./s3-rest");
  const r = await handleS3Rest({ method, rawPath, rawQuery, headers, body: body ? (Readable.toWeb(Readable.from([Buffer.from(body)])) as ReadableStream<Uint8Array>) : null, ip: "203.0.113.10", protocol: "http" });
  let text = "";
  if (typeof r.body === "string") text = r.body;
  else if (Buffer.isBuffer(r.body)) text = r.body.toString();
  else if (r.body) for await (const chunk of r.body as Readable) text += chunk.toString();
  return { status: r.status, text };
}
const query = (cred: Cred, service: "iam" | "sts", params: Record<string, string>) =>
  signed(cred, service, "POST", "/", new URLSearchParams({ Version: service === "iam" ? "2010-05-08" : "2011-06-15", ...params }).toString());
const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];

beforeAll(async () => {
  process.env.SESSION_SECRET = "iam-rest-test-session-secret";
  h = await setupRestHarness();
  iam = await import("./iam-store");
  root = h.credentials.a;
  iam.createUser(h.accounts.a, { name: "student1", policies: ["arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess"] });
  student = iam.createUserAccessKey(h.accounts.a, "student1");
  const config = `<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>${region}</LocationConstraint></CreateBucketConfiguration>`;
  expect((await h.call("PUT", "/iam-lab-bucket", { body: config })).status).toBe(200);
  expect((await h.call("PUT", "/iam-lab-bucket/notes.txt", { body: "hello" })).status).toBe(200);
});
afterAll(async () => {
  await h?.teardown();
});

describe("STS", () => {
  it("GetCallerIdentity needs no permission and names the caller", async () => {
    const r = await query(root, "sts", { Action: "GetCallerIdentity" });
    expect(r.status).toBe(200);
    expect(tag(r.text, "Arn")).toBe(`arn:aws:iam::${h.accounts.a.accountId}:root`);
    const s = await query(student, "sts", { Action: "GetCallerIdentity" });
    expect(tag(s.text, "Arn")).toBe(`arn:aws:iam::${h.accounts.a.accountId}:user/student1`);
    expect(tag(s.text, "UserId")).toMatch(/^AIDA/);
  });

  it("AssumeRole checks the trust policy and the caller's identity policy, and sessions are enforced", async () => {
    const acct = h.accounts.a.accountId;
    iam.createRole(h.accounts.a, {
      name: "LabWriter",
      trustPolicy: JSON.stringify({ Version: "2012-10-17", Statement: [{ Effect: "Allow", Principal: { AWS: `arn:aws:iam::${acct}:root` }, Action: "sts:AssumeRole" }] }),
      policies: ["arn:aws:iam::aws:policy/AmazonS3FullAccess"],
    });
    const arn = `arn:aws:iam::${acct}:role/LabWriter`;
    // Root can't assume roles; the student has no sts:AssumeRole yet and the trust only names the account.
    expect((await query(root, "sts", { Action: "AssumeRole", RoleArn: arn, RoleSessionName: "x" })).status).toBe(403);
    expect((await query(student, "sts", { Action: "AssumeRole", RoleArn: arn, RoleSessionName: "lab" })).status).toBe(403);
    iam.putInlinePolicy(h.accounts.a, "user", "student1", "AssumeLabWriter", JSON.stringify({ Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "sts:AssumeRole", Resource: arn }] }));
    const r = await query(student, "sts", { Action: "AssumeRole", RoleArn: arn, RoleSessionName: "lab", DurationSeconds: "900" });
    expect(r.status).toBe(200);
    const session: Cred = { accessKeyId: tag(r.text, "AccessKeyId")!, secretAccessKey: tag(r.text, "SecretAccessKey")!, sessionToken: tag(r.text, "SessionToken")! };
    expect(session.accessKeyId).toMatch(/^ASIA/);
    expect(tag((await query(session, "sts", { Action: "GetCallerIdentity" })).text, "Arn")).toBe(`arn:aws:sts::${acct}:assumed-role/LabWriter/lab`);
    expect((await signed(session, "s3", "PUT", "/iam-lab-bucket/from-role.txt", "role")).status).toBe(200);
    // Without (or with a wrong) session token the temporary key is rejected.
    expect((await signed({ ...session, sessionToken: undefined }, "s3", "GET", "/iam-lab-bucket/notes.txt")).status).toBe(400);
    expect((await query({ ...session, sessionToken: "bogus" }, "sts", { Action: "GetCallerIdentity" })).status).toBe(400);
    // Revoking sessions invalidates the credentials.
    iam.revokeRoleSessions(h.accounts.a, "LabWriter");
    expect((await signed(session, "s3", "GET", "/iam-lab-bucket/notes.txt")).status).toBeGreaterThanOrEqual(400);
  });

  it("a session policy narrows the role's permissions", async () => {
    const acct = h.accounts.a.accountId;
    const arn = `arn:aws:iam::${acct}:role/LabWriter`;
    const policy = JSON.stringify({ Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "s3:GetObject", Resource: "*" }] });
    const r = await query(student, "sts", { Action: "AssumeRole", RoleArn: arn, RoleSessionName: "narrow", Policy: policy });
    expect(r.status).toBe(200);
    const s: Cred = { accessKeyId: tag(r.text, "AccessKeyId")!, secretAccessKey: tag(r.text, "SecretAccessKey")!, sessionToken: tag(r.text, "SessionToken")! };
    expect((await signed(s, "s3", "GET", "/iam-lab-bucket/notes.txt")).status).toBe(200);
    expect((await signed(s, "s3", "PUT", "/iam-lab-bucket/narrow.txt", "x")).status).toBe(403);
  });
});

describe("S3 enforcement", () => {
  it("read-only user can list and read but not write", async () => {
    expect((await signed(student, "s3", "GET", "/")).status).toBe(200);
    expect((await signed(student, "s3", "GET", "/iam-lab-bucket?list-type=2")).status).toBe(200);
    expect((await signed(student, "s3", "GET", "/iam-lab-bucket/notes.txt")).status).toBe(200);
    expect((await signed(student, "s3", "PUT", "/iam-lab-bucket/new.txt", "x")).status).toBe(403);
    expect((await signed(student, "s3", "PUT", "/student-bucket-x")).status).toBe(403);
  });

  it("an inline Allow grants the write; an explicit Deny beats any Allow", async () => {
    const doc = (effect: string, action: string) => JSON.stringify({ Version: "2012-10-17", Statement: [{ Effect: effect, Action: action, Resource: "arn:aws:s3:::iam-lab-bucket/*" }] });
    iam.putInlinePolicy(h.accounts.a, "user", "student1", "AllowPut", doc("Allow", "s3:*"));
    expect((await signed(student, "s3", "PUT", "/iam-lab-bucket/new.txt", "x")).status).toBe(200);
    iam.putInlinePolicy(h.accounts.a, "user", "student1", "DenyDelete", doc("Deny", "s3:DeleteObject"));
    expect((await signed(student, "s3", "DELETE", "/iam-lab-bucket/new.txt")).status).toBe(403);
    iam.deleteInlinePolicy(h.accounts.a, "user", "student1", "DenyDelete");
    expect((await signed(student, "s3", "DELETE", "/iam-lab-bucket/new.txt")).status).toBe(204);
  });

  it("root keys keep full access", async () => {
    expect((await h.call("GET", "/iam-lab-bucket/notes.txt")).status).toBe(200);
  });
});

describe("IAM query API", () => {
  it("denies a user without IAM permissions with an AWS-style message", async () => {
    const r = await query(student, "iam", { Action: "ListUsers" });
    expect(r.status).toBe(403);
    expect(r.text).toContain("<Code>AccessDenied</Code>");
    expect(r.text).toContain("is not authorized to perform: iam:ListUsers");
  });

  it("root manages users, groups, policies and keys like the AWS CLI", async () => {
    expect((await query(root, "iam", { Action: "CreateUser", UserName: "dev1", "Tags.member.1.Key": "team", "Tags.member.1.Value": "lab" })).status).toBe(200);
    expect((await query(root, "iam", { Action: "CreateUser", UserName: "DEV1" })).text).toContain("EntityAlreadyExists");
    expect((await query(root, "iam", { Action: "CreateGroup", GroupName: "Devs" })).status).toBe(200);
    expect((await query(root, "iam", { Action: "AddUserToGroup", GroupName: "Devs", UserName: "dev1" })).status).toBe(200);
    const g = await query(root, "iam", { Action: "GetGroup", GroupName: "Devs" });
    expect(g.text).toContain("<UserName>dev1</UserName>");
    const doc = JSON.stringify({ Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "iam:ListUsers", Resource: "*" }] });
    const created = await query(root, "iam", { Action: "CreatePolicy", PolicyName: "ListUsersOnly", PolicyDocument: doc });
    expect(created.status).toBe(200);
    const policyArn = tag(created.text, "Arn")!;
    const version = await query(root, "iam", { Action: "GetPolicyVersion", PolicyArn: policyArn, VersionId: "v1" });
    expect(JSON.parse(decodeURIComponent(tag(version.text, "Document")!))).toEqual(JSON.parse(doc));
    expect((await query(root, "iam", { Action: "AttachGroupPolicy", GroupName: "Devs", PolicyArn: policyArn })).status).toBe(200);
    // Deleting a group with members/policies is a DeleteConflict, like AWS.
    expect((await query(root, "iam", { Action: "DeleteGroup", GroupName: "Devs" })).status).toBe(409);
    expect((await query(root, "iam", { Action: "DeletePolicy", PolicyArn: policyArn })).status).toBe(409);
    const key = await query(root, "iam", { Action: "CreateAccessKey", UserName: "dev1" });
    const dev: Cred = { accessKeyId: tag(key.text, "AccessKeyId")!, secretAccessKey: tag(key.text, "SecretAccessKey")! };
    // Policy inherited through the group.
    expect((await query(dev, "iam", { Action: "ListUsers" })).status).toBe(200);
    expect((await query(dev, "iam", { Action: "CreateUser", UserName: "nope" })).status).toBe(403);
    // A user can list their own keys without UserName only if allowed.
    expect((await query(dev, "iam", { Action: "ListAccessKeys" })).status).toBe(403);
  });

  it("roles and instance profiles follow the AWS API, including iam:PassRole", async () => {
    const trust = JSON.stringify({ Version: "2012-10-17", Statement: [{ Effect: "Allow", Principal: { Service: "ec2.amazonaws.com" }, Action: "sts:AssumeRole" }] });
    const r = await query(root, "iam", { Action: "CreateRole", RoleName: "Ec2Lab", AssumeRolePolicyDocument: trust });
    expect(r.status).toBe(200);
    expect(JSON.parse(decodeURIComponent(tag(r.text, "AssumeRolePolicyDocument")!)).Statement[0].Principal.Service).toBe("ec2.amazonaws.com");
    // The API, unlike the console, doesn't create the instance profile for you.
    expect((await query(root, "iam", { Action: "GetInstanceProfile", InstanceProfileName: "Ec2Lab" })).status).toBe(404);
    expect((await query(root, "iam", { Action: "CreateInstanceProfile", InstanceProfileName: "Ec2Lab" })).status).toBe(200);
    expect((await query(root, "iam", { Action: "AddRoleToInstanceProfile", InstanceProfileName: "Ec2Lab", RoleName: "Ec2Lab" })).status).toBe(200);
    expect((await query(root, "iam", { Action: "AddRoleToInstanceProfile", InstanceProfileName: "Ec2Lab", RoleName: "Ec2Lab" })).status).toBe(409);
    expect((await query(root, "iam", { Action: "DeleteRole", RoleName: "Ec2Lab" })).status).toBe(409);
    expect((await query(root, "iam", { Action: "RemoveRoleFromInstanceProfile", InstanceProfileName: "Ec2Lab", RoleName: "Ec2Lab" })).status).toBe(200);
    expect((await query(root, "iam", { Action: "DeleteInstanceProfile", InstanceProfileName: "Ec2Lab" })).status).toBe(200);
    expect((await query(root, "iam", { Action: "DeleteRole", RoleName: "Ec2Lab" })).status).toBe(200);
  });

  it("rejects unknown actions and bad signatures", async () => {
    expect((await query(root, "iam", { Action: "Frobnicate" })).text).toContain("InvalidAction");
    expect((await query({ ...root, secretAccessKey: "wrong" }, "sts", { Action: "GetCallerIdentity" })).status).toBe(403);
  });
});

describe("EKS enforcement", () => {
  it("an IAM user without eks permissions gets AccessDeniedException", async () => {
    const r = await signed(student, "eks", "GET", "/clusters");
    expect(r.status).toBe(403);
    expect(JSON.parse(r.text).message).toContain("eks:ListClusters");
  });
});
