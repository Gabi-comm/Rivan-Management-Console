import "server-only";
import { conditionMatches, glob, type PolicyContext } from "./s3-policy";
import { expandActionPattern, findAction, getService, listServices } from "./iam-catalog";
import { arr, statementsOf } from "./iam-policy-doc";
import { ACCESS_LEVELS, type PolicyDocument, type PolicyStatement } from "./iam-types";

/**
 * IAM policy grammar, validation, summaries and the evaluation logic AWS documents:
 * explicit Deny > (resource-based Allow | identity Allow ∩ boundary ∩ session policy) > implicit deny.
 */

export class PolicyError extends Error {
  constructor(public errors: string[]) {
    super(errors[0] ?? "Invalid policy.");
  }
}

export type PolicyKind = "identity" | "trust" | "boundary";
export type ParsedPolicy = { doc: PolicyDocument; statements: PolicyStatement[] };

const STATEMENT_KEYS = ["Sid", "Effect", "Action", "NotAction", "Resource", "NotResource", "Principal", "NotPrincipal", "Condition"];
const CONDITION_OPS = /^(ForAllValues:|ForAnyValue:)?(String(Not)?Equals(IgnoreCase)?|String(Not)?Like|Numeric(Not)?Equals|Numeric(LessThan|GreaterThan)(Equals)?|Date(Not)?Equals|Date(LessThan|GreaterThan)(Equals)?|Bool|BinaryEquals|(Not)?IpAddress|Arn(Not)?(Equals|Like)|Null)(IfExists)?$/;

/** Size limits AWS applies (characters, whitespace excluded). */
export const POLICY_LIMITS = { managed: 6144, userInline: 2048, roleInline: 10240, groupInline: 5120, trust: 2048 };

/** Parse and validate. Errors read like the IAM console's ("Invalid Action: …"). */
export function parsePolicyDocument(text: string, kind: PolicyKind = "identity", limit = POLICY_LIMITS.managed): ParsedPolicy {
  const errors: string[] = [];
  let doc: PolicyDocument;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new PolicyError([`Malformed policy document: ${e instanceof Error ? e.message : "invalid JSON"}.`]);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new PolicyError(["The policy must be a JSON object."]);
  if (text.replace(/\s/g, "").length > limit) errors.push(`Policy size exceeds the ${limit} character quota.`);
  if (doc.Version !== undefined && doc.Version !== "2012-10-17" && doc.Version !== "2008-10-17")
    errors.push('Invalid Version: use "2012-10-17".');
  for (const key of Object.keys(doc)) if (!["Version", "Id", "Statement"].includes(key)) errors.push(`Unsupported element: ${key}.`);
  const statements = statementsOf(doc);
  if (!statements.length) errors.push("Missing Statement: add at least one statement.");
  const sids = new Set<string>();
  statements.forEach((s, i) => {
    const at = statements.length > 1 ? ` (statement ${i + 1})` : "";
    if (!s || typeof s !== "object") return errors.push(`Statement${at} must be an object.`);
    for (const key of Object.keys(s)) if (!STATEMENT_KEYS.includes(key)) errors.push(`Unsupported element ${key}${at}.`);
    if (s.Sid !== undefined) {
      if (typeof s.Sid !== "string" || !/^[A-Za-z0-9]*$/.test(s.Sid)) errors.push(`Invalid Sid${at}: use letters and numbers only.`);
      else if (s.Sid && sids.has(s.Sid)) errors.push(`Duplicate Sid ${s.Sid}: Sids must be unique.`);
      else sids.add(s.Sid);
    }
    if (s.Effect !== "Allow" && s.Effect !== "Deny") errors.push(`Invalid Effect${at}: use Allow or Deny.`);
    const actions = arr(s.Action ?? s.NotAction);
    if ((s.Action === undefined) === (s.NotAction === undefined)) errors.push(`Statement${at} needs exactly one of Action or NotAction.`);
    else if (!actions.length) errors.push(`No actions specified${at}. Specify at least one action for the selected services.`);
    for (const a of actions) {
      const err = actionError(a);
      if (err) errors.push(err + at);
    }
    if (kind === "trust") {
      if (s.Principal === undefined && s.NotPrincipal === undefined) errors.push(`Missing Principal${at}: trust policies must name who can assume the role.`);
      if (s.Resource !== undefined || s.NotResource !== undefined) errors.push(`Unsupported Resource${at}: trust policies don't use Resource.`);
      for (const a of actions) if (!/^sts:(\*|AssumeRole.*|TagSession|SetSourceIdentity|SetContext)$/i.test(String(a)) && a !== "*")
        errors.push(`Invalid Action ${a}${at}: trust policies only allow sts:AssumeRole actions.`);
    } else {
      if (s.Principal !== undefined || s.NotPrincipal !== undefined) errors.push(`Unsupported Principal${at}: identity-based policies can't specify a principal.`);
      if ((s.Resource === undefined) === (s.NotResource === undefined)) errors.push(`Statement${at} needs exactly one of Resource or NotResource.`);
      else {
        const resources = arr(s.Resource ?? s.NotResource);
        if (!resources.length) errors.push(`No resources specified${at}. Choose All or add ARNs.`);
        for (const r of resources)
          if (typeof r !== "string" || (r !== "*" && !/^arn:[^:]*:[^:]*:[^:]*:[^:]*:.+$/.test(r))) errors.push(`Invalid Resource ${String(r)}${at}: use * or an ARN.`);
      }
    }
    if (s.Condition !== undefined) {
      if (!s.Condition || typeof s.Condition !== "object" || Array.isArray(s.Condition)) errors.push(`Invalid Condition${at}.`);
      else
        for (const [op, block] of Object.entries(s.Condition)) {
          if (!CONDITION_OPS.test(op)) errors.push(`Invalid condition operator ${op}${at}.`);
          if (!block || typeof block !== "object" || !Object.keys(block).length) errors.push(`Condition ${op} needs at least one key${at}.`);
        }
    }
  });
  if (errors.length) throw new PolicyError(errors);
  return { doc, statements };
}

