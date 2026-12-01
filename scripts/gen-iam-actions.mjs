// Generates lib/iam-catalog/*.json from @cloud-copilot/iam-data (dev dependency, MIT).
// Run: node scripts/gen-iam-actions.mjs
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const SRC = path.resolve("node_modules/@cloud-copilot/iam-data/data");
const OUT = path.resolve("lib/iam-catalog");
const LEVELS = ["List", "Read", "Write", "Permissions management", "Tagging"];
const read = (p) => JSON.parse(fs.readFileSync(path.join(SRC, p), "utf8"));

const names = read("serviceNames.json");
const services = [];
const catalog = {};
for (const prefix of Object.keys(names).sort()) {
  const file = `actions/${prefix}.json`;
  if (!fs.existsSync(path.join(SRC, file))) continue;
  const actions = Object.values(read(file)).map((a) => ({
    n: a.name,
    l: Math.max(0, LEVELS.indexOf(a.accessLevel)),
    d: a.description ?? "",
    r: (a.resourceTypes ?? []).filter((r) => r.name).map((r) => (r.required ? r.name : `${r.name}?`)),
    c: a.conditionKeys ?? [],
  }));
  const rt = fs.existsSync(path.join(SRC, `resourceTypes/${prefix}.json`)) ? read(`resourceTypes/${prefix}.json`) : {};
  const ck = fs.existsSync(path.join(SRC, `conditionKeys/${prefix}.json`)) ? read(`conditionKeys/${prefix}.json`) : {};
  catalog[prefix] = {
    name: names[prefix],
    actions: actions.sort((a, b) => a.n.localeCompare(b.n)),
    resources: Object.fromEntries(Object.values(rt).map((r) => [r.key, r.arn])),
    conditions: Object.values(ck).map((c) => ({ k: c.key, t: c.type, d: c.description ?? "" })),
  };
  services.push({ prefix, name: names[prefix], count: actions.length });
}
// Global condition keys (not service-specific, so not in the data package).
const GLOBAL = [
  ["aws:CurrentTime", "Date", "Filters access by the date and time of the request"],
  ["aws:EpochTime", "Date", "Filters access by the date and time of the request in epoch seconds"],
  ["aws:MultiFactorAuthPresent", "Bool", "Filters access by whether MFA was used to validate the temporary security credentials that made the request"],
  ["aws:MultiFactorAuthAge", "Numeric", "Filters access by how many seconds ago the requester was MFA authenticated"],
  ["aws:PrincipalAccount", "String", "Filters access by the account to which the requesting principal belongs"],
  ["aws:PrincipalArn", "ARN", "Filters access by the ARN of the principal that made the request"],
  ["aws:PrincipalTag/${TagKey}", "String", "Filters access by the tag attached to the principal making the request"],
  ["aws:PrincipalType", "String", "Filters access by the type of principal making the request"],
  ["aws:RequestedRegion", "String", "Filters access by the Region that was called in the request"],
  ["aws:ResourceAccount", "String", "Filters access by the account ID of the resource owner"],
  ["aws:SecureTransport", "Bool", "Filters access by whether the request was sent using TLS"],
  ["aws:SourceIp", "IPAddress", "Filters access by the requester's IP address"],
  ["aws:SourceVpc", "String", "Filters access by the VPC the request came from"],
  ["aws:SourceVpce", "String", "Filters access by the VPC endpoint the request came through"],
  ["aws:UserAgent", "String", "Filters access by the requester's client application"],
  ["aws:userid", "String", "Filters access by the requester's principal identifier"],
  ["aws:username", "String", "Filters access by the requester's user name"],
  ["aws:ViaAWSService", "Bool", "Filters access by whether a service made the request on your behalf"],
  ["aws:CalledVia", "String", "Filters access by the services that made the request on your behalf"],
];
const global = Object.fromEntries(GLOBAL.map(([key, type, description]) => [key, { key, type, description }]));
fs.mkdirSync(OUT, { recursive: true });
const body = JSON.stringify({ services, catalog, globalConditions: Object.values(global).map((c) => ({ k: c.key, t: c.type, d: c.description ?? "" })) });
fs.writeFileSync(path.join(OUT, "catalog.json.gz"), zlib.gzipSync(body, { level: 9 }));
console.log(`${services.length} services, ${services.reduce((s, x) => s + x.count, 0)} actions, ${(body.length / 1e6).toFixed(1)} MB raw`);
