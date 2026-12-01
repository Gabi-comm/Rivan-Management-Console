import "server-only";
import { createHash, randomUUID } from "node:crypto";
import * as store from "./eks-store";
import { EKS_ADDONS, EKS_VERSIONS, addonVersion } from "./eks-catalog";
import { EKS_ACCESS_POLICIES } from "./eks-types";
import type { EksCluster, EksNodeGroup, EksAddon, EksUpdate, EksAccessEntry, EksAssociatedAccessPolicy, EksAccessScope, EksScaling, EksCreateAccessEntryInput } from "./eks-types";
import type { RestRequest } from "./s3-rest";
import type { RestResult } from "./s3-rest-types";
import { verifySigV4, readSmallBody, S3RestError } from "./s3-sigv4";
import { markAccessKeyUsed } from "./access-keys";
import { authorizeIam, deniedMessage, markPrincipalUsed, principalOf } from "./iam-auth";
import { ensureServiceLinkedRole } from "./iam-store";
import { getResource } from "./vpc-store";

export function isEksHost(host: string) {
  return /^(eks\.rivan\.internal|eks\.[a-z0-9-]+\.amazonaws\.com)(:\d+)?$/i.test(host);
}
const tags = (items: { key: string; value: string }[]) => Object.fromEntries(items.map((t) => [t.key, t.value]));
const inputTags = (value?: Record<string, string>) => Object.entries(value ?? {}).map(([key, value]) => ({ key, value }));
export const awsCluster = (c: EksCluster) => ({ name: c.name, arn: c.arn, createdAt: c.createdAt / 1000, version: c.version, endpoint: c.endpoint,
  roleArn: c.roleArn, status: c.status, platformVersion: c.platformVersion,
  certificateAuthority: c.certificateAuthority ? { data: c.certificateAuthority } : undefined,
  resourcesVpcConfig: { vpcId: c.vpcId, subnetIds: c.subnetIds, securityGroupIds: c.securityGroupIds,
    endpointPublicAccess: c.endpointAccess !== "private", endpointPrivateAccess: c.endpointAccess !== "public", publicAccessCidrs: ["0.0.0.0/0"] },
  kubernetesNetworkConfig: { serviceIpv4Cidr: "10.43.0.0/16", ipFamily: "ipv4" },
  accessConfig: c.accessConfig, tags: tags(c.tags), health: { issues: c.failureMessage ? [{ code: "InternalFailure", message: c.failureMessage }] : [] } });
const awsGroup = (g: EksNodeGroup) => ({ nodegroupName: g.name, nodegroupArn: g.arn, clusterName: g.clusterName, version: g.version,
  createdAt: g.createdAt / 1000, modifiedAt: g.createdAt / 1000, status: g.status, capacityType: "ON_DEMAND", instanceTypes: [g.instanceType],
  subnets: g.subnetIds, nodeRole: g.nodeRole, scalingConfig: g.scaling, tags: tags(g.tags), health: { issues: [] }, resources: { autoScalingGroups: [] } });
const awsAddon = (a: EksAddon, c: EksCluster) => ({ addonName: a.name, addonVersion: a.version, status: a.status,
  addonArn: `${c.arn.replace(":cluster/", ":addon/")}/${a.name}/${c.id}`, clusterName: c.name, createdAt: a.createdAt / 1000, modifiedAt: a.createdAt / 1000, health: { issues: [] }, tags: tags(a.tags ?? []) });
const awsUpdate = (u: EksUpdate | null) => u ? ({ id: u.id, status: u.status, type: u.type === "EndpointAccessUpdate" ? "EndpointAccessUpdate" : u.type,
  createdAt: u.createdAt / 1000, params: [], errors: u.errorMessage ? [{ errorCode: "InternalFailure", errorMessage: u.errorMessage, resourceIds: [] }] : [] }) : undefined;
