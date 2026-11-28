import "server-only";
import { randomBytes } from "node:crypto";
import { promises as dnsPromises } from "node:dns";
import { addNotification } from "./console-data";
import { formatCidr, ipToNumber, isNetworkAddress, overlaps, parseCidr } from "./cidr";
import { db } from "./db";
import { settle } from "./ec2-settle";
import { Ec2InputError, associateAddress, disassociateAddress } from "./ec2-store";
import {
  MANAGED_DOMAIN_LISTS, NETWORK_SPECS, NETWORK_TYPES, RIVAN_SERVICES, RULE_PROTOCOLS, domainMatches, isGatewayEndpoint, managedListId,
  type DnsRule, type FieldDef, type NetworkType, type Option, type Options, type Rule, type TypeSpec, type Values,
} from "./network-specs";
import { hourlyRate } from "./pricing";
import { parseParameters } from "./rds";
import { RDS_EVENT_CATEGORIES } from "./rds-catalog";
import type { VpcType } from "./vpc-catalog";
import { VpcInputError, getResource, listResources, type VpcResource } from "./vpc-store";

/**
 * Create, edit and delete for every resource on the VPC networking list pages
 * (see lib/network-specs.ts for the fields and actions of each type).
 */

type Account = { id: string; accountId: string };
type Errors = Record<string, string>;

// ---------------- Low-level helpers ----------------

const hex = (n: number) => randomBytes(Math.ceil(n / 2)).toString("hex").slice(0, n);
const newId = (spec: TypeSpec) => `${spec.prefix}-${hex(17)}`;
const randomPublicIp = () =>
  `13.${200 + Math.floor(Math.random() * 50)}.${Math.floor(Math.random() * 255)}.${1 + Math.floor(Math.random() * 254)}`;
const list = (region: string, accountUuid: string, type: string) => listResources(accountUuid, region, type as VpcType);

type Insert = { id: string; type: string; name: string; vpcId: string | null; state: string; data: object };