function actionError(a: unknown): string | null {
  if (typeof a !== "string") return "Invalid Action: actions must be strings.";
  if (a === "*") return null;
  const m = /^([a-z0-9-]+):([A-Za-z0-9*?]+)$/i.exec(a);
  if (!m) return `Invalid Action: ${a} must look like service:Action.`;
  const svc = getService(m[1]);
  if (!svc) return `Invalid Service: ${m[1]} is not a service prefix.`;
  if (/[*?]/.test(m[2])) return expandActionPattern(m[1], m[2]).length ? null : `Invalid Action: ${a} doesn't match any ${m[1]} action.`;
  return findAction(a) ? null : `Invalid Action: The action ${a} does not exist.`;
}

// ---------- Evaluation ----------

const normArn = (s: string) => s.replace(/^arn:rivan:/, "arn:aws:");

/** ${aws:username} style policy variables. */
function substitute(value: string, ctx: PolicyContext) {
  return value.replace(/\$\{([^}]+)\}/g, (all, key: string) => {
    if (key === "*" || key === "?" || key === "$") return key;
    const v = ctx[key];
    return typeof v === "string" ? v : all;
  });
}

function matchesStatement(s: PolicyStatement, action: string, resource: string, ctx: PolicyContext, ignoreResource = false) {
  const actionHit = arr(s.Action ?? s.NotAction).some((a) => glob(String(a).toLowerCase(), action.toLowerCase()));
  if (s.NotAction ? actionHit : !actionHit) return false;
  if (!ignoreResource) {
    const res = normArn(resource);
    const resHit = arr(s.Resource ?? s.NotResource).some((r) => glob(normArn(substitute(String(r), ctx)), res));
    if (s.NotResource ? resHit : !resHit) return false;
  }
  return Object.entries(s.Condition ?? {}).every(([rawOp, block]) => {
    const ifExists = rawOp.endsWith("IfExists");
    const op = rawOp.replace(/IfExists$/, "").replace(/^(ForAllValues|ForAnyValue):/, "");
    return Object.entries(block).every(([key, expected]) => {
      const actualKey = Object.keys(ctx).find((k) => k.toLowerCase() === key.toLowerCase());
      const actual = actualKey ? ctx[actualKey] : undefined;
      if (actual === undefined && ifExists) return true;
      const exp = arr(expected).map((v) => (typeof v === "string" ? normArn(substitute(v, ctx)) : v));
      const val = typeof actual === "string" ? normArn(actual) : actual;
      const opName = op.startsWith("Arn") ? op.replace("Arn", "String") : op.replace("IgnoreCase", "");
      if (op.includes("IgnoreCase"))
        return conditionMatches(opName, typeof val === "string" ? val.toLowerCase() : val, exp.map((v) => (typeof v === "string" ? v.toLowerCase() : v)));
      return conditionMatches(opName, val, exp);
    });
  });
}

export type Matched = { source: string; sid: string | null; effect: "Allow" | "Deny" };
export type NamedPolicy = { source: string; doc: PolicyDocument };

/** One set of policies → "Allow" | "Deny" | null, plus which statements matched. */
export function decide(policies: NamedPolicy[], action: string, resource: string, ctx: PolicyContext = {}, ignoreResource = false) {
  const matched: Matched[] = [];
  let decision: "Allow" | "Deny" | null = null;
  for (const p of policies)
    for (const s of statementsOf(p.doc))
      if (matchesStatement(s, action, resource, ctx, ignoreResource)) {
        matched.push({ source: p.source, sid: s.Sid ?? null, effect: s.Effect });
        if (s.Effect === "Deny") decision = "Deny";
        else if (decision !== "Deny") decision = "Allow";
      }
  return { decision, matched };
}