const awsPolicy = (p: EksAssociatedAccessPolicy) => ({ ...p, associatedAt: p.associatedAt / 1000, modifiedAt: p.modifiedAt / 1000 });
const awsEntry = (e: EksAccessEntry) => ({ ...e, associatedAccessPolicies: undefined, createdAt: e.createdAt / 1000, modifiedAt: e.modifiedAt / 1000 });
type Input = { name?: string; version?: string; roleArn?: string; tags?: Record<string, string>; resourcesVpcConfig?: { subnetIds?: string[]; securityGroupIds?: string[]; endpointPublicAccess?: boolean; endpointPrivateAccess?: boolean; publicAccessCidrs?: string[] };
  accessConfig?: NonNullable<EksCluster["accessConfig"]>; nodegroupName?: string; nodeRole?: string; instanceTypes?: string[]; subnets?: string[]; scalingConfig?: Partial<EksScaling>;
  addonName?: string; addonVersion?: string; principalArn?: string; policyArn?: string; accessScope?: EksAccessScope } & Partial<Omit<EksCreateAccessEntryInput, "tags">>;
const invalid = (message: string): never => { throw new store.EksError("InvalidParameterException", message); };
function endpoint(v: NonNullable<Input["resourcesVpcConfig"]>, current: EksCluster["endpointAccess"] = "public") {
  if ([v.endpointPublicAccess, v.endpointPrivateAccess].some((x) => x !== undefined && typeof x !== "boolean")) invalid("Endpoint access settings must be booleans.");
  const pub = v.endpointPublicAccess ?? current !== "private", priv = v.endpointPrivateAccess ?? current !== "public";
  if (!pub && !priv) invalid("At least one endpoint access mode must be enabled.");
  if (v.publicAccessCidrs && JSON.stringify(v.publicAccessCidrs) !== '["0.0.0.0/0"]') invalid("Custom publicAccessCidrs are not supported by this lab.");
  return pub ? priv ? "public-and-private" as const : "public" as const : "private" as const;
}
function page<T>(items: T[], query: URLSearchParams, field: string) {
  const max = query.has("maxResults") ? Number(query.get("maxResults")) : 100;
  const token = query.get("nextToken");
  const offset = token ? Number(Buffer.from(token, "base64url").toString()) : 0;
  if (!Number.isInteger(max) || max < 1 || max > 100 || !Number.isSafeInteger(offset) || offset < 0 || token && Buffer.from(String(offset)).toString("base64url") !== token) invalid("Invalid pagination parameters.");
  return { [field]: items.slice(offset, offset + max), ...(offset + max < items.length ? { nextToken: Buffer.from(String(offset + max)).toString("base64url") } : {}) };
}
/** EKS REST path -> [IAM action, resource ARN] (AWS service authorization reference). */
export function eksAction(method: string, parts: string[], base: string): [string, string] {
  const [root, name, sub, arg, extra] = parts;
  const read = method === "GET";
  if (root === "access-policies") return ["eks:ListAccessPolicies", "*"];
  if (root === "addons") return ["eks:DescribeAddonVersions", "*"];
  if (root === "tags") return [read ? "eks:ListTagsForResource" : method === "POST" ? "eks:TagResource" : "eks:UntagResource", name?.startsWith("arn:") ? name : "*"];
  if (root !== "clusters" || !name) return [read ? "eks:ListClusters" : "eks:CreateCluster", read ? "*" : `${base}:cluster/*`];
  const cluster = `${base}:cluster/${name}`;
  if (!sub) return [read ? "eks:DescribeCluster" : "eks:DeleteCluster", cluster];
  if (sub === "updates") return [read ? (arg ? "eks:DescribeUpdate" : "eks:ListUpdates") : "eks:UpdateClusterVersion", cluster];
  if (sub === "update-config") return ["eks:UpdateClusterConfig", cluster];
  if (sub === "node-groups") {
    if (!arg) return [read ? "eks:ListNodegroups" : "eks:CreateNodegroup", cluster];
    const ng = `${base}:nodegroup/${name}/${arg}/*`;
    if (extra === "update-config") return ["eks:UpdateNodegroupConfig", ng];
    return [read ? "eks:DescribeNodegroup" : "eks:DeleteNodegroup", ng];
  }
  if (sub === "addons") {
    if (!arg) return [read ? "eks:ListAddons" : "eks:CreateAddon", cluster];
    return [read ? "eks:DescribeAddon" : "eks:DeleteAddon", `${base}:addon/${name}/${arg}/*`];
  }
  if (sub === "access-entries") {
    if (!arg) return [read ? "eks:ListAccessEntries" : "eks:CreateAccessEntry", cluster];
    const entry = `${base}:access-entry/${name}/*`;
    if (extra === "access-policies") return [read ? "eks:ListAssociatedAccessPolicies" : method === "POST" ? "eks:AssociateAccessPolicy" : "eks:DisassociateAccessPolicy", entry];
    return [read ? "eks:DescribeAccessEntry" : "eks:DeleteAccessEntry", entry];
  }
  return ["eks:DescribeCluster", cluster];
}