function insert(accountUuid: string, region: string, r: Insert) {
  db.prepare(
    "INSERT INTO vpc_resources (id, account_id, region, type, name, vpc_id, state, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(r.id, accountUuid, region, r.type, r.name, r.vpcId, r.state, JSON.stringify(r.data), Date.now());
}

function save(accountUuid: string, r: VpcResource) {
  db.prepare("UPDATE vpc_resources SET name = ?, vpc_id = ?, state = ?, data = ? WHERE id = ? AND account_id = ?").run(
    r.name, r.vpcId, r.state, JSON.stringify(r.data), r.id, accountUuid,
  );
}

function meter(accountUuid: string, id: string, type: string, name: string, region: string, rate: number) {
  db.prepare(
    `INSERT INTO resources (id, account_id, service, type, name, region, status, hourly_rate, started_at)
     VALUES (?, ?, 'Virtual Private Cloud', ?, ?, ?, 'running', ?, ?)`,
  ).run(id, accountUuid, type, name || id, region, rate, Date.now());
}

function stopMeter(accountUuid: string, id: string) {
  db.prepare("UPDATE resources SET stopped_at = ?, status = 'deleted' WHERE account_id = ? AND id = ? AND stopped_at IS NULL").run(
    Date.now(), accountUuid, id,
  );
}

function transaction<T>(fn: () => T): T {
  db.exec("BEGIN");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

const TYPE_LABEL: Record<string, string> = {
  vpc: "VPC", subnet: "Subnet", "route-table": "Route table", "rds-instance": "DB instance",
  ...Object.fromEntries(NETWORK_TYPES.map((t) => [t, NETWORK_SPECS[t].noun.replace(/^./, (c) => c.toUpperCase())])),
};
const label = (r: VpcResource) => r.name || r.id;

/** Other resources whose settings mention `id` (routes, rules, associations…). */
function referencedBy(accountUuid: string, id: string, ignoreTypes: string[] = []): VpcResource[] {
  return (
    db.prepare("SELECT id FROM vpc_resources WHERE account_id = ? AND id != ? AND data LIKE ?").all(accountUuid, id, `%"${id}"%`) as {
      id: string;
    }[]
  )
    .map((r) => getResource(accountUuid, r.id)!)
    .filter((r) => r && !ignoreTypes.includes(r.type));
}

function assertUnused(accountUuid: string, r: VpcResource, ignoreTypes: string[] = []) {
  settle(accountUuid);
  const instance = db.prepare(`SELECT id FROM ec2_resources
    WHERE account_id = ? AND type = 'instance' AND state != 'terminated'
    AND (vpc_id = ? OR json_extract(data, '$.subnetId') = ?
      OR EXISTS (SELECT 1 FROM json_each(ec2_resources.data, '$.securityGroupIds') WHERE value = ?)) LIMIT 1`)
    .get(accountUuid, r.id, r.id, r.id) as { id: string } | undefined;
  if (instance) throw new VpcInputError({ op: `Instance ${instance.id} still uses this ${TYPE_LABEL[r.type]?.toLowerCase() ?? "resource"}. Remove the dependency first.` });
  const users = referencedBy(accountUuid, r.id, ignoreTypes);
  if (users.length) {
    const u = users[0];
    throw new VpcInputError({
      op: `${TYPE_LABEL[u.type] ?? u.type} ${label(u)} still uses this ${NETWORK_SPECS[r.type as NetworkType]?.noun ?? "resource"}. Remove it there first.`,
    });
  }
}

// ---------------- Picker options (shared by pages and validation) ----------------

export function buildOptions(account: Account, region: string): Options {
  const named = (r: VpcResource, extra = "") => `${r.id}${r.name ? ` | ${r.name}` : ""}${extra}`;
  const vpcs = list(region, account.id, "vpc");
  return {
    region,
    accountId: account.accountId,
    vpcs: vpcs.map((v) => ({ id: v.id, label: named(v, ` (${String(v.data.cidr)})`), vpcId: v.id })),
    subnets: list(region, account.id, "subnet").map((s) => ({
      id: s.id, label: named(s, ` (${String(s.data.az)}, ${String(s.data.cidr)})`), vpcId: s.vpcId,
    })),
    securityGroups: list(region, account.id, "sg").map((g) => ({
      id: g.id, label: `${g.id} | ${String(g.data.groupName ?? g.name)}`, vpcId: g.vpcId,
    })),
    routeTables: list(region, account.id, "route-table").map((t) => ({
      id: t.id, label: named(t, t.data.main ? " (main)" : ""), vpcId: t.vpcId,
    })),
    prefixLists: list(region, account.id, "prefix-list").map((p) => ({ id: p.id, label: named(p) })),
    ec2Instances: (
      db.prepare("SELECT id, name, state, vpc_id, data FROM ec2_resources WHERE account_id = ? AND region = ? AND type = 'instance' AND state NOT IN ('shutting-down', 'terminated') ORDER BY created_at DESC")
        .all(account.id, region) as { id: string; name: string; state: string; vpc_id: string | null; data: string }[]
    )
      .filter((i) => !JSON.parse(i.data).eipId)
      .map((i) => ({ id: i.id, label: `${i.id}${i.name ? ` | ${i.name}` : ""} (${i.state})`, vpcId: i.vpc_id })),
    freeEips: list(region, account.id, "eip")
      .filter((e) => !e.data.associatedWith)
      .map((e) => ({ id: e.id, label: `${e.id} (${String(e.data.publicIp)})${e.name ? ` | ${e.name}` : ""}` })),
    rivanServices: RIVAN_SERVICES.map((s) => ({
      id: `com.rivan.${region}.${s}`,
      label: `com.rivan.${region}.${s}`,
      hint: s === "s3" || s === "dynamodb" ? "Gateway or Interface" : "Interface",
    })),
    endpointServices: list(region, account.id, "endpoint-service").map((s) => ({
      id: s.id, label: `${String(s.data.serviceName)}${s.name ? ` | ${s.name}` : ""}`,
    })),
    serviceNetworks: list(region, account.id, "service-network").map((n) => ({ id: n.id, label: named(n) })),
    targetGroups: list(region, account.id, "target-group").map((t) => ({ id: t.id, label: named(t), vpcId: t.vpcId })),
    resourceGateways: list(region, account.id, "resource-gateway").map((g) => ({ id: g.id, label: named(g), vpcId: g.vpcId })),
    resourceConfigs: list(region, account.id, "resource-config").map((c) => ({ id: c.id, label: named(c), vpcId: c.vpcId })),
    domainLists: [
      ...list(region, account.id, "dns-domain-list").map((l) => ({ id: l.id, label: named(l), hint: "Owned" })),
      ...MANAGED_DOMAIN_LISTS.map((m) => ({ id: managedListId(region, m.key), label: `${m.name} (Rivan managed)`, hint: "Managed" })),
    ],
    firewallPolicies: list(region, account.id, "firewall-policy").map((p) => ({ id: p.id, label: named(p) })),
    firewalls: list(region, account.id, "firewall").map((f) => ({ id: f.id, label: named(f), vpcId: f.vpcId })),
    customerGateways: list(region, account.id, "cgw").map((c) => ({ id: c.id, label: named(c, ` (${String(c.data.ipAddress)})`) })),
    vpnGateways: list(region, account.id, "vgw").map((g) => ({
      id: g.id, label: named(g, g.vpcId ? ` (attached to ${g.vpcId})` : " (detached)"), vpcId: g.vpcId,
    })),
    vpnConcentrators: list(region, account.id, "vpn-concentrator").map((c) => ({ id: c.id, label: named(c) })),
    nfwStatelessGroups: list(region, account.id, "nfw-rule-group")
      .filter((g) => g.data.ruleGroupType === "STATELESS")
      .map((g) => ({ id: g.id, label: named(g) })),
    nfwStatefulGroups: list(region, account.id, "nfw-rule-group")
      .filter((g) => g.data.ruleGroupType === "STATEFUL")
      .map((g) => ({ id: g.id, label: named(g, ` (${String(g.data.format)})`) })),
    tlsConfigs: list(region, account.id, "tls-inspection").map((t) => ({ id: t.id, label: named(t) })),
    trustProviders: list(region, account.id, "va-trust-provider").map((t) => ({ id: t.id, label: named(t, ` (${String(t.data.providerType)})`) })),
    vaInstances: list(region, account.id, "va-instance").map((t) => ({ id: t.id, label: named(t) })),
    vaGroups: list(region, account.id, "va-group").map((t) => ({ id: t.id, label: named(t) })),
    transitGateways: list(region, account.id, "tgw").map((t) => ({ id: t.id, label: named(t) })),
    tgwAttachments: list(region, account.id, "tgw-attachment").map((t) => ({
      id: t.id, label: named(t, ` (${String(t.data.attachmentType)}${t.vpcId ? ` ${t.vpcId}` : ""}, ${String(t.data.tgwId)})`),
    })),
    interfaceEndpoints: list(region, account.id, "endpoint")
      .filter((e) => e.data.endpointType !== "Gateway")
      .map((e) => ({ id: e.id, label: named(e, ` (${String(e.data.serviceName)})`), vpcId: e.vpcId })),
    mirrorTargets: list(region, account.id, "mirror-target").map((t) => ({ id: t.id, label: named(t) })),
    mirrorFilters: list(region, account.id, "mirror-filter").map((t) => ({ id: t.id, label: named(t) })),
    rdsInstances: list(region, account.id, "rds-instance").map((r) => ({
      id: r.id, label: `${r.name} (${String(r.data.engine)} ${String(r.data.engineVersion)}, ${r.state})`, vpcId: r.vpcId,
    })),
    rdsSubnetGroups: list(region, account.id, "rds-subnet-group").map((g) => ({ id: g.id, label: `${g.name} (${String(g.vpcId)})`, vpcId: g.vpcId })),
    rdsEventCategories: RDS_EVENT_CATEGORIES.map((c) => ({ id: c, label: c })),
  };
}

/** Owned and Rivan managed domain lists, with their domains, for rule evaluation. */
function domainListsById(accountUuid: string, region: string) {
  const out = new Map<string, { name: string; domains: string[] }>();
  for (const m of MANAGED_DOMAIN_LISTS) out.set(managedListId(region, m.key), { name: m.name, domains: m.domains });
  for (const l of list(region, accountUuid, "dns-domain-list")) out.set(l.id, { name: l.name, domains: (l.data.domains as string[]) ?? [] });
  return out;
}

const DNS_ACTIONS = ["ALLOW", "ALERT", "BLOCK", "AUTO_ALLOWLIST"];
function validateDnsRules(field: FieldDef, raw: unknown, ctx: Ctx, errors: Errors, previous: DnsRule[] = []): DnsRule[] {
  const rows = Array.isArray(raw) ? raw : [];
  if (rows.length > 100) {
    errors[field.key] = "A rule group can have up to 100 rules.";
    return [];
  }
  const seen = new Set<number>();
  const out: DnsRule[] = [];
  rows.forEach((r: Record<string, unknown>, i) => {
    const at = `Rule ${i + 1}: `;
    const priority = Number(r?.priority);
    const name = String(r?.name ?? "").trim();
    const action = String(r?.action ?? "") as DnsRule["action"];
    if (!Number.isInteger(priority) || priority < 1 || priority > 10000) return (errors[field.key] ??= `${at}priority goes from 1 to 10000.`);
    if (seen.has(priority)) return (errors[field.key] ??= `${at}priority ${priority} is used twice.`);
    if (!name || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) return (errors[field.key] ??= `${at}name it with up to 64 letters, numbers, hyphens or underscores.`);
    if (!DNS_ACTIONS.includes(action)) return (errors[field.key] ??= `${at}choose an action.`);
    const rule: DnsRule = { priority, name, action, domainListId: "" };
    if (action !== "AUTO_ALLOWLIST") {
      const listId = String(r?.domainListId ?? "");
      if (!ctx.options.domainLists.some((l) => l.id === listId)) return (errors[field.key] ??= `${at}choose a domain list.`);
      rule.domainListId = listId;
    }
    if (action === "BLOCK") {
      const resp = String(r?.blockResponse ?? "NODATA") as DnsRule["blockResponse"];
      if (!["NODATA", "NXDOMAIN", "OVERRIDE"].includes(String(resp))) return (errors[field.key] ??= `${at}choose a block response.`);
      rule.blockResponse = resp;
      if (resp === "OVERRIDE") {
        const o = String(r?.overrideDomain ?? "").trim();
        if (!DOMAIN.test(o)) return (errors[field.key] ??= `${at}enter the domain to answer with, like blocked.example.com.`);
        rule.overrideDomain = o;
      }
    }
    if (action === "AUTO_ALLOWLIST") {
      const prev = previous.find((p) => p.name === name) as (DnsRule & { autoAllowlist?: unknown }) | undefined;
      (rule as DnsRule & { autoAllowlist: unknown }).autoAllowlist = prev?.autoAllowlist ?? { id: `rslvr-fdl-${hex(17)}`, domains: [] };
    }
    seen.add(priority);
    out.push(rule);
  });
  return out.sort((a, b) => a.priority - b.priority);
}

// ---------------- Validation ----------------

const IPV4 = (s: string) => ipToNumber(s) !== null;
const DOMAIN = /^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const IPV6_CIDR = /^[0-9a-fA-F:]+\/(\d{1,3})$/;

function cidrError(text: string, family: "IPv4" | "IPv6" | "any" = "any"): string | null {
  if (family !== "IPv4" && IPV6_CIDR.test(text) && text.includes(":")) {
    return Number(text.split("/")[1]) <= 128 ? null : "IPv6 prefixes go up to /128.";
  }
  if (family === "IPv6") return "Enter an IPv6 CIDR like 2001:db8::/32.";
  const c = parseCidr(text);
  if (!c) return "Enter a CIDR block like 10.0.0.0/16.";
  if (!isNetworkAddress(c)) return `Not a network address. Did you mean ${formatCidr({ base: c.base - (c.base % 2 ** (32 - c.prefix)), prefix: c.prefix })}?`;
  return null;
}

function portError(p: string): string | null {
  if (p === "All") return null;
  const m = p.match(/^(\d{1,5})(?:-(\d{1,5}))?$/);
  if (!m) return "Use a port like 443 or a range like 8000-8100.";
  const a = Number(m[1]);
  const b = Number(m[2] ?? m[1]);
  if (a < 0 || b > 65535 || a > b) return "Ports go from 0 to 65535, low to high.";
  return null;
}

type Ctx = { account: Account; region: string; options: Options; selfId?: string };

function validateRules(field: FieldDef, raw: unknown, values: Values, ctx: Ctx, errors: Errors): Rule[] {
  const rows = Array.isArray(raw) ? raw : [];
  if (rows.length > 60) {
    errors[field.key] = "You can add up to 60 rules.";
    return [];
  }
  const vpcId = String(values.vpcId ?? "");
  const seen = new Set<number>();
  const out: Rule[] = [];
  rows.forEach((r: Record<string, unknown>, i) => {
    const at = `Rule ${i + 1}: `;
    const protocol = String(r?.protocol ?? "");
    let port = String(r?.port ?? "").trim();
    const peer = String(r?.peer ?? "").trim();
    if (!RULE_PROTOCOLS.includes(protocol)) return (errors[field.key] ??= `${at}choose a protocol.`);
    if (protocol === "All" || protocol === "ICMP") port = "All";
    const pe = portError(port);
    if (pe) return (errors[field.key] ??= at + pe);
    if (!peer) return (errors[field.key] ??= `${at}enter a ${field.direction === "inbound" ? "source" : "destination"}.`);
    if (peer.startsWith("sg-")) {
      if (field.ruleKind === "nacl") return (errors[field.key] ??= `${at}network ACL rules take CIDR blocks only.`);
      const ok = peer === ctx.selfId || ctx.options.securityGroups.some((g) => g.id === peer && g.vpcId === vpcId);
      if (!ok) return (errors[field.key] ??= `${at}${peer} isn't a security group in this VPC.`);
    } else if (peer.startsWith("pl-")) {
      if (field.ruleKind === "nacl") return (errors[field.key] ??= `${at}network ACL rules take CIDR blocks only.`);
      if (!ctx.options.prefixLists.some((p) => p.id === peer)) return (errors[field.key] ??= `${at}${peer} isn't one of your prefix lists.`);
    } else {
      const ce = cidrError(peer);
      if (ce) return (errors[field.key] ??= at + ce);
    }
    const rule: Rule = { protocol, port, peer, description: String(r?.description ?? "").trim().slice(0, 255) };
    if (field.ruleKind === "nacl") {
      const n = Number(r?.rule);
      if (!Number.isInteger(n) || n < 1 || n > 32766) return (errors[field.key] ??= `${at}rule numbers go from 1 to 32766.`);
      if (seen.has(n)) return (errors[field.key] ??= `${at}rule number ${n} is used twice.`);
      seen.add(n);
      rule.rule = n;
      rule.action = r?.action === "Deny" ? "Deny" : "Allow";
    }
    out.push(rule);
  });
  if (field.ruleKind === "nacl") {
    out.sort((a, b) => Number(a.rule) - Number(b.rule));
    out.push({ rule: "*", protocol: "All", port: "All", peer: "0.0.0.0/0", action: "Deny" });
  }
  return out;
}

/** Check and clean the visible fields. Hidden fields (showIf false) are dropped. */
function validateFields(fields: FieldDef[], input: Values, ctx: Ctx, base: Values = {}): Values {
  const errors: Errors = {};
  const merged: Values = { ...base, ...input };
  const out: Values = {};
  for (const f of fields) {
    if (f.showIf && !f.showIf(merged)) continue;
    const raw = input[f.key];
    const sourceOpts: Option[] = [...(f.extraOptions ?? []), ...(f.source ? ctx.options[f.source] : [])];
    const inVpc = (o: Option) => !f.vpcField || !merged[f.vpcField] || o.vpcId === merged[f.vpcField];

    switch (f.kind) {
      case "text":
      case "textarea": {
        const v = String(raw ?? "").trim();
        if (f.required && !v) errors[f.key] = `Enter ${f.label.toLowerCase()}.`;
        else if (v.length > (f.kind === "textarea" ? 20000 : 255)) errors[f.key] = "That's too long.";
        else if (v && f.validate === "domain" && !DOMAIN.test(v)) errors[f.key] = "Enter a domain name like example.com.";
        else if (v && f.validate === "ip-list") {
          const ips = v.split(",").map((s) => s.trim()).filter(Boolean);
          if (ips.length > 4 || ips.some((s) => !IPV4(s))) errors[f.key] = "Enter up to 4 IPv4 addresses, separated by commas.";
        } else if (v && f.validate === "group-name" && !/^[\x20-\x7E]+$/.test(v)) errors[f.key] = "Use plain letters, numbers and symbols.";
        else if (v && f.validate === "ip" && !IPV4(v)) errors[f.key] = "Enter an IPv4 address like 203.0.113.12.";
        else if (v && f.validate === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) errors[f.key] = "Enter an email address like ops@example.com.";
        out[f.key] = v;
        break;
      }
      case "number": {
        const s = String(raw ?? "").trim();
        const n = Number(s);
        if (!s) {
          if (f.required) errors[f.key] = `Enter ${f.label.toLowerCase()}.`;
          break;
        }
        if (!Number.isInteger(n)) errors[f.key] = "Enter a whole number.";
        else if (f.validate === "port" && (n < 1 || n > 65535)) errors[f.key] = "Ports go from 1 to 65535.";
        else if (f.validate === "asn" && !((n >= 64512 && n <= 65534) || (n >= 4200000000 && n <= 4294967294))) {
          errors[f.key] = "Use 64512–65534 or 4200000000–4294967294.";
        } else if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) {
          errors[f.key] = `Enter a number from ${f.min} to ${f.max}.`;
        }
        out[f.key] = n;
        break;
      }
      case "select": {
        const v = String(raw ?? "");
        if (!v) {
          if (f.required) errors[f.key] = `Choose ${f.label.toLowerCase().replace(/^vpc id.*/, "a VPC")}.`;
          out[f.key] = "";
        } else if (f.options && !f.options.some((o) => o.value === v)) errors[f.key] = "Choose one of the options.";
        else if (f.source && !sourceOpts.some((o) => o.id === v && inVpc(o))) {
          errors[f.key] = sourceOpts.some((o) => o.id === v)
            ? `Choose a ${lowerFirst(f.label)} in the selected VPC.`
            : "That choice isn't available. Refresh and try again.";
        }
        else out[f.key] = v;
        break;
      }
      case "multiselect": {
        const ids = Array.isArray(raw) ? [...new Set(raw.map(String))] : [];
        if (f.required && !ids.length) errors[f.key] = `Choose at least one ${f.label.toLowerCase().replace(/s$/, "")}.`;
        else if (ids.some((id) => !sourceOpts.some((o) => o.id === id && inVpc(o)))) {
          errors[f.key] = f.vpcField ? "Some choices aren't in the selected VPC." : "Some choices aren't available here. Refresh and try again.";
        }
        out[f.key] = ids;
        break;
      }
      case "checkbox":
        out[f.key] = raw === true || raw === "true";
        break;
      case "radio": {
        const v = String(raw ?? f.default ?? "");
        if (!f.options?.some((o) => o.value === v)) errors[f.key] = "Choose one of the options.";
        out[f.key] = v;
        break;
      }
      case "rules":
        out[f.key] = validateRules(f, raw, merged, ctx, errors);
        break;
      case "dns-rules":
        out[f.key] = validateDnsRules(f, raw, ctx, errors, (base.rules as DnsRule[]) ?? []);
        break;
    }
  }
  if (Object.keys(errors).length) throw new VpcInputError(errors);
  return out;
}

function parseEntries(text: string, family: "IPv4" | "IPv6", max: number) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > max) {
    throw new VpcInputError({ entries: `This list allows ${max} ${max === 1 ? "entry" : "entries"}. Raise Max entries or remove some.` });
  }
  const seen = new Set<string>();
  return lines.map((line, i) => {
    const [cidr, ...rest] = line.split(",");
    const c = cidr.trim();
    const err = cidrError(c, family);
    if (err) throw new VpcInputError({ entries: `Line ${i + 1}: ${err}` });
    if (seen.has(c)) throw new VpcInputError({ entries: `Line ${i + 1}: ${c} is listed twice.` });
    seen.add(c);
    return { cidr: c, description: rest.join(",").trim().slice(0, 255) };
  });
}

const lowerFirst = (s: string) => (/^[A-Z]{2}/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));

const LATTICE_NAME =/^(?!-)[a-z0-9-]{3,40}(?<!-)$/;
function latticeName(name: unknown, max = 40) {
  const n = String(name ?? "");
  if (!LATTICE_NAME.test(n) || n.length > max) throw new VpcInputError({ name: `Use 3–${max} lowercase letters, numbers and hyphens.` });
  return n;
}