export type EvaluationInput = {
  action: string;
  resource: string;
  context?: PolicyContext;
  identity: NamedPolicy[];
  boundary?: NamedPolicy | null;
  session?: NamedPolicy | null;
  /** Result of the resource-based policy (bucket policy…) for this principal, already principal-filtered. */
  resourcePolicy?: "Allow" | "Deny" | null;
};

export function evaluate(input: EvaluationInput) {
  const ctx = input.context ?? {};
  const id = decide(input.identity, input.action, input.resource, ctx);
  const boundary = input.boundary ? decide([input.boundary], input.action, input.resource, ctx) : null;
  const session = input.session ? decide([input.session], input.action, input.resource, ctx) : null;
  const matched = [...id.matched, ...(boundary?.matched ?? []), ...(session?.matched ?? [])];
  if (id.decision === "Deny" || boundary?.decision === "Deny" || session?.decision === "Deny" || input.resourcePolicy === "Deny")
    return { decision: "explicitDeny" as const, matched };
  if (input.resourcePolicy === "Allow") return { decision: "allowed" as const, matched };
  const ok = id.decision === "Allow" && (!boundary || boundary.decision === "Allow") && (!session || session.decision === "Allow");
  return { decision: ok ? ("allowed" as const) : ("implicitDeny" as const), matched };
}

// ---------- Summary ----------

export type ServiceSummary = {
  prefix: string;
  service: string;
  accessLevel: string;
  resource: string;
  condition: string;
  actions: string[];
};

/** Policy summary like the IAM console's "Permissions defined in this policy". */
export function summarize(doc: PolicyDocument) {
  const totals = listServices().length;
  const build = (effect: "Allow" | "Deny") => {
    const by = new Map<string, { actions: Set<string>; resources: Set<string>; conditions: Set<string> }>();
    for (const s of statementsOf(doc)) {
      if (s.Effect !== effect) continue;
      const patterns = arr(s.Action ?? s.NotAction).map(String);
      const prefixes = new Set<string>();
      for (const p of patterns) {
        if (p === "*") listServices().forEach((x) => prefixes.add(x.prefix));
        else prefixes.add(p.split(":")[0].toLowerCase());
      }
      for (const prefix of prefixes) {
        const svc = getService(prefix);
        if (!svc) continue;
        let names = new Set<string>();
        for (const p of patterns) {
          if (p === "*") svc.actions.forEach((a) => names.add(a.n));
          else if (p.split(":")[0].toLowerCase() === prefix) expandActionPattern(prefix, p.split(":")[1]).forEach((n) => names.add(n));
        }
        if (s.NotAction) names = new Set(svc.actions.map((a) => a.n).filter((n) => !names.has(n)));
        if (!names.size) continue;
        const entry = by.get(prefix) ?? { actions: new Set(), resources: new Set(), conditions: new Set() };
        names.forEach((n) => entry.actions.add(n));
        const res = arr(s.Resource ?? s.NotResource).map(String);
        if (s.NotResource) entry.resources.add(`All resources except ${res.join(", ")}`);
        else res.forEach((r) => entry.resources.add(r === "*" ? "All resources" : r));
        for (const [op, block] of Object.entries(s.Condition ?? {}))
          for (const [k, v] of Object.entries(block)) entry.conditions.add(`${k} | ${op} | ${arr(v).join(", ")}`);
        by.set(prefix, entry);
      }
    }
    return [...by.entries()]
      .map(([prefix, e]): ServiceSummary => {
        const svc = getService(prefix)!;
        return {
          prefix,
          service: svc.name.replace(/^(AWS|Amazon) /, ""),
          accessLevel: accessLevelLabel(prefix, e.actions),
          resource: e.resources.has("All resources") ? "All resources" : [...e.resources].join("\n") || "None",
          condition: [...e.conditions].join("\n") || "None",
          actions: [...e.actions].sort(),
        };
      })
      .sort((a, b) => a.service.localeCompare(b.service));
  };
  return { allow: build("Allow"), deny: build("Deny"), totalServices: totals };
}

function accessLevelLabel(prefix: string, allowed: Set<string>) {
  const svc = getService(prefix)!;
  const full: string[] = [];
  const limited: string[] = [];
  ACCESS_LEVELS.forEach((level, i) => {
    const of = svc.actions.filter((a) => a.l === i);
    const got = of.filter((a) => allowed.has(a.n)).length;
    if (!got) return;
    (got === of.length ? full : limited).push(level);
  });
  if (!limited.length && full.length === ACCESS_LEVELS.filter((_, i) => svc.actions.some((a) => a.l === i)).length) return "Full access";
  return [full.length ? `Full: ${full.join(", ")}` : "", limited.length ? `Limited: ${limited.join(", ")}` : ""].filter(Boolean).join(" ");
}