export async function handleEksRest(req: RestRequest, now = Date.now()): Promise<RestResult> {
  const requestId = randomUUID();
  const json = (value: unknown, status = 200, extra: Record<string, string> = {}): RestResult => ({ status, headers: { "Content-Type": "application/json", "x-amzn-RequestId": requestId, "Cache-Control": "no-store", ...extra }, body: JSON.stringify(value) });
  try {
    const bytes = await readSmallBody(req.body, 1024 * 1024);
    const hash = createHash("sha256").update(bytes).digest("hex");
    const auth = verifySigV4(req, now, undefined, "eks", hash);
    if (auth.kind !== "signed" || auth.presigned) throw new S3RestError("AccessDeniedException", "EKS requires signed Authorization credentials.", 403);
    if (auth.payload.type !== "sha256" || auth.payload.hash !== hash) throw new S3RestError("SignatureDoesNotMatch", "Invalid payload hash.", 403);
    const hostRegion = /^eks\.([a-z0-9-]+)\.amazonaws\.com/.exec(req.headers.host ?? "")?.[1];
    if (hostRegion && hostRegion !== auth.region) invalid("Signing region does not match endpoint.");
    markAccessKeyUsed(auth.key.accessKeyId, "eks", auth.region, now);
    const account = { id: auth.key.accountUuid, accountId: auth.key.accountId }, region = auth.region;
    const view = { publicHost: process.env.EKS_PUBLIC_HOST || process.env.RDS_PUBLIC_HOST || (req.headers.host ?? "localhost").replace(/:\d+$/, "") };
    const b = (bytes.length ? JSON.parse(bytes.toString()) : {}) as Input;
    if (!b || typeof b !== "object" || Array.isArray(b)) invalid("Expected a JSON object.");
    const q = new URLSearchParams(req.rawQuery), parts = req.rawPath.split("/").filter(Boolean).map(decodeURIComponent);
    const [root, name, sub, arg, extra, policy] = parts, method = req.method;
    const caller = principalOf(auth.key);
    markPrincipalUsed(caller, region);
    const allow = (action: string, resource: string) => {
      const decision = authorizeIam(caller, action, resource, { ip: req.ip, secure: req.protocol === "https", region, userAgent: req.headers["user-agent"] });
      if (decision !== "allowed") throw new S3RestError("AccessDeniedException", deniedMessage(caller, action, resource, decision), 403);
    };
    const [action, resource] = eksAction(method, parts, `arn:aws:eks:${region}:${account.accountId}`);
    allow(action, resource);
    if (root === "clusters" && !name && method === "POST") {
      for (const roleArn of [b.roleArn].filter((r): r is string => typeof r === "string" && !!r)) allow("iam:PassRole", roleArn);
      ensureServiceLinkedRole(account, "eks");
    }
    if (sub === "node-groups" && !arg && method === "POST" && typeof b.nodeRole === "string" && b.nodeRole) allow("iam:PassRole", b.nodeRole);
    if (root === "access-policies" && method === "GET" && parts.length === 1) return json(page(EKS_ACCESS_POLICIES, q, "accessPolicies"));
    if (root === "addons" && name === "supported-versions" && "GET" === method && parts.length === 2) return json({ addons: EKS_ADDONS.filter((a) => !q.has("addonName") || q.get("addonName") === a.name).map((a) => ({ addonName: a.name, type: "networking", publisher: "rivan", owner: "rivan", addonVersions: EKS_VERSIONS.filter((v) => !q.has("kubernetesVersion") || q.get("kubernetesVersion") === v.version).map((v) => ({ addonVersion: addonVersion(a.name, v.version), architecture: ["amd64", "arm64"], compatibilities: [{ clusterVersion: v.version, platformVersions: ["*"], defaultVersion: true }], requiresConfiguration: false, requiresIamPermissions: false })) })) });
    if (root === "tags" && name && parts.length === 2) {
      if (method === "GET") return json({ tags: store.resourceTags(account, region, name) });
      if (method === "POST" || method === "DELETE") {
        await store.tagResource(account, region, name, method === "POST" ? { add: b.tags ?? {} } : { remove: q.getAll("tagKeys") });
        return json({});
      }
      throw new store.EksError("InvalidRequestException", "Unsupported tagging operation.");
    }
    if (root !== "clusters") throw new store.EksError("ResourceNotFoundException", "Unknown EKS API path.");
    if (!name) {
      if (method === "GET") return json(page((await store.listClusters(account, region, view)).map((c) => c.name).sort(), q, "clusters"));
      if (method === "POST") {
        const v = b.resourcesVpcConfig ?? {}, subnet = getResource(account.id, v.subnetIds?.[0] ?? "");
        if (!subnet || subnet.type !== "subnet") invalid("Select valid subnets.");
        if (b.accessConfig?.authenticationMode && !["API", "API_AND_CONFIG_MAP"].includes(b.accessConfig.authenticationMode)) invalid("Supported authentication modes are API and API_AND_CONFIG_MAP.");
        const c = await store.createCluster(account, region, { name: b.name ?? "", version: b.version, roleArn: b.roleArn, vpcId: subnet!.vpcId ?? "", subnetIds: v.subnetIds ?? [], securityGroupIds: v.securityGroupIds, endpointAccess: endpoint(v), tags: inputTags(b.tags), accessConfig: b.accessConfig }, view);
        return json({ cluster: awsCluster(c) });
      }
    }
    const detail = await store.describeCluster(account, region, name, view), c = detail.cluster;
    if (!sub && parts.length === 2) {
      if (method === "GET") return json({ cluster: awsCluster(c) });
      if (method === "DELETE") { await store.deleteCluster(account, region, name); return json({ cluster: awsCluster({ ...c, status: "DELETING" }) }); }
    }
    if ((sub === "updates" || sub === "update-config") && method === "POST") {
      const result = await store.updateCluster(account, region, name, sub === "updates" ? { version: b.version ?? invalid("version is required.") } : { endpointAccess: endpoint(b.resourcesVpcConfig ?? {}, c.endpointAccess) }, view);
      if (!result.update) invalid("The requested configuration is already applied.");
      return json({ update: awsUpdate(result.update) });
    }
    if (sub === "updates" && method === "GET") {
      const updates = detail.updates.filter((u) => !q.has("nodegroupName") || u.nodegroupName === q.get("nodegroupName"));
      if (!arg) return json(page(updates.map((u) => u.id), q, "updateIds"));
      const update = updates.find((u) => u.id === arg);
      if (!update) throw new store.EksError("ResourceNotFoundException", "Update not found.");
      return json({ update: awsUpdate(update) });
    }
    if (sub === "node-groups") {
      if (!arg && method === "GET") return json(page((await store.listNodeGroups(account, region, name)).map((g) => g.name).sort(), q, "nodegroups"));
      if (!arg && method === "POST") {
        if ((b.instanceTypes?.length ?? 1) !== 1) invalid("Exactly one instance type is supported.");
        const result = await store.createNodeGroup(account, region, name, { name: b.nodegroupName ?? "", nodeRole: b.nodeRole, instanceType: b.instanceTypes?.[0] ?? "t3.medium", subnetIds: b.subnets, scaling: { minSize: 1, maxSize: 2, desiredSize: 2, ...b.scalingConfig }, tags: inputTags(b.tags) });
        return json({ nodegroup: awsGroup(result.nodeGroup) });
      }
      const g = await store.describeNodeGroup(account, region, name, arg);
      if (!extra && method === "GET") return json({ nodegroup: awsGroup(g) });
      if (!extra && method === "DELETE") { await store.deleteNodeGroup(account, region, name, arg); return json({ nodegroup: awsGroup({ ...g, status: "DELETING" }) }); }
      if (extra === "update-config" && method === "POST") {
        const result = await store.updateNodeGroup(account, region, name, arg, { scaling: { ...g.scaling, ...b.scalingConfig } });
        if (!result.updates[0]) invalid("The requested scaling configuration is already applied.");
        return json({ update: awsUpdate(result.updates[0]) });
      }
    }
    if (sub === "addons") {
      if (!arg && method === "GET") return json(page((await store.listAddons(account, region, name)).addons.map((a) => a.name), q, "addons"));
      if (!arg && method === "POST") {
        const addon = b.addonName ?? "";
        if (b.addonVersion && b.addonVersion !== addonVersion(addon as EksAddon["name"], c.version)) invalid("Unsupported add-on version.");
        const result = await store.installAddon(account, region, name, addon);
        const created = awsAddon(result.addons.find((a) => a.name === addon)!, c);
        if (b.tags) await store.tagResource(account, region, created.addonArn, { add: b.tags });
        return json({ addon: { ...created, tags: b.tags ?? {} } });
      }
      const addon = (await store.listAddons(account, region, name)).addons.find((a) => a.name === arg);
      if (!addon) throw new store.EksError("ResourceNotFoundException", "Add-on not found.");
      if (method === "GET") return json({ addon: awsAddon(addon, c) });
      if (method === "DELETE") { await store.removeAddon(account, region, name, arg); return json({ addon: { ...awsAddon(addon, c), status: "DELETING" } }); }
    }
    if (sub === "access-entries") {
      if (!arg && method === "GET") return json(page(store.listAccessEntries(account, region, name).map((e) => e.principalArn).sort(), q, "accessEntries"));
      if (!arg && method === "POST") return json({ accessEntry: awsEntry(await store.createAccessEntry(account, region, name, { ...b, principalArn: b.principalArn ?? "" })) });
      const entry = store.describeAccessEntry(account, region, name, arg);
      if (!extra && method === "GET") return json({ accessEntry: awsEntry(entry) });
      if (!extra && method === "DELETE") { await store.deleteAccessEntry(account, region, name, arg); return json({}); }
      if (extra === "access-policies") {
        if (method === "GET") return json({ clusterName: name, principalArn: arg, ...page(entry.associatedAccessPolicies.map(awsPolicy), q, "associatedAccessPolicies") });
        if (method === "POST") return json({ clusterName: name, principalArn: arg, associatedAccessPolicy: awsPolicy((await store.associateAccessPolicy(account, region, name, arg, b.policyArn ?? "", b.accessScope ?? invalid("accessScope is required.")))!) });
        if (method === "DELETE" && policy) { await store.associateAccessPolicy(account, region, name, arg, policy, null); return json({}); }
      }
    }
    throw new store.EksError("ResourceNotFoundException", "Unknown EKS API operation.");
  } catch (raw) {
    const e = store.agentToEks(raw);
    if (e instanceof store.EksError || e instanceof S3RestError) {
      const authCodes: Record<string, string> = { InvalidAccessKeyId: "UnrecognizedClientException", SignatureDoesNotMatch: "InvalidSignatureException", AuthorizationHeaderMalformed: "InvalidSignatureException", RequestTimeTooSkewed: "InvalidSignatureException" };
      const duplicate = e instanceof store.EksError && e.errors?.name && /already exists/.test(e.message);
      const code = duplicate ? "ResourceInUseException" : authCodes[e.code] ?? e.code;
      return json({ message: e.message }, duplicate ? 409 : e.code === "ResourceLimitExceededException" ? 400 : e.status, { "x-amzn-ErrorType": code });
    }
    if (e instanceof SyntaxError || e instanceof URIError || e instanceof TypeError) return json({ message: "Invalid request." }, 400, { "x-amzn-ErrorType": "InvalidParameterException" });
    console.error("EKS REST request failed", e);
    return json({ message: "Internal EKS error." }, 500, { "x-amzn-ErrorType": "ServerException" });
  }
}