function vpcCidrs(vpc: VpcResource) {
  return [String(vpc.data.cidr), ...((vpc.data.secondaryCidrs as string[]) ?? [])].map((c) => parseCidr(c)!).filter(Boolean);
}

function vpcOf(accountUuid: string, id: unknown) {
  const v = getResource(accountUuid, String(id ?? ""));
  if (!v || v.type !== "vpc") throw new VpcInputError({ vpcId: "Choose a VPC." });
  return v;
}

// ---------------- Create ----------------

export function createNetworkResource(account: Account, region: string, type: NetworkType, input: Values): { id: string } {
  const spec = NETWORK_SPECS[type];
  if (!spec) throw new VpcInputError({ type: "Unknown resource type." });
  const options = buildOptions(account, region);
  const v = validateFields(spec.fields, input ?? {}, { account, region, options });
  const id = newId(spec);
  const name = String(v.name ?? "");
  const tags = name ? [{ key: "Name", value: name }] : [];
  const base = { ownerId: account.accountId, tags };
  const add = (r: Omit<Insert, "type"> & { type?: string }) => insert(account.id, region, { type, ...r } as Insert);

  transaction(() => {
    switch (type) {
      case "igw":
        add({ id, name, vpcId: null, state: "detached", data: base });
        break;
      case "eigw":
        add({ id, name, vpcId: String(v.vpcId), state: "attached", data: base });
        break;
      case "dhcp-options": {
        const dns = String(v.domainNameServers ?? "").split(",").map((s) => s.trim()).filter(Boolean);
        if (dns.length > 4 || dns.some((s) => s !== "RivanProvidedDNS" && !IPV4(s))) {
          throw new VpcInputError({ domainNameServers: "Use up to 4 IPv4 addresses or RivanProvidedDNS, separated by commas." });
        }
        if (!v.domainName && !dns.length && !v.ntpServers && !v.netbiosNameServers) throw new VpcInputError({ domainName: "Set at least one option." });
        add({ id, name, vpcId: null, state: "available", data: { ...base, ...v, domainNameServers: dns.join(", "), default: false } });
        break;
      }
      case "eip":
        add({ id, name, vpcId: null, state: "unassociated", data: { ...base, publicIp: randomPublicIp(), associatedWith: null } });
        meter(account.id, id, "Public IPv4 address", name, region, hourlyRate("vpc:public-ipv4", region));
        break;
      case "nat": {
        const subnet = getResource(account.id, String(v.subnetId))!;
        const connectivity = v.connectivity === "private" ? "private" : "public";
        let eipId: string | null = null;
        let publicIp: string | null = null;
        if (connectivity === "public") {
          if (!v.eipId || v.eipId === "new") {
            eipId = newId(NETWORK_SPECS.eip);
            publicIp = randomPublicIp();
            add({ id: eipId, type: "eip", name: name ? `${name}-eip` : "", vpcId: subnet.vpcId, state: "associated",
              data: { ownerId: account.accountId, tags: [], publicIp, associatedWith: id } });
            meter(account.id, eipId, "Public IPv4 address", `${name || id} EIP`, region, hourlyRate("vpc:public-ipv4", region));
          } else {
            const eip = getResource(account.id, String(v.eipId))!;
            eipId = eip.id;
            publicIp = String(eip.data.publicIp);
            save(account.id, { ...eip, vpcId: subnet.vpcId, state: "associated", data: { ...eip.data, associatedWith: id } });
          }
        }
        add({ id, name, vpcId: subnet.vpcId, state: "available", data: {
          ...base, availabilityMode: "zonal", connectivity, subnetId: subnet.id, az: subnet.data.az ?? null, eipId, publicIp,
        } });
        meter(account.id, id, "NAT gateway", name, region, hourlyRate("vpc:nat-gateway", region));
        break;
      }
      case "prefix-list": {
        const family = v.addressFamily === "IPv6" ? "IPv6" : "IPv4";
        const entries = parseEntries(String(v.entries ?? ""), family, Number(v.maxEntries));
        add({ id, name, vpcId: null, state: "create-complete", data: { ...base, addressFamily: family, maxEntries: v.maxEntries, entries, version: 1 } });
        break;
      }
      case "pcx": {
        const a = vpcOf(account.id, v.vpcId);
        const b = vpcOf(account.id, v.peerVpcId);
        if (a.id === b.id) throw new VpcInputError({ peerVpcId: "Choose a different VPC to peer with." });
        const clash = vpcCidrs(a).find((x) => vpcCidrs(b).some((y) => overlaps(x, y)));
        if (clash) throw new VpcInputError({ peerVpcId: `The VPCs' CIDR blocks overlap (${formatCidr(clash)}), so they can't be peered.` });
        const dup = list(region, account.id, "pcx").find(
          (p) => ["active", "pending-acceptance"].includes(p.state) &&
            [p.vpcId, p.data.peerVpcId].sort().join() === [a.id, b.id].sort().join(),
        );
        if (dup) throw new VpcInputError({ peerVpcId: `These VPCs already have peering connection ${dup.id}.` });
        add({ id, name, vpcId: a.id, state: "pending-acceptance", data: {
          ...base, peerVpcId: b.id, requesterCidr: String(a.data.cidr), accepterCidr: String(b.data.cidr),
          accepterOwnerId: account.accountId, accepterRegion: region,
        } });
        break;
      }
      case "route-server":
        add({ id, name, vpcId: v.vpcId ? String(v.vpcId) : null, state: "available", data: { ...base, asn: v.asn, persistRoutes: v.persistRoutes } });
        break;
      case "nacl":
        add({ id, name, vpcId: String(v.vpcId), state: "available", data: {
          ...base, default: false,
          inbound: [{ rule: "*", protocol: "All", port: "All", peer: "0.0.0.0/0", action: "Deny" }],
          outbound: [{ rule: "*", protocol: "All", port: "All", peer: "0.0.0.0/0", action: "Deny" }],
        } });
        break;
      case "sg": {
        const taken = list(region, account.id, "sg").find((g) => g.vpcId === v.vpcId && String(g.data.groupName).toLowerCase() === name.toLowerCase());
        if (taken) throw new VpcInputError({ name: `This VPC already has a security group named ${name}.` });
        if (name.toLowerCase() === "default") throw new VpcInputError({ name: "The name default is reserved." });
        // Rules may point at the group itself; validate again now that the ID exists.
        const ctx = { account, region, options, selfId: id };
        const rules = validateFields(spec.fields.filter((f) => f.kind === "rules"), input, ctx, v);
        add({ id, name, vpcId: String(v.vpcId), state: "available", data: {
          ...base, groupName: name, description: v.description, inbound: rules.inbound, outbound: rules.outbound,
        } });
        break;
      }
      case "endpoint":
        createEndpoint(account, region, id, name, v, base);
        break;
      case "endpoint-service":
        add({ id, name, vpcId: null, state: "available", data: {
          ...base, serviceName: `com.rivan.vpce.${region}.${id}`, loadBalancerType: v.loadBalancerType, loadBalancer: v.loadBalancer,
          acceptanceRequired: v.acceptanceRequired, privateDnsName: v.privateDnsName, pendingConnections: 0, connections: 0,
        } });
        break;
      case "service-network":
        latticeName(name, 63);
        add({ id, name, vpcId: null, state: "active", data: { ...base, authType: v.authType, vpcIds: v.vpcIds } });
        break;
      case "lattice-service": {
        latticeName(name);
        add({ id, name, vpcId: null, state: "active", data: {
          ...base, authType: v.authType, customDomain: v.customDomain, serviceNetworkIds: v.serviceNetworkIds,
          protocol: v.protocol, port: v.port, targetGroupId: v.targetGroupId || null,
          dnsName: `${name}-${hex(7)}.${hex(7)}.vpc-lattice-svcs.${region}.on.rivan`,
        } });
        break;
      }
      case "resource-gateway":
        latticeName(name);
        add({ id, name, vpcId: String(v.vpcId), state: "active", data: {
          ...base, ipAddressType: v.ipAddressType, subnetIds: v.subnetIds, securityGroupIds: v.securityGroupIds,
        } });
        break;
      case "resource-config": {
        latticeName(name);
        const ident = String(v.identifier);
        if (!IPV4(ident) && !DOMAIN.test(ident)) throw new VpcInputError({ identifier: "Enter a domain name or an IPv4 address." });
        const ports = String(v.portRanges ?? "").split(",").map((s) => s.trim()).filter(Boolean);
        const bad = ports.find((p) => portError(p) || p === "All");
        if (!ports.length || bad) throw new VpcInputError({ portRanges: "Use ports like 443, 5432 or 8000-8100, separated by commas." });
        const gw = getResource(account.id, String(v.resourceGatewayId))!;
        add({ id, name, vpcId: gw.vpcId, state: "active", data: {
          ...base, configType: v.configType, resourceGatewayId: gw.id, identifier: ident, portRanges: ports.join(", "),
          serviceNetworkIds: v.serviceNetworkIds,
        } });
        break;
      }
      case "target-group": {
        latticeName(name);
        add({ id, name, vpcId: v.vpcId ? String(v.vpcId) : null, state: "active", data: {
          ...base, targetType: v.targetType, protocol: v.protocol ?? null, port: v.port ?? null,
          healthCheckPath: v.healthCheckPath ?? null, targets: [],
        } });
        break;
      }
      case "domain-verification": {
        const domain = String(v.domainName).toLowerCase();
        const dup = list(region, account.id, "domain-verification").find((d) => d.data.domainName === domain);
        if (dup) throw new VpcInputError({ domainName: `You're already verifying ${domain} (${dup.id}).` });
        add({ id, name: domain, vpcId: null, state: "pending", data: {
          ...base, domainName: domain, txtName: `_rivan-verify.${domain}`, txtValue: `rivan-domain-verification=${hex(32)}`, lastChecked: null,
        } });
        break;
      }
      case "dns-rule-group":
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new VpcInputError({ name: "Use up to 64 letters, numbers, hyphens and underscores." });
        add({ id, name, vpcId: null, state: "complete", data: { ...base, description: v.description, rules: v.rules, vpcIds: v.vpcIds } });
        break;
      case "dns-domain-list": {
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new VpcInputError({ name: "Use up to 64 letters, numbers, hyphens and underscores." });
        add({ id, name, vpcId: null, state: "complete", data: { ...base, domains: parseDomains(String(v.domains)) } });
        break;
      }
      case "firewall": {
        fwName(name);
        const subnets = (v.subnetIds as string[]).map((s) => getResource(account.id, s)!);
        const azs = subnets.map((s) => String(s.data.az));
        if (new Set(azs).size !== azs.length) throw new VpcInputError({ subnetIds: "Choose at most one subnet per Availability Zone." });
        const endpoints = subnets.map((s) => ({ az: String(s.data.az), subnetId: s.id, endpointId: `vpce-${hex(17)}` }));
        add({ id, name, vpcId: String(v.vpcId), state: "ready", data: {
          ...base, description: v.description, subnetIds: v.subnetIds, policyId: v.policyId, deleteProtection: v.deleteProtection,
          syncState: "In sync", endpoints,
        } });
        meter(account.id, id, "Network Firewall endpoint", name, region, 0.395 * endpoints.length);
        break;
      }
      case "firewall-policy":
        fwName(name);
        add({ id, name, vpcId: null, state: "active", data: {
          ...base, description: v.description, statelessDefault: v.statelessDefault, ruleOrder: v.ruleOrder,
          statefulDefault: v.ruleOrder === "strict" ? v.statefulDefault : "none", version: 1,
          statelessRuleGroupIds: v.statelessRuleGroupIds, statefulRuleGroupIds: v.statefulRuleGroupIds, tlsInspectionId: v.tlsInspectionId || null,
        } });
        break;
      case "nfw-rule-group": {
        fwName(name);
        const shape = { ruleGroupType: v.ruleGroupType, capacity: v.capacity, format: v.ruleGroupType === "STATELESS" ? "stateless" : v.format };
        add({ id, name, vpcId: null, state: "active", data: { ...base, ...shape, description: v.description, ...nfwRules(shape, v) } });
        break;
      }
      case "nfw-resource-group":
        fwName(name);
        add({ id, name, vpcId: null, state: "active", data: { ...base, description: v.description, ...resourceGroupSettings(v) } });
        break;
      case "vpc-endpoint-association": {
        const fw = getResource(account.id, String(v.firewallId))!;
        if (fw.vpcId === v.vpcId) {
          throw new VpcInputError({ vpcId: "That's the firewall's own VPC, which already has its endpoints. Choose another VPC." });
        }
        const subnet = getResource(account.id, String(v.subnetId))!;
        const clash = list(region, account.id, "vpc-endpoint-association").find(
          (a) => a.data.firewallId === fw.id && a.vpcId === v.vpcId && a.data.az === subnet.data.az,
        );
        if (clash) throw new VpcInputError({ subnetId: `${label(fw)} already has an endpoint in ${String(subnet.data.az)} of this VPC (${clash.id}).` });
        add({ id, name: "", vpcId: String(v.vpcId), state: "active", data: {
          ...base, firewallId: fw.id, subnetId: subnet.id, az: subnet.data.az, endpointId: `vpce-${hex(17)}`, description: v.description,
        } });
        meter(account.id, id, "Network Firewall endpoint", `${fw.name} in ${String(v.vpcId)}`, region, 0.395);
        break;
      }
      case "va-instance":
        add({ id, name, vpcId: null, state: "active", data: { ...base, description: v.description, fips: v.fips, trustProviderIds: v.trustProviderIds } });
        break;
      case "va-trust-provider": {
        if (!/^[A-Za-z0-9_]{1,100}$/.test(String(v.policyReference))) {
          throw new VpcInputError({ policyReference: "Use letters, numbers and underscores only." });
        }
        if (v.issuer && !/^https:\/\/[^\s/]+/.test(String(v.issuer))) throw new VpcInputError({ issuer: "Enter an https:// URL." });
        add({ id, name, vpcId: null, state: "active", data: { ...base, ...v } });
        break;
      }
      case "va-group":
        add({ id, name, vpcId: null, state: "active", data: { ...base, instanceId: v.instanceId, policy: v.policy } });
        break;
      case "va-endpoint": {
        const group = getResource(account.id, String(v.groupId))!;
        add({ id, name, vpcId: String(v.vpcId), state: "active", data: {
          ...base, groupId: group.id, instanceId: group.data.instanceId, applicationDomain: v.applicationDomain, endpointType: v.endpointType,
          subnetIds: v.subnetIds, securityGroupIds: v.securityGroupIds, protocol: v.protocol, port: v.port,
          endpointDomain: `${hex(8)}.edge-${hex(17)}.${String(group.data.instanceId)}.prod.verified-access.${region}.rivan`,
        } });
        break;
      }
      case "tgw": {
        const rtbId = `tgw-rtb-${hex(17)}`;
        add({ id, name, vpcId: null, state: "available", data: {
          ...base, description: v.description, asn: v.asn, dnsSupport: v.dnsSupport, vpnEcmp: v.vpnEcmp,
          defaultAssociation: v.defaultAssociation, defaultPropagation: v.defaultPropagation, multicast: v.multicast,
          defaultRouteTableId: v.defaultAssociation || v.defaultPropagation ? rtbId : null,
        } });
        if (v.defaultAssociation || v.defaultPropagation) {
          add({ id: rtbId, type: "tgw-route-table", name: name ? `${name}-default` : "", vpcId: null, state: "available",
            data: { ownerId: account.accountId, tags: [], tgwId: id, default: true, routes: [], attachmentIds: [], propagated: [] } });
        }
        meter(account.id, id, "Transit gateway", name, region, 0.07);
        break;
      }
      case "tgw-attachment":
        createTgwAttachment(account, region, id, name, v, base);
        break;
      case "tgw-policy-table":
        add({ id, name, vpcId: null, state: "available", data: { ...base, tgwId: v.tgwId } });
        break;
      case "tgw-route-table":
        add({ id, name, vpcId: null, state: "available", data: { ...base, tgwId: v.tgwId, default: false, routes: [], attachmentIds: [], propagated: [] } });
        break;
      case "tgw-multicast": {
        const tgw = getResource(account.id, String(v.tgwId))!;
        if (!tgw.data.multicast) throw new VpcInputError({ tgwId: "Turn on multicast support for this transit gateway first." });
        const groups = String(v.groupAddresses ?? "").split(",").map((s) => s.trim()).filter(Boolean);
        const bad = groups.find((g) => { const n = ipToNumber(g)!; return n < ipToNumber("224.0.0.0")! || n > ipToNumber("239.255.255.255")!; });
        if (bad) throw new VpcInputError({ groupAddresses: `${bad} isn't a multicast address (224.0.0.0 to 239.255.255.255).` });
        add({ id, name, vpcId: null, state: "available", data: { ...base, tgwId: tgw.id, igmpv2: v.igmpv2, staticSources: v.staticSources, groupAddresses: groups } });
        break;
      }
      case "tgw-metering":
        add({ id, name, vpcId: null, state: "available", data: { ...base, tgwId: v.tgwId, payer: v.payer } });
        break;
      case "mirror-filter":
        add({ id, name, vpcId: null, state: "available", data: {
          ...base, description: v.description, mirrorDns: v.mirrorDns,
          inboundRules: parseMirrorRules(String(v.inboundRules ?? ""), "inboundRules"),
          outboundRules: parseMirrorRules(String(v.outboundRules ?? ""), "outboundRules"),
        } });
        break;
      case "mirror-target":
        add({ id, name, vpcId: null, state: "available", data: {
          ...base, description: v.description, targetType: v.targetType, target: v.target ?? null, loadBalancer: v.loadBalancer ?? null,
        } });
        break;
      case "mirror-session": {
        const dup = list(region, account.id, "mirror-session").find((s) => s.data.source === v.source && s.data.sessionNumber === v.sessionNumber);
        if (dup) throw new VpcInputError({ sessionNumber: `${String(v.source)} already has session number ${String(v.sessionNumber)} (${dup.id}).` });
        const src = getResource(account.id, String(v.source));
        add({ id, name, vpcId: src?.vpcId ?? null, state: "available", data: {
          ...base, description: v.description, source: v.source, targetId: v.targetId, filterId: v.filterId, sessionNumber: v.sessionNumber,
          vni: v.vni === undefined || v.vni === "" ? Math.floor(Math.random() * 16777215) : v.vni, packetLength: v.packetLength ?? null,
        } });
        break;
      }
      case "rds-subnet-group": {
        if (!/^[A-Za-z0-9 ._-]{1,255}$/.test(name)) throw new VpcInputError({ name: "Use letters, numbers, spaces, hyphens, underscores and periods." });
        if (list(region, account.id, type).some((g) => g.name.toLowerCase() === name.toLowerCase())) throw new VpcInputError({ name: `${name} already exists.` });
        add({ id, name, vpcId: String(v.vpcId), state: "complete", data: { ...base, description: v.description, subnetIds: twoAzSubnets(account.id, v.subnetIds as string[]) } });
        break;
      }
      case "rds-param-group":
        if (!/^[A-Za-z][A-Za-z0-9-]{0,254}$/.test(name)) throw new VpcInputError({ name: "Use letters, numbers and hyphens, starting with a letter." });
        if (list(region, account.id, type).some((g) => g.name.toLowerCase() === name.toLowerCase())) throw new VpcInputError({ name: `${name} already exists.` });
        add({ id, name, vpcId: null, state: "available", data: { ...base, description: v.description, family: v.family, groupType: "db", parameters: {} } });
        break;
      case "rds-option-group": {
        if (!/^[A-Za-z][A-Za-z0-9-]{0,254}$/.test(name)) throw new VpcInputError({ name: "Use letters, numbers and hyphens, starting with a letter." });
        const ok = v.engine === "mysql" ? ["8.4", "8.0"].includes(String(v.major)) : ["11.4", "10.11"].includes(String(v.major));
        if (!ok) throw new VpcInputError({ major: v.engine === "mysql" ? "MySQL uses 8.4 or 8.0." : "MariaDB uses 11.4 or 10.11." });
        if (list(region, account.id, type).some((g) => g.name.toLowerCase() === name.toLowerCase())) throw new VpcInputError({ name: `${name} already exists.` });
        add({ id, name, vpcId: null, state: "available", data: { ...base, description: v.description, engine: v.engine, major: v.major, options: [], default: false } });
        break;
      }
      case "rds-proxy": {
        if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name) || name.length > 60) throw new VpcInputError({ name: "Use lowercase letters, numbers and single hyphens, starting with a letter." });
        const target = getResource(account.id, String(v.targetInstanceId))!;
        const family = target.data.engine === "postgres" ? "POSTGRESQL" : "MYSQL";
        if (family !== v.engineFamily) throw new VpcInputError({ targetInstanceId: `${target.name} runs ${String(target.data.engine)}. Choose the matching engine family.` });
        add({ id, name, vpcId: target.vpcId, state: "available", data: {
          ...base, engineFamily: v.engineFamily, targetInstanceId: target.id, idleTimeout: v.idleTimeout, requireTls: v.requireTls, iamAuth: v.iamAuth,
          endpoint: `${name}.proxy-${hex(12)}.${region}.rds.rivan.internal`,
        } });
        break;
      }
      case "rds-capacity":
        add({ id, name, vpcId: null, state: "active", data: {
          ...base, engine: v.engine, instanceClass: v.instanceClass, countPerAz: v.countPerAz, startsAt: Date.now(),
          endsAt: Date.now() + Number(v.durationDays) * 86400_000,
        } });
        break;
      case "rds-event-sub":
        add({ id, name, vpcId: null, state: v.enabled ? "active" : "disabled", data: {
          ...base, email: v.email, sourceType: v.sourceType, sourceIds: v.sourceIds, categories: v.categories, enabled: v.enabled,
        } });
        break;
      case "tls-inspection":
        fwName(name);
        add({ id, name, vpcId: null, state: "active", data: {
          ...base, description: v.description, ...parseTlsCerts(v), ...parseTlsScope(v),
          revocationCheck: v.revocationCheck, revokedAction: v.revocationCheck ? v.revokedAction : null,
          unknownAction: v.revocationCheck ? v.unknownAction : null,
        } });
        break;
      case "container-association": {
        fwName(name);
        const cidrs = String(v.cidrs).split(",").map((s) => s.trim()).filter(Boolean);
        const bad = cidrs.find((c) => cidrError(c, "IPv4"));
        if (!cidrs.length || bad) throw new VpcInputError({ cidrs: bad ? `${bad}: ${cidrError(bad, "IPv4")}` : "Enter at least one CIDR block." });
        add({ id, name, vpcId: null, state: "active", data: {
          ...base, clusterType: v.clusterType, clusterName: v.clusterName, cidrs, firewallId: v.firewallId || null, description: v.description,
        } });
        break;
      }
      case "cgw": {
        const dup = list(region, account.id, "cgw").find((c) => c.data.ipAddress === v.ipAddress && c.data.bgpAsn === v.bgpAsn);
        if (dup) throw new VpcInputError({ ipAddress: `Customer gateway ${dup.id} already uses this IP address and ASN.` });
        add({ id, name, vpcId: null, state: "available", data: {
          ...base, bgpAsn: v.bgpAsn, ipAddress: v.ipAddress, certificateArn: v.certificateArn, deviceName: v.deviceName, gatewayType: "ipsec.1",
        } });
        break;
      }
      case "vgw":
        add({ id, name, vpcId: null, state: "available", data: {
          ...base, asn: v.asnType === "custom" ? v.asn : 64512, attachment: "detached", gatewayType: "ipsec.1",
        } });
        break;
      case "vpn-concentrator": {
        const tgw = String(v.transitGatewayId ?? "");
        if (tgw && !/^tgw-[0-9a-f]{8,17}$/.test(tgw)) throw new VpcInputError({ transitGatewayId: "Use a transit gateway ID like tgw-0123456789abcdef0." });
        add({ id, name, vpcId: null, state: "available", data: {
          ...base, transitGatewayId: tgw || null, attachmentId: tgw ? `tgw-attach-${hex(17)}` : null, concentratorType: v.concentratorType,
        } });
        break;
      }
      case "vpn":
        createVpn(account, region, id, name, v, base);
        break;
      case "client-vpn": {
        const c = parseCidr(String(v.clientCidr));
        if (!c || cidrError(String(v.clientCidr), "IPv4")) throw new VpcInputError({ clientCidr: cidrError(String(v.clientCidr), "IPv4") ?? "Enter a CIDR block." });
        if (c.prefix < 12 || c.prefix > 22) throw new VpcInputError({ clientCidr: "The client CIDR must be between /12 and /22." });
        const vpc = vpcOf(account.id, v.vpcId);
        if (vpcCidrs(vpc).some((x) => overlaps(x, c))) throw new VpcInputError({ clientCidr: "The client CIDR can't overlap the VPC's CIDR blocks." });
        let sgs = (v.securityGroupIds as string[]) ?? [];
        if (!sgs.length && vpc.data.defaultSecurityGroupId) sgs = [String(vpc.data.defaultSecurityGroupId)];
        add({ id, name, vpcId: vpc.id, state: "pending-associate", data: {
          ...base, description: v.description, clientCidr: v.clientCidr, serverCertificateArn: v.serverCertificateArn, authType: v.authType,
          securityGroupIds: sgs, transport: v.transport, vpnPort: Number(v.vpnPort), splitTunnel: v.splitTunnel, dnsServers: v.dnsServers,
          dnsName: `*.${id}.prod.clientvpn.${region}.rivan.internal`, associations: [], authorizationRules: [],
        } });
        break;
      }
    }
    addNotification(account.id, "vpc", `Created ${spec.noun} ${name || id} in ${region}.`);
  });
  return { id };
}

