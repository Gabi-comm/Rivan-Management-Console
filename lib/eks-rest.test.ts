import { createHash, createHmac } from "node:crypto";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import { setupRestHarness } from "./test/s3-rest-harness";
import { defaultInput } from "./vpc-plan";
vi.mock("./eks-agent", () => ({ EKS_SIMULATED: false, EksAgentError: class extends Error {}, eksAgent: {
  health: async () => true, info: async () => ({ runtime: "sysbox", sysbox: true }), createCluster: async () => ({}),
  clusterStatus: async () => ({ state: "active", ca: "Q0E=", hostPort: 21000 }), modifyCluster: async () => ({}), deleteCluster: async () => ({}),
  setNodeGroup: async () => ({}), nodeGroupStatus: async () => ({ state: "active", nodes: [] }), deleteNodeGroup: async () => ({}), setAddon: async () => ({}),
} }));
let h: Awaited<ReturnType<typeof setupRestHarness>>;
let eks: typeof import("./eks-store");
let tokenModule: typeof import("./eks-token");
let subnetIds: string[];
const region = "ap-southeast-1", host = "eks.rivan.internal:9000";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const hmac = (k: string | Buffer, v: string) => createHmac("sha256", k).update(v).digest();
function signature(canonical: string, date: string, service: string, as: "a" | "b" = "a") {
  const scope = `${date.slice(0, 8)}/${region}/${service}/aws4_request`;
  const key = hmac(hmac(hmac(hmac(`AWS4${h.credentials[as].secretAccessKey}`, date.slice(0, 8)), region), service), "aws4_request");
  return { scope, sig: createHmac("sha256", key).update(`AWS4-HMAC-SHA256\n${date}\n${scope}\n${hash(canonical)}`).digest("hex") };
}
async function call(method: string, path: string, body?: object, as: "a" | "b" = "a", tamper = false) {
  const [rawPath, rawQuery = ""] = path.split("?"), payload = body ? JSON.stringify(body) : "";
  const date = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const query = [...new URLSearchParams(rawQuery)].map(([k, v]) => [enc(k), enc(v)]).sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv)).map(([k, v]) => `${k}=${v}`).join("&");
  const canonical = `${method}\n${rawPath.split("/").map(enc).join("/")}\n${query}\nhost:${host}\nx-amz-date:${date}\n\nhost;x-amz-date\n${hash(payload)}`;
  const signed = signature(canonical, date, "eks", as);
  const { handleS3Rest } = await import("./s3-rest");
  const r = await handleS3Rest({ method, rawPath, rawQuery, headers: { host, "x-amz-date": date, authorization: `AWS4-HMAC-SHA256 Credential=${h.credentials[as].accessKeyId}/${signed.scope}, SignedHeaders=host;x-amz-date, Signature=${tamper ? "0".repeat(64) : signed.sig}` }, body: payload ? Readable.toWeb(Readable.from([Buffer.from(payload)])) as ReadableStream<Uint8Array> : null, ip: "127.0.0.1", protocol: "http" });
  return { status: r.status, headers: r.headers, json: JSON.parse(r.body as string) };
}
function token(name: string, as: "a" | "b" = "a", issued = Date.now()) {
  const date = new Date(issued).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const scope = `${date.slice(0, 8)}/${region}/sts/aws4_request`;
  const q = new URLSearchParams({ Action: "GetCallerIdentity", Version: "2011-06-15", "X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": `${h.credentials[as].accessKeyId}/${scope}`, "X-Amz-Date": date, "X-Amz-Expires": "60", "X-Amz-SignedHeaders": "host;x-k8s-aws-id" });
  const query = [...q].map(([k,v]) => [enc(k),enc(v)]).sort(([a],[b]) => a < b ? -1 : 1).map(([k,v]) => `${k}=${v}`).join("&");
  const canonical = `GET\n/\n${query}\nhost:sts.${region}.amazonaws.com\nx-k8s-aws-id:${name}\n\nhost;x-k8s-aws-id\n${hash("")}`;
  return "k8s-aws-v1." + Buffer.from(`https://sts.${region}.amazonaws.com/?${query}&X-Amz-Signature=${signature(canonical,date,"sts",as).sig}`).toString("base64url");
}
beforeAll(async () => {
  process.env.SESSION_SECRET = "eks-test-session-secret-value";
  process.env.EKS_MAX_CLUSTERS_PER_ACCOUNT = "4";
  process.env.EKS_MAX_NODES_PER_ACCOUNT = "6";
  h = await setupRestHarness(); eks = await import("./eks-store"); tokenModule = await import("./eks-token");
  const vpc = await import("./vpc-store");
  vpc.createVpc(h.accounts.a, region, { ...defaultInput(region), mode: "vpc-and-more", name: "eks", s3Endpoint: false });
  subnetIds = vpc.listResources(h.accounts.a.id, region, "subnet").map((s) => s.id);
});
afterAll(async () => { await h?.teardown(); });
describe("EKS AWS REST and access entries", () => {
  it("creates, describes and lists AWS-shaped clusters using JSON body SigV4 without the S3 hash header", async () => {
    const created = await call("POST", "/clusters", { name: "lab", version: "1.32", roleArn: `arn:aws:iam::${h.accounts.a.accountId}:role/eks`, resourcesVpcConfig: { subnetIds, endpointPublicAccess: false, endpointPrivateAccess: true }, tags: { owner: "test" } });
    expect(created.status).toBe(200);
    expect(created.json.cluster).toMatchObject({ name: "lab", status: "CREATING", tags: { owner: "test" } });
    expect((await call("GET", "/clusters/lab")).json.cluster).toMatchObject({ status: "ACTIVE", certificateAuthority: { data: "Q0E=" }, resourcesVpcConfig: { endpointPrivateAccess: true, endpointPublicAccess: false } });
    expect((await call("GET", "/clusters")).json.clusters).toEqual(["lab"]);
    expect((await call("GET", "/clusters/lab", undefined, "b")).status).toBe(404);
    expect((await call("GET", "/clusters", undefined, "a", true)).status).toBe(403);
  });
  it("supports node groups, partial scaling, updates, add-ons and encoded ARN tagging", async () => {
    const created = await call("POST", "/clusters/lab/node-groups", { nodegroupName: "workers", nodeRole: `arn:aws:iam::${h.accounts.a.accountId}:role/node`, instanceTypes: ["t3.small"], subnets: subnetIds, scalingConfig: { minSize: 0, maxSize: 3, desiredSize: 1 } });
    expect(created.status).toBe(200);
    expect((await call("GET", "/clusters/lab/node-groups/workers")).json.nodegroup.status).toBe("ACTIVE");
    const scaled = await call("POST", "/clusters/lab/node-groups/workers/update-config", { scalingConfig: { desiredSize: 2 } });
    expect(scaled.status).toBe(200); expect(scaled.json.update.id).toBeTruthy();
    expect((await call("GET", `/clusters/lab/updates/${scaled.json.update.id}?nodegroupName=workers`)).json.update.status).toBe("Successful");
    expect((await call("GET", "/clusters/lab/updates")).json.updateIds).toContain(scaled.json.update.id);
    const cluster = (await call("GET", "/clusters/lab")).json.cluster;
    expect((await eks.describeCluster(h.accounts.a, region, "lab", { publicHost: "different-host.invalid" })).cluster.privateEndpoint).toContain("rivaneks-");
    expect((await call("POST", `/tags/${enc(cluster.arn)}`, { tags: { cli: "works" } })).status).toBe(200);
    expect((await call("GET", `/tags/${enc(cluster.arn)}`)).json.tags.cli).toBe("works");
    await call("DELETE", `/tags/${enc(cluster.arn)}?tagKeys=cli`);
    expect((await call("GET", `/tags/${enc(cluster.arn)}`)).json.tags.cli).toBeUndefined();
    expect((await call("GET", "/addons/supported-versions?addonName=coredns&kubernetesVersion=1.32")).json.addons[0].addonVersions[0].compatibilities[0].clusterVersion).toBe("1.32");
    expect((await call("POST", "/clusters/lab/addons", { addonName: "metrics-server", tags: { via: "api" } })).status).toBe(200);
    expect((await call("GET", "/clusters/lab/addons/metrics-server")).json.addon.tags).toEqual({ via: "api" });
    expect((await call("DELETE", "/clusters/lab/addons/metrics-server")).status).toBe(200);
    expect((await call("DELETE", "/clusters/lab")).status).toBe(409);
    expect((await call("POST", "/clusters/lab/updates", { version: "1.33" })).json.update.type).toBe("VersionUpdate");
    await call("GET", "/clusters/lab");
    expect((await call("POST", "/clusters/lab/update-config", { resourcesVpcConfig: { endpointPublicAccess: true } } )).json.update.type).toBe("EndpointAccessUpdate");
    const publicCluster = (await eks.describeCluster(h.accounts.a, region, "lab", { publicHost: "different-host.invalid" })).cluster;
    expect(publicCluster.endpoint).toBe("https://eks.rivan.internal:21000");
  });
  it("maps access policies to isolated Kubernetes groups and removes grants on disassociation", async () => {
    await call("GET", "/clusters/lab");
    expect((await call("GET", "/clusters/lab/access-entries")).json.accessEntries).toEqual([`arn:aws:iam::${h.accounts.a.accountId}:root`]);
    const principal = `arn:aws:iam::${h.accounts.a.accountId}:user/viewer`, path = `/clusters/lab/access-entries/${enc(principal)}`;
    expect((await call("POST", "/clusters/lab/access-entries", { principalArn: principal })).status).toBe(200);
    expect((await call("GET", path)).json.accessEntry.principalArn).toBe(principal);
    const policies = (await call("GET", "/access-policies")).json.accessPolicies;
    const policyArn = policies.find((p: { name: string }) => p.name === "AmazonEKSViewPolicy").arn;
    expect((await call("POST", `${path}/access-policies`, { policyArn, accessScope: { type: "namespace", namespaces: ["demo"] } })).status).toBe(200);
    expect((await call("GET", `${path}/access-policies`)).json.associatedAccessPolicies[0].accessScope.namespaces).toEqual(["demo"]);
    const bindings = eks.accessBindings(eks.describeAccessEntry(h.accounts.a, region, "lab", principal));
    expect(bindings).toMatchObject([{ namespace: "demo", role: "view" }]);
    await call("DELETE", `${path}/access-policies/${enc(policyArn)}`);
    expect(eks.accessBindings(eks.describeAccessEntry(h.accounts.a, region, "lab", principal))).toEqual([]);
    await call("DELETE", path);
    expect((await call("GET", path)).status).toBe(404);
  });
  it("verifies presigned STS tokens, rejects replay across clusters/accounts and respects key deactivation", async () => {
    const c = (await eks.describeCluster(h.accounts.a, region, "lab", { publicHost: "localhost" })).cluster;
    const good = token("lab");
    expect(tokenModule.reviewEksToken(c.id, good).review.status.authenticated).toBe(true);
    expect(tokenModule.reviewEksToken(c.id, good).bindings[0].role).toBe("cluster-admin");
    expect(tokenModule.reviewEksToken(c.id, token("lab", "a", Date.now() - 13 * 60000)).review.status.authenticated).toBe(true);
    for (const bad of [token("other"), token("lab", "b"), token("lab", "a", Date.now() - 16 * 60000), token("lab", "a", Date.now() + 120000), "k8s-aws-v1." + Buffer.from("https://169.254.169.254/").toString("base64url"), good.slice(0,-4) + "AAAA"])
      expect(tokenModule.reviewEksToken(c.id, bad).review.status.authenticated).toBe(false);
    h.db.prepare("UPDATE access_keys SET status = 'Inactive' WHERE access_key_id = ?").run(h.credentials.a.accessKeyId);
    expect(tokenModule.reviewEksToken(c.id, good).review.status.authenticated).toBe(false);
    h.db.prepare("UPDATE access_keys SET status = 'Active' WHERE access_key_id = ?").run(h.credentials.a.accessKeyId);
  });
  it("honors disabled bootstrap and never recreates a removed creator grant", async () => {
    const created = await call("POST", "/clusters", { name: "locked", resourcesVpcConfig: { subnetIds }, accessConfig: { authenticationMode: "API", bootstrapClusterCreatorAdminPermissions: false } });
    expect(created.status).toBe(200);
    await call("GET", "/clusters/locked");
    expect(eks.listAccessEntries(h.accounts.a, region, "locked")).toEqual([]);
    const c = (await eks.describeCluster(h.accounts.a, region, "locked", { publicHost: "localhost" })).cluster;
    expect(tokenModule.reviewEksToken(c.id, token("locked")).review.status.authenticated).toBe(false);
    const root = `arn:aws:iam::${h.accounts.a.accountId}:root`;
    await eks.createAccessEntry(h.accounts.a, region, "locked", { principalArn: root });
    await eks.deleteAccessEntry(h.accounts.a, region, "locked", root);
    expect(eks.listAccessEntries(h.accounts.a, region, "locked")).toEqual([]);
    expect((await call("GET", "/clusters?maxResults=1")).json.nextToken).toBeTruthy();
    expect((await call("GET", "/clusters?nextToken=bad!")).status).toBe(400);
    expect((await call("POST", "/clusters", { name: "locked", resourcesVpcConfig: { subnetIds } })).headers?.["x-amzn-ErrorType"]).toBe("ResourceInUseException");
  });
  it("validates webhook JWT audience and cluster binding", async () => {
    const { SignJWT } = await import("jose");
    process.env.SESSION_SECRET = "eks-test-session-secret-value";
    const jwt = await new SignJWT({ clusterId: "c1234" }).setProtectedHeader({ alg: "HS256" }).setIssuer("rivan-eks-agent").setSubject("rivan-eks-agent").setAudience("eks-token-review").setIssuedAt().setExpirationTime("60s").sign(new TextEncoder().encode(process.env.SESSION_SECRET));
    expect(await tokenModule.verifyWebhookCaller(new Request("http://test", { headers: { authorization: `Bearer ${jwt}` } }))).toBe("c1234");
    await expect(tokenModule.verifyWebhookCaller(new Request("http://test"))).rejects.toThrow();
  });
  it.skipIf(process.env.EKS_AWSCLI_TEST !== "1")("works with real boto3 and awscli update-kubeconfig/get-token", async () => {
    const { handleS3Rest } = await import("./s3-rest");
    const server = createServer(async (req, res) => {
      const url = new URL(req.url!, "http://local");
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k,v]) => [k, Array.isArray(v) ? v.join(",") : v ?? ""]));
      const result = await handleS3Rest({ method: req.method!, rawPath: url.pathname, rawQuery: url.search.slice(1), headers, body: Readable.toWeb(req) as ReadableStream<Uint8Array>, protocol: "http", ip: "127.0.0.1" });
      res.writeHead(result.status, result.headers); res.end(result.body as string);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const address = server.address() as { port: number };
    try {
      const result = await promisify(execFile)("python", [join(process.cwd(), "lib/test/eks-aws-client.py"), String(address.port), JSON.stringify({ ...h.credentials.a, subnetIds, clusterId: (await eks.describeCluster(h.accounts.a,region,"lab",{publicHost:"localhost"})).cluster.id }), join(h.directory,"config")], { env: { ...process.env, NO_PROXY: "", no_proxy: "", HTTP_PROXY: `http://127.0.0.1:${address.port}`, HTTPS_PROXY: "", AWS_EC2_METADATA_DISABLED: "true" }, timeout: 60000 });
      expect(result.stdout).toContain("AWS_CLIENT_OK");
      const awsToken = JSON.parse(result.stdout.split("TOKEN_REVIEW_INPUT=")[1].split("\n")[0]);
      const c = (await eks.describeCluster(h.accounts.a,region,"lab",{publicHost:"localhost"})).cluster;
      expect(tokenModule.reviewEksToken(c.id, awsToken).review.status.authenticated).toBe(true);
    } finally { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); }
  }, 90000);
});