/** DB subnet groups need subnets in at least two Availability Zones. */
function twoAzSubnets(accountUuid: string, ids: string[]) {
  const azs = new Set(ids.map((s) => String(getResource(accountUuid, s)?.data.az)));
  if (azs.size < 2) throw new VpcInputError({ subnetIds: "Choose subnets in at least two Availability Zones." });
  return ids;
}

function fwName(name: string) {
  if (!/^[A-Za-z0-9-]{1,128}$/.test(name)) throw new VpcInputError({ name: "Use up to 128 letters, numbers and hyphens." });
}

function parseDomains(text: string): string[] {
  const lines = [...new Set(text.split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter(Boolean))];
  if (!lines.length) throw new VpcInputError({ domains: "Add at least one domain." });
  if (lines.length > 1000) throw new VpcInputError({ domains: "A domain list here can hold up to 1000 domains." });
  lines.forEach((l, i) => {
    const bare = l.replace(/^\*\./, "").replace(/\.$/, "");
    if (l !== "*" && !DOMAIN.test(bare)) throw new VpcInputError({ domains: `Line ${i + 1}: "${l}" isn't a domain name.` });
  });
  return lines;
}

// ---------------- Network Firewall rules ----------------

type NfwStateless = { priority: number; action: string; protocol: string; source: string; sourcePort: string; destination: string; destinationPort: string };
type NfwStandard = { action: string; protocol: string; source: string; sourcePort: string; direction: string; destination: string; destinationPort: string };

const HOME_NET = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"];
const NFW_PORT = /^(ANY|\d{1,5}(:\d{1,5})?)$/i;
const isAddr = (s: string, vars = false) =>
  /^any$/i.test(s) || (vars && /^!?\$(HOME_NET|EXTERNAL_NET)$/.test(s)) || (!cidrError(s, "IPv4") && s.includes("/"));

function checkPort(p: string, where: string, key: string) {
  if (!NFW_PORT.test(p)) throw new VpcInputError({ [key]: `${where}: use a port like 443, a range like 1024:65535, or ANY.` });
  const [a, b = a] = p.split(":").map(Number);
  if (!/^any$/i.test(p) && (a > 65535 || b > 65535 || a > b)) throw new VpcInputError({ [key]: `${where}: ports go from 0 to 65535, low to high.` });
}

function ruleLines(text: string) {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

function parseStateless(text: string, capacity: number): NfwStateless[] {
  const lines = ruleLines(text);
  if (lines.length > capacity) throw new VpcInputError({ statelessRules: `This group's capacity is ${capacity} rule${capacity === 1 ? "" : "s"}.` });
  const seen = new Set<number>();
  return lines
    .map((line, i) => {
      const at = `Line ${i + 1}`;
      const p = line.split(/\s+/);
      if (p.length !== 7) throw new VpcInputError({ statelessRules: `${at}: expected 7 parts: priority action protocol source source-port destination destination-port.` });
      const [prio, action, protocol, source, sourcePort, destination, destinationPort] = p;
      const priority = Number(prio);
      if (!Number.isInteger(priority) || priority < 1 || priority > 65535) throw new VpcInputError({ statelessRules: `${at}: priority goes from 1 to 65535.` });
      if (seen.has(priority)) throw new VpcInputError({ statelessRules: `${at}: priority ${priority} is used twice.` });
      seen.add(priority);
      if (!/^(pass|drop|forward)$/i.test(action)) throw new VpcInputError({ statelessRules: `${at}: action must be pass, drop or forward.` });
      if (!/^(TCP|UDP|ICMP|ALL)$/i.test(protocol)) throw new VpcInputError({ statelessRules: `${at}: protocol must be TCP, UDP, ICMP or ALL.` });
      if (!isAddr(source) || !isAddr(destination)) throw new VpcInputError({ statelessRules: `${at}: addresses must be CIDR blocks like 10.0.0.0/16, or ANY.` });
      checkPort(sourcePort, at, "statelessRules");
      checkPort(destinationPort, at, "statelessRules");
      return { priority, action: action.toLowerCase(), protocol: protocol.toUpperCase(), source, sourcePort, destination, destinationPort };
    })
    .sort((a, b) => a.priority - b.priority);
}

const STATEFUL_PROTOCOLS = ["IP", "TCP", "UDP", "ICMP", "HTTP", "TLS", "DNS", "SSH", "FTP", "SMTP"];
function parseStandard(text: string, capacity: number): NfwStandard[] {
  const lines = ruleLines(text);
  if (lines.length > capacity) throw new VpcInputError({ standardRules: `This group's capacity is ${capacity} rule${capacity === 1 ? "" : "s"}.` });
  return lines.map((line, i) => {
    const at = `Line ${i + 1}`;
    const p = line.split(/\s+/);
    if (p.length !== 7) throw new VpcInputError({ standardRules: `${at}: expected 7 parts: action protocol source port direction destination port.` });
    const [action, protocol, source, sourcePort, direction, destination, destinationPort] = p;
    if (!/^(pass|drop|alert|reject)$/i.test(action)) throw new VpcInputError({ standardRules: `${at}: action must be pass, drop, alert or reject.` });
    if (!STATEFUL_PROTOCOLS.includes(protocol.toUpperCase())) throw new VpcInputError({ standardRules: `${at}: protocol must be one of ${STATEFUL_PROTOCOLS.join(", ")}.` });
    if (!isAddr(source, true) || !isAddr(destination, true)) throw new VpcInputError({ standardRules: `${at}: addresses must be CIDR blocks, ANY, $HOME_NET or $EXTERNAL_NET.` });
    if (direction !== "->" && direction !== "<>") throw new VpcInputError({ standardRules: `${at}: direction must be -> or <>.` });
    checkPort(sourcePort, at, "standardRules");
    checkPort(destinationPort, at, "standardRules");
    return { action: action.toLowerCase(), protocol: protocol.toUpperCase(), source, sourcePort, direction, destination, destinationPort };
  });
}

const SURICATA = /^(pass|drop|reject|alert)\s+\S+\s+\S+\s+\S+\s+(->|<>)\s+\S+\s+\S+\s+\((.*)\)\s*$/i;
function parseSuricata(text: string, capacity: number) {
  const lines = ruleLines(text);
  if (lines.length > capacity) throw new VpcInputError({ suricataRules: `This group's capacity is ${capacity} rule${capacity === 1 ? "" : "s"}.` });
  const sids = new Set<string>();
  lines.forEach((line, i) => {
    const m = line.match(SURICATA);
    if (!m) throw new VpcInputError({ suricataRules: `Line ${i + 1}: expected "action proto src port -> dst port (options;)".` });
    const sid = m[3].match(/(?:^|;)\s*sid\s*:\s*(\d+)\s*;/)?.[1];
    if (!sid) throw new VpcInputError({ suricataRules: `Line ${i + 1}: add a sid, like sid:1000001;` });
    if (sids.has(sid)) throw new VpcInputError({ suricataRules: `Line ${i + 1}: sid ${sid} is used twice.` });
    sids.add(sid);
  });
  return lines.length;
}

function parseNfwDomains(text: string, capacity: number) {
  const lines = [...new Set(ruleLines(text).map((l) => l.toLowerCase()))];
  if (lines.length > capacity) throw new VpcInputError({ domains: `This group's capacity is ${capacity} domain${capacity === 1 ? "" : "s"}.` });
  lines.forEach((l, i) => {
    if (!DOMAIN.test(l.replace(/^\./, ""))) throw new VpcInputError({ domains: `Line ${i + 1}: "${l}" isn't a domain name.` });
  });
  return lines;
}

/** Parse the rule text for a rule group's format, checking it fits the capacity. */
function nfwRules(d: Values, v: Values): Values {
  const cap = Number(d.capacity);
  if (d.ruleGroupType === "STATELESS") return { statelessRules: String(v.statelessRules ?? ""), parsed: parseStateless(String(v.statelessRules ?? ""), cap) };
  if (d.format === "standard") return { standardRules: String(v.standardRules ?? ""), parsed: parseStandard(String(v.standardRules ?? ""), cap) };
  if (d.format === "suricata") return { suricataRules: String(v.suricataRules ?? ""), ruleCount: parseSuricata(String(v.suricataRules ?? ""), cap) };
  return {
    domains: parseNfwDomains(String(v.domains ?? ""), cap),
    domainAction: v.domainAction === "ALLOWLIST" ? "ALLOWLIST" : "DENYLIST",
    inspectHttp: !!v.inspectHttp,
    inspectTls: !!v.inspectTls,
  };
}

function inCidr(ip: string, block: string): boolean {
  if (/^any$/i.test(block)) return true;
  const neg = block.startsWith("!");
  const b = block.replace(/^!/, "");
  const blocks = b === "$HOME_NET" ? HOME_NET : b === "$EXTERNAL_NET" ? null : [b];
  const n = ipToNumber(ip)!;
  const inside: boolean = blocks
    ? blocks.some((x) => {
        const c = parseCidr(x)!;
        return n >= c.base && n < c.base + 2 ** (32 - c.prefix);
      })
    : !HOME_NET.some((x) => inCidr(ip, x));
  return neg ? !inside : inside;
}
const portIn = (port: number, spec: string) => {
  if (/^any$/i.test(spec)) return true;
  const [a, b = a] = spec.split(":").map(Number);
  return port >= a && port <= b;
};

function testTraffic(r: VpcResource, v: Values): string {
  const proto = String(v.protocol ?? "TCP");
  const src = String(v.source);
  const dst = String(v.destination);
  const port = Number(v.port);
  const host = String(v.host ?? "").toLowerCase();
  const d = r.data;
  if (d.ruleGroupType === "STATELESS") {
    for (const rule of (d.parsed as NfwStateless[]) ?? []) {
      if (rule.protocol !== "ALL" && rule.protocol !== proto) continue;
      if (!inCidr(src, rule.source) || !inCidr(dst, rule.destination) || !portIn(port, rule.destinationPort)) continue;
      const what = rule.action === "forward" ? "forwarded to the stateful rule groups" : rule.action === "pass" ? "passed" : "dropped";
      return `Rule with priority ${rule.priority} matched. The packet is ${what}.`;
    }
    return "No rule matched. The policy's stateless default action applies.";
  }
  if (d.format === "standard") {
    const rules = (d.parsed as NfwStandard[]) ?? [];
    for (const [i, rule] of rules.entries()) {
      const appProto = ["HTTP", "TLS", "SSH", "FTP", "SMTP"].includes(rule.protocol) ? "TCP" : rule.protocol === "DNS" ? proto : rule.protocol;
      if (rule.protocol !== "IP" && appProto !== proto) continue;
      const forward = inCidr(src, rule.source) && inCidr(dst, rule.destination) && portIn(port, rule.destinationPort);
      const backward = rule.direction === "<>" && inCidr(dst, rule.source) && inCidr(src, rule.destination);
      if (!forward && !backward) continue;
      const what = { pass: "allowed", drop: "dropped", alert: "allowed and logged as an alert", reject: "rejected (the client gets a reset)" }[rule.action];
      return `Rule ${i + 1} (${rule.action} ${rule.protocol} ${rule.source} ${rule.sourcePort} ${rule.direction} ${rule.destination} ${rule.destinationPort}) matched. The connection is ${what}.`;
    }
    return "No rule matched. The policy's stateful default action applies.";
  }
  if (d.format === "domain-list") {
    if (!host) return "Enter a domain. Domain list rules match the HTTP host header or the TLS SNI.";
    if (proto !== "TCP") return "Domain list rules only look at TCP traffic (HTTP and TLS).";
    const hit = ((d.domains as string[]) ?? []).find((e) => (e.startsWith(".") ? host === e.slice(1) || host.endsWith(e) : host === e));
    if (d.domainAction === "ALLOWLIST") {
      return hit ? `${host} matches ${hit} on the allow list. The connection is allowed.` : `${host} isn't on the allow list. The connection is dropped.`;
    }
    return hit ? `${host} matches ${hit} on the deny list. The connection is dropped.` : `${host} isn't on the deny list. Other rules decide.`;
  }
  return "Suricata rules can't be tested here.";
}

// ---------------- Transit gateways and mirroring ----------------

function createTgwAttachment(account: Account, region: string, id: string, name: string, v: Values, base: object) {
  const tgw = getResource(account.id, String(v.tgwId))!;
  let vpcId: string | null = null;
  const data: Record<string, unknown> = { ...base, tgwId: tgw.id, attachmentType: v.attachmentType };
  if (v.attachmentType === "vpc") {
    const subnets = (v.subnetIds as string[]).map((s) => getResource(account.id, s)!);
    const azs = subnets.map((s) => String(s.data.az));
    if (new Set(azs).size !== azs.length) throw new VpcInputError({ subnetIds: "Choose at most one subnet per Availability Zone." });
    const dup = list(region, account.id, "tgw-attachment").find((a) => a.data.tgwId === tgw.id && a.vpcId === v.vpcId);
    if (dup) throw new VpcInputError({ vpcId: `This VPC is already attached to ${tgw.id} (${dup.id}).` });
    vpcId = String(v.vpcId);
    data.subnetIds = v.subnetIds;
    data.cidr = getResource(account.id, vpcId)?.data.cidr ?? null;
  } else if (v.attachmentType === "vpn") {
    data.cgwId = v.cgwId;
  } else {
    if (v.peerTgwId === tgw.id) throw new VpcInputError({ peerTgwId: "Choose a different transit gateway to peer with." });
    data.peerTgwId = v.peerTgwId;
  }
  insert(account.id, region, {
    id, type: "tgw-attachment", name, vpcId, state: v.attachmentType === "peering" ? "pending-acceptance" : "available", data,
  });
  // Default association and propagation into the transit gateway's default route table.
  const rtb = tgw.data.defaultRouteTableId ? getResource(account.id, String(tgw.data.defaultRouteTableId)) : null;
  if (rtb) {
    const next = { ...rtb.data };
    if (tgw.data.defaultAssociation) next.attachmentIds = [...((rtb.data.attachmentIds as string[]) ?? []), id];
    if (tgw.data.defaultPropagation && data.cidr) {
      next.propagated = [...((rtb.data.propagated as object[]) ?? []), { destination: data.cidr, attachmentId: id }];
    }
    save(account.id, { ...rtb, data: next });
  }
  meter(account.id, id, "Transit gateway attachment", name, region, 0.05);
}

function parseMirrorRules(text: string, key: string) {
  const lines = ruleLines(text);
  if (lines.length > 10) throw new VpcInputError({ [key]: "Use up to 10 rules in each direction." });
  const seen = new Set<number>();
  return lines.map((line, i) => {
    const at = `Line ${i + 1}`;
    const [num, action, protocol, source, destination, port] = line.split(/\s+/);
    const n = Number(num);
    if (!Number.isInteger(n) || n < 1 || n > 32766) throw new VpcInputError({ [key]: `${at}: rule numbers go from 1 to 32766.` });
    if (seen.has(n)) throw new VpcInputError({ [key]: `${at}: rule number ${n} is used twice.` });
    seen.add(n);
    if (!/^(accept|reject)$/i.test(action ?? "")) throw new VpcInputError({ [key]: `${at}: action must be accept or reject.` });
    if (!/^(TCP|UDP|ICMP|ALL)$/i.test(protocol ?? "")) throw new VpcInputError({ [key]: `${at}: protocol must be TCP, UDP, ICMP or ALL.` });
    for (const c of [source, destination]) {
      if (!c || cidrError(c, "IPv4")) throw new VpcInputError({ [key]: `${at}: ${c ?? "address"} isn't a CIDR block like 10.0.0.0/16.` });
    }
    if (port) checkPort(port, at, key);
    return { rule: n, action: action.toLowerCase(), protocol: protocol.toUpperCase(), source, destination, port: port ?? "ANY" };
  }).sort((a, b) => a.rule - b.rule);
}

function parseTgwRoutes(accountUuid: string, tgwId: string, text: string) {
  const lines = ruleLines(text);
  if (lines.length > 100) throw new VpcInputError({ routes: "Use up to 100 static routes." });
  const seen = new Set<string>();
  return lines.map((line, i) => {
    const [destination, target] = line.split(/\s+/);
    const at = `Line ${i + 1}`;
    const err = destination ? cidrError(destination, "IPv4") : "Enter a destination CIDR.";
    if (err) throw new VpcInputError({ routes: `${at}: ${err}` });
    if (seen.has(destination)) throw new VpcInputError({ routes: `${at}: ${destination} is listed twice.` });
    seen.add(destination);
    if (target === "blackhole") return { destination, attachmentId: null, blackhole: true };
    const a = target ? getResource(accountUuid, target) : null;
    if (!a || (a.type as string) !== "tgw-attachment" || a.data.tgwId !== tgwId) {
      throw new VpcInputError({ routes: `${at}: ${target ?? "the target"} isn't an attachment of this transit gateway. Use an attachment ID or blackhole.` });
    }
    return { destination, attachmentId: a.id, blackhole: false };
  });
}

// ---------------- Resource groups ----------------

type TagFilter = { key: string; value: string };

function resourceGroupSettings(v: Values) {
  const lines = ruleLines(String(v.tagFilters ?? ""));
  if (!lines.length) throw new VpcInputError({ tagFilters: "Add at least one tag filter." });
  if (lines.length > 10) throw new VpcInputError({ tagFilters: "You can use up to 10 tag filters." });
  const seen = new Set<string>();
  const tagFilters: TagFilter[] = lines.map((line, i) => {
    const eq = line.indexOf("=");
    const key = (eq < 0 ? line : line.slice(0, eq)).trim();
    const value = eq < 0 ? "*" : line.slice(eq + 1).trim() || "*";
    if (!key || key.length > 128) throw new VpcInputError({ tagFilters: `Line ${i + 1}: tag keys are 1 to 128 characters.` });
    if (value.length > 256) throw new VpcInputError({ tagFilters: `Line ${i + 1}: tag values are up to 256 characters.` });
    if (seen.has(key)) throw new VpcInputError({ tagFilters: `Line ${i + 1}: ${key} is listed twice.` });
    seen.add(key);
    return { key, value };
  });
  const types = { includeInstances: !!v.includeInstances, includeSubnets: !!v.includeSubnets, includeEndpoints: !!v.includeEndpoints };
  if (!types.includeInstances && !types.includeSubnets && !types.includeEndpoints) {
    throw new VpcInputError({ tagFilters: "Choose at least one kind of resource to include." });
  }
  return { tagFilters, ...types };
}

function tagsOf(r: VpcResource): TagFilter[] {
  const tags = ((r.data.tags as TagFilter[]) ?? []).filter((t) => t && typeof t.key === "string");
  return r.name && !tags.some((t) => t.key === "Name") ? [{ key: "Name", value: r.name }, ...tags] : tags;
}

/**
 * Resources that currently belong to a resource group: every tag filter must match.
 * EC2 can call this to put new instances into firewall rules automatically.
 */
export function resourceGroupMembers(accountUuid: string, region: string, group: VpcResource) {
  const filters = (group.data.tagFilters as TagFilter[]) ?? [];
  const kinds = [
    group.data.includeInstances && "instance",
    group.data.includeSubnets && "subnet",
    group.data.includeEndpoints && "endpoint",
  ].filter(Boolean) as string[];
  return kinds
    .flatMap((k) => list(region, accountUuid, k))
    .filter((r) => {
      const tags = tagsOf(r);
      return filters.every((f) => tags.some((t) => t.key === f.key && (f.value === "*" || t.value === f.value)));
    });
}

function parseTlsScope(v: Values) {
  const cidrs = (key: string) => {
    const list = String(v[key] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const bad = list.find((c) => cidrError(c, "IPv4"));
    if (!list.length || bad) throw new VpcInputError({ [key]: bad ? `${bad}: ${cidrError(bad, "IPv4")}` : "Enter at least one CIDR block." });
    return list;
  };
  const ports = String(v.destinationPorts ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!ports.length) throw new VpcInputError({ destinationPorts: "Enter at least one port." });
  ports.forEach((p) => {
    if (/^any$/i.test(p)) throw new VpcInputError({ destinationPorts: "Use specific ports, like 443." });
    checkPort(p, p, "destinationPorts");
  });
  return { sourceCidrs: cidrs("sourceCidrs"), destinationCidrs: cidrs("destinationCidrs"), destinationPorts: ports };
}

function parseTlsCerts(v: Values) {
  const certs = ruleLines(String(v.certificateArns ?? ""));
  const ca = String(v.caCertificateArn ?? "").trim();
  if (certs.some((c) => !c.startsWith("arn:"))) throw new VpcInputError({ certificateArns: "Each line should be a certificate ARN starting with arn:." });
  if (ca && !ca.startsWith("arn:")) throw new VpcInputError({ caCertificateArn: "Enter a certificate ARN starting with arn:." });
  if (!certs.length && !ca) throw new VpcInputError({ certificateArns: "Add at least one server certificate or a CA certificate." });
  return { certificateArns: certs, caCertificateArn: ca || null };
}

function createVpn(account: Account, region: string, id: string, name: string, v: Values, base: object) {
  const cgw = getResource(account.id, String(v.cgwId))!;
  const target = v.targetType === "concentrator" ? getResource(account.id, String(v.concentratorId))! : getResource(account.id, String(v.vgwId))!;
  const routes = v.routing === "static" ? String(v.staticRoutes ?? "").split(",").map((s) => s.trim()).filter(Boolean) : [];
  const bad = routes.find((r) => cidrError(r, "IPv4"));
  if (bad) throw new VpcInputError({ staticRoutes: `${bad}: ${cidrError(bad, "IPv4")}` });
  // Two tunnels, each with its own outside address, /30 inside range and pre-shared key.
  const tunnels = [0, 1].map(() => {
    const third = Math.floor(Math.random() * 256);
    const fourth = Math.floor(Math.random() * 64) * 4;
    return {
      outsideIp: randomPublicIp(),
      insideCidr: `169.254.${third}.${fourth}/30`,
      rivanInsideIp: `169.254.${third}.${fourth + 1}`,
      customerInsideIp: `169.254.${third}.${fourth + 2}`,
      psk: randomBytes(24).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, 32),
      status: "DOWN",
    };
  });
  insert(account.id, region, {
    id, type: "vpn", name, vpcId: target.type === "vgw" ? target.vpcId : null, state: "available",
    data: {
      ...base, targetType: v.targetType, vgwId: target.type === "vgw" ? target.id : null,
      concentratorId: (target.type as string) === "vpn-concentrator" ? target.id : null, cgwId: cgw.id, customerIp: cgw.data.ipAddress,
      customerAsn: cgw.data.bgpAsn, rivanAsn: target.data.asn ?? 64512, routing: v.routing, staticRoutes: routes, tunnels,
    },
  });
  meter(account.id, id, "Site-to-Site VPN connection", name, region, hourlyRate("vpc:vpn-connection", region));
}

function createEndpoint(account: Account, region: string, id: string, name: string, v: Values, base: object) {
  const vpc = vpcOf(account.id, v.vpcId);
  const add = (state: string, data: object) =>
    insert(account.id, region, { id, type: "endpoint", name, vpcId: vpc.id, state, data: { ...base, ...data } });
  const iface = () => {
    let sgs = (v.securityGroupIds as string[]) ?? [];
    if (!sgs.length && vpc.data.defaultSecurityGroupId) sgs = [String(vpc.data.defaultSecurityGroupId)];
    return { subnetIds: v.subnetIds, securityGroupIds: sgs, privateDns: !!v.privateDns };
  };

  switch (v.category) {
    case "rivan": {
      const svc = String(v.serviceName);
      if (isGatewayEndpoint(v)) {
        const short = svc.split(".").pop();
        const rtbs = (v.routeTableIds as string[]) ?? [];
        for (const rtbId of rtbs) {
          const rt = getResource(account.id, rtbId)!;
          const routes = [...((rt.data.routes as object[]) ?? []), { destination: `pl-${short} (${svc})`, target: id, state: "active" }];
          save(account.id, { ...rt, data: { ...rt.data, routes } });
        }
        add("available", { serviceName: svc, endpointType: "Gateway", routeTableIds: rtbs });
      } else {
        add("available", { serviceName: svc, endpointType: "Interface", ...iface(), dnsName: `${id}.${svc.split(".").pop()}.${region}.vpce.rivan.internal` });
        meter(account.id, id, "Interface endpoint", name, region, 0.01);
      }
      return;
    }
    case "endpoint-service": {
      const svc = getResource(account.id, String(v.endpointServiceId))!;
      const pending = !!svc.data.acceptanceRequired;
      save(account.id, {
        ...svc,
        data: {
          ...svc.data,
          pendingConnections: Number(svc.data.pendingConnections ?? 0) + (pending ? 1 : 0),
          connections: Number(svc.data.connections ?? 0) + (pending ? 0 : 1),
        },
      });
      add(pending ? "pending-acceptance" : "available", {
        serviceName: svc.data.serviceName, endpointServiceId: svc.id, endpointType: "Interface", ...iface(),
      });
      meter(account.id, id, "Interface endpoint", name, region, 0.01);
      return;
    }
    case "resource": {
      const cfg = getResource(account.id, String(v.resourceConfigId))!;
      add("available", { serviceName: cfg.name, resourceConfigId: cfg.id, endpointType: "Resource", ...iface() });
      return;
    }
    case "service-network": {
      const sn = getResource(account.id, String(v.serviceNetworkId))!;
      add("available", { serviceName: sn.name, serviceNetworkId: sn.id, endpointType: "ServiceNetwork", ...iface() });
      return;
    }
    default:
      throw new VpcInputError({ category: "Choose an endpoint type." });
  }
}

// ---------------- Actions ----------------

/** Runs an Actions-menu item. Returns a message for actions that report a result (e.g. the DNS query test). */
export async function runNetworkAction(account: Account, id: string, actionId: string, input: Values): Promise<string | void> {
  const r = getResource(account.id, id);
  const spec = r && NETWORK_SPECS[r.type as NetworkType];
  if (!r || !spec) throw new VpcInputError({ resource: "Resource not found." });

  if (actionId === "rename") {
    const name = String(input?.name ?? "").trim();
    if (name.length > 255) throw new VpcInputError({ name: "Names can be up to 255 characters." });
    if (["service-network", "lattice-service", "resource-config", "resource-gateway", "target-group", "domain-verification"].includes(r.type)) {
      throw new VpcInputError({ name: "This resource's name can't be changed." });
    }
    const tags = ((r.data.tags as { key: string }[]) ?? []).filter((t) => t.key !== "Name");
    save(account.id, { ...r, name, data: { ...r.data, tags: name ? [{ key: "Name", value: name }, ...tags] : tags } });
    return;
  }

  const action = spec.actions.find((a) => a.id === actionId && a.kind !== "delete" && a.kind !== "rename");
  if (!action) throw new VpcInputError({ op: "Unknown action." });
  if (action.when && !action.when(r)) throw new VpcInputError({ op: "That action isn't available right now. Refresh and try again." });
  const options = buildOptions(account, r.region);
  const v = action.fields
    ? validateFields(action.fields, input ?? {}, { account, region: r.region, options, selfId: r.id }, { ...r.data, vpcId: r.vpcId })
    : {};
  const d = r.data;
  const update = (patch: Partial<VpcResource>) => save(account.id, { ...r, ...patch, data: { ...d, ...(patch.data ?? {}) } });

  switch (`${r.type}:${actionId}`) {
    case "eip:associate":
    case "eip:disassociate":
      try {
        if (actionId === "associate") associateAddress(account, r.id, String(v.instanceId));
        else disassociateAddress(account, r.id);
      } catch (err) {
        if (err instanceof Ec2InputError) throw new VpcInputError(err.errors);
        throw err;
      }
      return;
    case "igw:attach": {
      const taken = list(r.region, account.id, "igw").find((g) => g.vpcId === v.vpcId);
      if (taken) throw new VpcInputError({ vpcId: `That VPC already has internet gateway ${taken.id}.` });
      update({ vpcId: String(v.vpcId), state: "attached" });
      return;
    }
    case "igw:detach":
      assertUnused(account.id, r);
      update({ vpcId: null, state: "detached" });
      return;
    case "dhcp-options:associate-vpc": {
      const vpc = vpcOf(account.id, v.vpcId);
      save(account.id, { ...vpc, data: { ...vpc.data, dhcpOptionsId: r.id } });
      return;
    }
    case "prefix-list:modify": {
      const entries = parseEntries(String(v.entries ?? ""), d.addressFamily === "IPv6" ? "IPv6" : "IPv4", Number(v.maxEntries));
      update({ state: "modify-complete", data: { maxEntries: v.maxEntries, entries, version: Number(d.version ?? 1) + 1 } });
      return;
    }
    case "pcx:accept":
      update({ state: "active" });
      addNotification(account.id, "vpc", `Peering connection ${label(r)} is active. Add routes to use it.`);
      return;
    case "pcx:reject":
      update({ state: "rejected" });
      return;
    case "route-server:associate":
      update({ vpcId: String(v.vpcId) });
      return;
    case "route-server:disassociate":
      update({ vpcId: null });
      return;
    case "nacl:inbound":
    case "nacl:outbound":
    case "sg:inbound":
    case "sg:outbound":
      update({ data: { [actionId]: v[actionId] } });
      return;
    case "nacl:subnets": {
      const chosen = new Set(v.subnetIds as string[]);
      const vpc = getResource(account.id, String(r.vpcId));
      const fallback = String(vpc?.data.mainNetworkAclId ?? "");
      if (d.default && listResources(account.id, r.region, "subnet").some((s) => s.vpcId === r.vpcId && s.data.networkAclId === r.id && !chosen.has(s.id))) {
        throw new VpcInputError({ subnetIds: "Subnets can't leave the default network ACL here. Associate them with another network ACL instead." });
      }
      transaction(() => {
        for (const s of listResources(account.id, r.region, "subnet").filter((x) => x.vpcId === r.vpcId)) {
          const now = s.data.networkAclId;
          const next = chosen.has(s.id) ? r.id : now === r.id ? fallback : now;
          if (next !== now) save(account.id, { ...s, data: { ...s.data, networkAclId: next } });
        }
      });
      return;
    }
    case "endpoint-service:accept-connections": {
      transaction(() => {
        const eps = listResources(account.id, r.region, "endpoint").filter((e) => e.data.endpointServiceId === r.id && e.state === "pending-acceptance");
        for (const e of eps) save(account.id, { ...e, state: "available" });
        update({ data: { pendingConnections: 0, connections: Number(d.connections ?? 0) + eps.length } });
      });
      return;
    }
    case "service-network:vpcs":
      update({ data: { vpcIds: v.vpcIds } });
      return;
    case "lattice-service:networks":
    case "resource-config:networks":
      update({ data: { serviceNetworkIds: v.serviceNetworkIds } });
      return;
    case "lattice-service:routing":
      update({ data: { protocol: v.protocol, port: v.port, targetGroupId: v.targetGroupId || null } });
      return;
    case "target-group:targets": {
      const lines = String(v.targets ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length > 100) throw new VpcInputError({ targets: "You can register up to 100 targets." });
      const targets = lines.map((line, i) => {
        const [target, port] = line.split(":");
        const ok =
          d.targetType === "INSTANCE" ? /^i-[0-9a-f]{8,17}$/.test(target)
          : d.targetType === "IP" ? IPV4(target)
          : /^[A-Za-z0-9_-]{1,64}$/.test(target);
        if (!ok) {
          const want = d.targetType === "INSTANCE" ? "an instance ID like i-0abc12345def67890" : d.targetType === "IP" ? "an IPv4 address" : "a name";
          throw new VpcInputError({ targets: `Line ${i + 1}: enter ${want}.` });
        }
        if (port && portError(port)) throw new VpcInputError({ targets: `Line ${i + 1}: ${portError(port)}` });
        return { id: target, port: port ? Number(port) : d.port ?? null, health: "unavailable" };
      });
      update({ data: { targets } });
      return;
    }
    case "domain-verification:check": {
      let records: string[][] = [];
      try {
        records = await Promise.race([
          dnsPromises.resolveTxt(String(d.txtName)),
          new Promise<string[][]>((_, rej) => setTimeout(() => rej(new Error("timeout")), 5000)),
        ]);
      } catch {
        records = [];
      }
      const found = records.some((parts) => parts.join("") === d.txtValue);
      update({ state: found ? "verified" : "pending", data: { lastChecked: Date.now() } });
      if (!found) throw new VpcInputError({ op: `No matching TXT record at ${String(d.txtName)} yet. DNS changes can take a while to show up.` });
      addNotification(account.id, "vpc", `Verified domain ${String(d.domainName)}.`);
      return;
    }
    case "dns-rule-group:rules":
      update({ data: { rules: v.rules } });
      return;
    case "dns-rule-group:vpcs":
      update({ data: { vpcIds: v.vpcIds } });
      return;
    case "dns-rule-group:test":
      return testDnsQuery(account.id, r, String(v.query));
    case "dns-domain-list:domains":
      update({ data: { domains: parseDomains(String(v.domains)) } });
      return;
    case "firewall:policy":
      update({ data: { policyId: v.policyId } });
      return;
    case "firewall:subnets": {
      const subnets = (v.subnetIds as string[]).map((s) => getResource(account.id, s)!);
      const azs = subnets.map((s) => String(s.data.az));
      if (new Set(azs).size !== azs.length) throw new VpcInputError({ subnetIds: "Choose at most one subnet per Availability Zone." });
      const old = (d.endpoints as { subnetId: string; endpointId: string }[]) ?? [];
      const endpoints = subnets.map((s) => ({
        az: String(s.data.az), subnetId: s.id, endpointId: old.find((e) => e.subnetId === s.id)?.endpointId ?? `vpce-${hex(17)}`,
      }));
      update({ data: { subnetIds: v.subnetIds, endpoints } });
      return;
    }
    case "firewall:protection":
      update({ data: { deleteProtection: v.deleteProtection } });
      return;
    case "firewall-policy:groups":
      update({ data: {
        statelessRuleGroupIds: v.statelessRuleGroupIds, statefulRuleGroupIds: v.statefulRuleGroupIds,
        tlsInspectionId: v.tlsInspectionId || null, version: Number(d.version ?? 1) + 1,
      } });
      return;
    case "nfw-rule-group:rules":
      update({ data: nfwRules(d, v) });
      return;
    case "nfw-rule-group:test":
      return testTraffic(r, v);
    case "rds-subnet-group:edit":
      update({ data: { description: v.description, subnetIds: twoAzSubnets(account.id, v.subnetIds as string[]) } });
      return;
    case "rds-param-group:parameters": {
      update({ data: { parameters: parseParameters(String(v.parameters ?? ""), String(d.family)) } });
      for (const inst of list(r.region, account.id, "rds-instance").filter((i) => i.data.paramGroupId === r.id)) {
        save(account.id, { ...inst, data: { ...inst.data, paramStatus: "pending-reboot" } });
      }
      return;
    }
    case "rds-option-group:add-option": {
      const opts = (d.options as { name: string }[]) ?? [];
      const option = String(v.option);
      if (option === "MEMCACHED" && !(d.engine === "mysql" && d.major === "8.0")) throw new VpcInputError({ option: "MEMCACHED is only for MySQL 8.0." });
      if (opts.some((o) => o.name === option)) throw new VpcInputError({ option: `${option} is already in this group.` });
      update({ data: { options: [...opts, { name: option, addedAt: Date.now() }] } });
      return;
    }
    case "rds-option-group:delete-option": {
      const opts = (d.options as { name: string }[]) ?? [];
      if (!opts.some((o) => o.name === v.option)) throw new VpcInputError({ option: `${String(v.option)} isn't in this group.` });
      update({ data: { options: opts.filter((o) => o.name !== v.option) } });
      return;
    }
    case "rds-proxy:modify":
      update({ data: { idleTimeout: v.idleTimeout, requireTls: v.requireTls } });
      return;
    case "rds-event-sub:modify":
      update({ state: v.enabled ? "active" : "disabled", data: { email: v.email, categories: v.categories, enabled: v.enabled } });
      return;
    case "va-instance:providers":
      update({ data: { trustProviderIds: v.trustProviderIds } });
      return;
    case "va-group:policy":
      update({ data: { policy: v.policy } });
      return;
    case "tgw:modify":
      update({ data: { description: v.description, dnsSupport: v.dnsSupport, vpnEcmp: v.vpnEcmp } });
      return;
    case "tgw-route-table:routes":
      update({ data: { routes: parseTgwRoutes(account.id, String(d.tgwId), String(v.routes ?? "")) } });
      return;
    case "tgw-route-table:associations": {
      const ids = v.attachmentIds as string[];
      const wrong = ids.find((a) => getResource(account.id, a)?.data.tgwId !== d.tgwId);
      if (wrong) throw new VpcInputError({ attachmentIds: `${wrong} belongs to a different transit gateway.` });
      // An attachment can be associated with only one route table.
      const other = list(r.region, account.id, "tgw-route-table").find(
        (t) => t.id !== r.id && ((t.data.attachmentIds as string[]) ?? []).some((a) => ids.includes(a)),
      );
      if (other) throw new VpcInputError({ attachmentIds: `An attachment you chose is already associated with ${label(other)}.` });
      update({ data: { attachmentIds: ids } });
      return;
    }
    case "mirror-filter:rules":
      update({ data: {
        inboundRules: parseMirrorRules(String(v.inboundRules ?? ""), "inboundRules"),
        outboundRules: parseMirrorRules(String(v.outboundRules ?? ""), "outboundRules"),
      } });
      return;
    case "nfw-resource-group:filters":
      update({ data: resourceGroupSettings(v) });
      return;
    case "vpc-endpoint-association:describe":
      update({ data: { description: v.description } });
      return;
    case "tls-inspection:scope":
      update({ data: parseTlsScope(v) });
      return;
    case "tls-inspection:certificates":
      update({ data: parseTlsCerts(v) });
      return;
    case "vgw:attach": {
      const taken = list(r.region, account.id, "vgw").find((g) => g.vpcId === v.vpcId);
      if (taken) throw new VpcInputError({ vpcId: `That VPC already has virtual private gateway ${taken.id}.` });
      update({ vpcId: String(v.vpcId), data: { attachment: "attached" } });
      for (const c of list(r.region, account.id, "vpn").filter((x) => x.data.vgwId === r.id)) save(account.id, { ...c, vpcId: String(v.vpcId) });
      return;
    }
    case "vgw:detach":
      assertUnused(account.id, r, ["vpn"]);
      update({ vpcId: null, data: { attachment: "detached" } });
      for (const c of list(r.region, account.id, "vpn").filter((x) => x.data.vgwId === r.id)) save(account.id, { ...c, vpcId: null });
      return;
    case "client-vpn:associate": {
      const assoc = (d.associations as { subnetId: string }[]) ?? [];
      const subnet = getResource(account.id, String(v.subnetId))!;
      if (assoc.some((a) => a.subnetId === subnet.id)) throw new VpcInputError({ subnetId: "That subnet is already associated." });
      const sameAz = assoc.find((a) => (a as { az?: string }).az === subnet.data.az);
      if (sameAz) throw new VpcInputError({ subnetId: `There's already a subnet associated in ${String(subnet.data.az)}.` });
      update({ state: "available", data: { associations: [...assoc, { id: `cvpn-assoc-${hex(17)}`, subnetId: subnet.id, az: subnet.data.az }] } });
      return;
    }
    case "client-vpn:authorize": {
      const dest = String(v.destination);
      const err = cidrError(dest, "IPv4");
      if (err) throw new VpcInputError({ destination: err });
      const rules = (d.authorizationRules as { destination: string; group: string }[]) ?? [];
      const group = v.group === "group" ? String(v.groupId) : "All users";
      if (rules.some((x) => x.destination === dest && x.group === group)) throw new VpcInputError({ destination: "That rule already exists." });
      update({ data: { authorizationRules: [...rules, { destination: dest, group }] } });
      return;
    }
    default:
      throw new VpcInputError({ op: "Unknown action." });
  }
}

/** Walk a rule group's rules for one query, like DNS Firewall would. */
function testDnsQuery(accountUuid: string, r: VpcResource, query: string): string {
  const lists = domainListsById(accountUuid, r.region);
  const rules = [...((r.data.rules as (DnsRule & { autoAllowlist?: { id: string; domains: string[] } })[]) ?? [])].sort(
    (a, b) => a.priority - b.priority,
  );
  const vpcNote = ((r.data.vpcIds as string[]) ?? []).length
    ? ""
    : " This rule group isn't associated with any VPC yet, so no real queries are filtered.";
  for (const rule of rules) {
    if (rule.action === "AUTO_ALLOWLIST") {
      const al = rule.autoAllowlist ?? { id: `rslvr-fdl-${hex(17)}`, domains: [] };
      if (!al.domains.includes(query.toLowerCase())) {
        al.domains = [...al.domains, query.toLowerCase()].slice(-1000);
        const next = rules.map((x) => (x.name === rule.name ? { ...x, autoAllowlist: al } : x));
        save(accountUuid, { ...r, data: { ...r.data, rules: next } });
      }
      return `Rule ${rule.priority} "${rule.name}" (Automated Allowlist) matched. ${query} is allowed and added to the allowlist.${vpcNote}`;
    }
    const lst = lists.get(rule.domainListId);
    const entry = lst?.domains.find((e) => domainMatches(e, query));
    if (!entry) continue;
    const where = `Rule ${rule.priority} "${rule.name}" matched ${entry} in ${lst!.name}.`;
    if (rule.action === "ALLOW") return `${where} The query is allowed.${vpcNote}`;
    if (rule.action === "ALERT") return `${where} The query is allowed and an alert is logged.${vpcNote}`;
    const resp =
      rule.blockResponse === "NXDOMAIN" ? "an NXDOMAIN answer (domain doesn't exist)"
      : rule.blockResponse === "OVERRIDE" ? `the address of ${rule.overrideDomain}`
      : "an empty NODATA answer";
    return `${where} The query is blocked and the client gets ${resp}.${vpcNote}`;
  }
  return `No rule matched ${query}, so it's resolved normally.${vpcNote}`;
}

// ---------------- Delete ----------------

export function deleteNetworkResource(accountUuid: string, id: string) {
  const r = getResource(accountUuid, id);
  const spec = r && NETWORK_SPECS[r.type as NetworkType];
  if (!r || !spec) throw new VpcInputError({ resource: "Resource not found." });
  const isDefaultSg = r.type === "sg" && r.data.groupName === "default";
  if (r.data.default || isDefaultSg) throw new VpcInputError({ op: `The default ${spec.noun} can't be deleted.` });

  switch (r.type as NetworkType) {
    case "igw":
      if (r.state === "attached") throw new VpcInputError({ op: "Detach this internet gateway from its VPC first." });
      break;
    case "eip":
      if (r.data.associatedWith) throw new VpcInputError({ op: `This address is used by ${String(r.data.associatedWith)}. Delete that NAT gateway first.` });
      break;
    case "route-server":
      if (r.vpcId) throw new VpcInputError({ op: "Disassociate the route server from its VPC first." });
      break;
    case "dns-rule-group": {
      // VPCs deleted since don't count.
      const live = ((r.data.vpcIds as string[]) ?? []).filter((v) => getResource(accountUuid, v)?.type === "vpc");
      if (live.length) throw new VpcInputError({ op: "Remove this rule group's VPC associations first." });
      break;
    }
    case "firewall":
      if (r.data.deleteProtection) throw new VpcInputError({ op: "Turn off delete protection first." });
      break;
    case "vgw":
      if (r.data.attachment === "attached") throw new VpcInputError({ op: "Detach the gateway from its VPC first." });
      break;
  }
  // The NAT gateway's own Elastic IP and the endpoint's own routes are cleaned up below.
  const tgwTables = (r.type as string) === "tgw" || (r.type as string) === "tgw-attachment"
    ? referencedBy(accountUuid, r.id).filter((x) => (x.type as string) === "tgw-route-table")
    : [];
  if ((r.type as string) === "tgw-attachment") {
    const routed = tgwTables.find((t) => ((t.data.routes as { attachmentId: string | null }[]) ?? []).some((x) => x.attachmentId === r.id));
    if (routed) throw new VpcInputError({ op: `Transit gateway route table ${label(routed)} has a static route to this attachment. Remove it first.` });
  }
  if ((r.type as string) === "tgw" && tgwTables.some((t) => !t.data.default)) {
    const t = tgwTables.find((x) => !x.data.default)!;
    throw new VpcInputError({ op: `Transit gateway route table ${label(t)} still uses this transit gateway. Remove it there first.` });
  }
  const ignore =
    r.type === "nat" ? ["eip"]
    : r.type === "endpoint" ? ["route-table", "endpoint-service"]
    : (r.type as string) === "tgw" || (r.type as string) === "tgw-attachment" ? ["tgw-route-table"]
    : [];
  assertUnused(accountUuid, r, ignore);

  transaction(() => {
    if (r.type === "nat" && r.data.eipId) {
      const eip = getResource(accountUuid, String(r.data.eipId));
      if (eip) save(accountUuid, { ...eip, state: "unassociated", data: { ...eip.data, associatedWith: null } });
    }
    if (r.type === "endpoint") {
      for (const rt of referencedBy(accountUuid, r.id).filter((x) => x.type === "route-table")) {
        const routes = ((rt.data.routes as { target?: string }[]) ?? []).filter((x) => x.target !== r.id);
        save(accountUuid, { ...rt, data: { ...rt.data, routes } });
      }
      const svc = r.data.endpointServiceId ? getResource(accountUuid, String(r.data.endpointServiceId)) : null;
      if (svc) {
        const key = r.state === "pending-acceptance" ? "pendingConnections" : "connections";
        save(accountUuid, { ...svc, data: { ...svc.data, [key]: Math.max(0, Number(svc.data[key] ?? 0) - 1) } });
      }
    }
    for (const t of tgwTables) {
      if ((r.type as string) === "tgw") {
        db.prepare("DELETE FROM vpc_resources WHERE account_id = ? AND id = ?").run(accountUuid, t.id);
      } else {
        save(accountUuid, { ...t, data: {
          ...t.data,
          attachmentIds: ((t.data.attachmentIds as string[]) ?? []).filter((a) => a !== r.id),
          propagated: ((t.data.propagated as { attachmentId: string }[]) ?? []).filter((p) => p.attachmentId !== r.id),
        } });
      }
    }
    stopMeter(accountUuid, r.id);
    db.prepare("DELETE FROM vpc_resources WHERE account_id = ? AND id = ?").run(accountUuid, r.id);
    addNotification(accountUuid, "vpc", `${r.type === "eip" ? "Released" : "Deleted"} ${spec.noun} ${label(r)}.`);
  });
}

// ---------------- For other services (EC2, RDS, S3) ----------------

/**
 * Networking that a new instance, database or bucket policy can use in a VPC.
 * EC2 picks a subnet and security groups; RDS builds a subnet group from `subnets`;
 * S3 checks `gatewayEndpoints` for private access.
 */
export function networkingForVpc(accountUuid: string, region: string, vpcId: string) {
  const inVpc = (t: string) => list(region, accountUuid, t).filter((r) => r.vpcId === vpcId);
  return {
    subnets: inVpc("subnet"),
    securityGroups: inVpc("sg"),
    networkAcls: inVpc("nacl"),
    gatewayEndpoints: inVpc("endpoint").filter((e) => e.data.endpointType === "Gateway"),
    interfaceEndpoints: inVpc("endpoint").filter((e) => e.data.endpointType === "Interface"),
    targetGroups: inVpc("target-group"),
    prefixLists: list(region, accountUuid, "prefix-list"),
  };
}

/** Add one target (an EC2 instance ID or IP) to a target group, e.g. when an instance launches. */
export function registerTarget(accountUuid: string, targetGroupId: string, target: string, port?: number) {
  const tg = getResource(accountUuid, targetGroupId);
  if (!tg || tg.type !== ("target-group" as VpcType)) throw new VpcInputError({ targetGroupId: "Target group not found." });
  const targets = ((tg.data.targets as { id: string }[]) ?? []).filter((t) => t.id !== target);
  save(accountUuid, { ...tg, data: { ...tg.data, targets: [...targets, { id: target, port: port ?? tg.data.port ?? null, health: "initial" }] } });
}

export { NETWORK_TYPES };
export type { NetworkType };
