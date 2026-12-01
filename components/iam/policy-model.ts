/** Visual policy editor model: permission blocks ⇄ IAM policy JSON (client safe). */
import { arr, pretty, statementsOf } from "@/lib/iam-policy-doc";
import type { CatalogAction, CatalogService, ConditionBlock, PolicyDocument, PolicyStatement } from "@/lib/iam-types";

export type ConditionRow = { key: string; qualifier: "" | "ForAnyValue" | "ForAllValues"; op: string; ifExists: boolean; values: string[] };

export type Block = {
  id: string;
  sid: string | null;
  service: string | null;
  effect: "Allow" | "Deny";
  /** Every action of the service (svc:*). */
  all: boolean;
  /** Exact action names, without the prefix. */
  actions: string[];
  /** Wildcard patterns typed under "Add actions", without the prefix (e.g. Describe*). */
  manual: string[];
  resourceMode: "all" | "specific";
  /** resource type → ARNs; "*any*" marks "Any in this account". */
  arns: Record<string, string[]>;
  /** ARNs that matched no resource type of the service. */
  otherArns: string[];
  conditions: ConditionRow[];
};

export const ANY = "*any*";
export const OPERATORS = [
  "StringEquals", "StringNotEquals", "StringEqualsIgnoreCase", "StringNotEqualsIgnoreCase", "StringLike", "StringNotLike",
  "NumericEquals", "NumericNotEquals", "NumericLessThan", "NumericLessThanEquals", "NumericGreaterThan", "NumericGreaterThanEquals",
  "DateEquals", "DateNotEquals", "DateLessThan", "DateLessThanEquals", "DateGreaterThan", "DateGreaterThanEquals",
  "Bool", "BinaryEquals", "IpAddress", "NotIpAddress", "ArnEquals", "ArnLike", "ArnNotEquals", "ArnNotLike", "Null",
];

let seq = 0;
export const newBlock = (over: Partial<Block> = {}): Block => ({
  id: `b${++seq}`, sid: null, service: null, effect: "Allow", all: false, actions: [], manual: [],
  resourceMode: "specific", arns: {}, otherArns: [], conditions: [], ...over,
});

export const stripType = (r: string) => r.replace(/[?*]$/, "");

const patternRe = (p: string) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".")}$`, "i");

/** Actions a block grants, as catalog entries. */
export function blockActions(b: Block, svc: CatalogService | undefined): CatalogAction[] {
  if (!svc) return [];
  if (b.all) return svc.actions;
  const exact = new Set(b.actions.map((a) => a.toLowerCase()));
  const pats = b.manual.map(patternRe);
  return svc.actions.filter((a) => exact.has(a.n.toLowerCase()) || pats.some((re) => re.test(a.n)));
}

/** Resource types the chosen actions use, each with the actions that use it. */
export function resourceTypesFor(b: Block, svc: CatalogService | undefined) {
  const out = new Map<string, string[]>();
  for (const a of blockActions(b, svc))
    for (const r of a.r) {
      const t = stripType(r);
      if (!svc?.resources[t]) continue;
      out.set(t, [...(out.get(t) ?? []), a.n]);
    }
  return out;
}

/** "arn:${Partition}:ec2:${Region}:${Account}:instance/${InstanceId}" → regex. */
export function templateRe(tpl: string) {
  const parts = tpl.split(/(\$\{[^}]+\})/);
  return new RegExp(`^${parts.map((p) => (p.startsWith("${") ? ".+" : p.replace(/[.+^${}()|[\]\\*?]/g, "\\$&"))).join("")}$`);
}

export function templateVars(tpl: string) {
  return [...tpl.matchAll(/\$\{([^}]+)\}/g)].map((m) => m[1]).filter((v, i, a) => a.indexOf(v) === i);
}

export function fillTemplate(tpl: string, values: Record<string, string>) {
  return tpl.replace(/\$\{([^}]+)\}/g, (_, k: string) => (k === "Partition" ? "aws" : values[k] || "*"));
}

export const anyInAccount = (tpl: string, accountId: string) =>
  tpl.replace(/\$\{([^}]+)\}/g, (_, k: string) => (k === "Partition" ? "aws" : k === "Account" ? accountId : "*"));

function conditionBlock(rows: ConditionRow[]): ConditionBlock | undefined {
  const out: ConditionBlock = {};
  for (const c of rows) {
    if (!c.key || !c.op) continue;
    const op = `${c.qualifier ? `${c.qualifier}:` : ""}${c.op}${c.ifExists ? "IfExists" : ""}`;
    const vals = c.values.map((v) => (c.op === "Bool" || c.op === "Null" ? v === "true" : /^Numeric/.test(c.op) && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : v));
    out[op] = { ...(out[op] ?? {}), [c.key]: vals.length === 1 ? vals[0] : vals };
  }
  return Object.keys(out).length ? out : undefined;
}

/** Blocks → policy document. Actions without resource types go in their own Resource "*" statement, as the IAM visual editor does. */
export function blocksToDoc(blocks: Block[], catalogs: Record<string, CatalogService>, accountId: string): PolicyDocument {
  const statements: PolicyStatement[] = [];
  let n = 0;
  const sid = (b: Block) => b.sid ?? `VisualEditor${n++}`;
  for (const b of blocks) {
    const svc = b.service ? catalogs[b.service] : undefined;
    if (!b.service) {
      statements.push({ Sid: b.sid ?? "Statement1", Effect: b.effect, Action: [], Resource: [] });
      continue;
    }
    const condition = conditionBlock(b.conditions);
    const actionList = b.all ? [`${b.service}:*`] : [...b.actions.map((a) => `${b.service}:${a}`), ...b.manual.map((m) => `${b.service}:${m}`)];
    const base = (Action: string[], Resource: string | string[]): PolicyStatement => ({
      Sid: sid(b), Effect: b.effect, Action: Action.length === 1 ? Action[0] : Action, Resource, ...(condition ? { Condition: condition } : {}),
    });
    if (b.resourceMode === "all" || !svc || b.all || b.manual.length) {
      statements.push(base(actionList, "*"));
      continue;
    }
    const chosen = blockActions(b, svc);
    const scoped = chosen.filter((a) => a.r.some((r) => svc.resources[stripType(r)]));
    const unscoped = chosen.filter((a) => !scoped.includes(a));
    if (scoped.length) {
      const res = new Set<string>(b.otherArns);
      for (const [type] of resourceTypesFor(b, svc)) {
        const list = b.arns[type] ?? [];
        for (const a of list) res.add(a === ANY ? anyInAccount(svc.resources[type], accountId) : a);
      }
      statements.push(base(scoped.map((a) => `${b.service}:${a.n}`), res.size ? [...res] : []));
    }
    if (unscoped.length) statements.push(base(unscoped.map((a) => `${b.service}:${a.n}`), "*"));
  }
  return { Version: "2012-10-17", Statement: statements };
}

export const docText = (doc: PolicyDocument) => pretty(doc);

/** JSON → blocks, or a reason the visual editor can't show it. */
export function docToBlocks(text: string, catalogs: Record<string, CatalogService>, accountId: string): { blocks: Block[] } | { error: string } {
  let doc: PolicyDocument;
  try {
    doc = JSON.parse(text);
  } catch {
    return { error: "The policy JSON isn't valid, so it can't be shown in the visual editor. Fix it in the JSON editor." };
  }
  if (!doc || typeof doc !== "object" || doc.Statement === undefined) return { error: "The policy has no Statement element." };
  const blocks: Block[] = [];
  for (const s of statementsOf(doc)) {
    if (s.NotAction || s.NotResource || s.Principal || s.NotPrincipal)
      return { error: "The visual editor doesn't support NotAction, NotResource or Principal. Use the JSON editor for this policy." };
    const actions = arr(s.Action).map(String);
    if (!actions.length) {
      blocks.push(newBlock({ sid: s.Sid ?? null, effect: s.Effect === "Deny" ? "Deny" : "Allow" }));
      continue;
    }
    const prefixes = new Set(actions.map((a) => (a === "*" ? "*" : a.split(":")[0].toLowerCase())));
    if (prefixes.size !== 1 || prefixes.has("*"))
      return { error: "A statement uses actions from several services (or \"*\"). The visual editor shows one service per block; use the JSON editor." };
    const service = [...prefixes][0];
    const svc = catalogs[service];
    if (!svc) return { error: `Unknown service ${service}.` };
    const names = actions.map((a) => a.split(":")[1] ?? "");
    const all = names.includes("*");
    const exact = names.filter((n) => !/[*?]/.test(n)).map((n) => svc.actions.find((a) => a.n.toLowerCase() === n.toLowerCase())?.n ?? n);
    const manual = all ? [] : names.filter((n) => /[*?]/.test(n));
    const resources = arr(s.Resource).map(String);
    const b = newBlock({ sid: s.Sid ?? null, service, effect: s.Effect === "Deny" ? "Deny" : "Allow", all, actions: all ? [] : exact, manual });
    if (resources.includes("*")) b.resourceMode = "all";
    else {
      b.resourceMode = "specific";
      for (const r of resources) {
        const type = Object.entries(svc.resources).find(([, tpl]) => templateRe(tpl).test(r))?.[0];
        if (!type) b.otherArns.push(r);
        else b.arns[type] = [...(b.arns[type] ?? []), r === anyInAccount(svc.resources[type], accountId) ? ANY : r];
      }
    }
    for (const [rawOp, entries] of Object.entries(s.Condition ?? {})) {
      const m = /^(?:(ForAnyValue|ForAllValues):)?(.+?)(IfExists)?$/.exec(rawOp)!;
      for (const [key, v] of Object.entries(entries))
        b.conditions.push({ key, qualifier: (m[1] as ConditionRow["qualifier"]) ?? "", op: m[2], ifExists: !!m[3], values: arr(v as string | string[]).map(String) });
    }
    blocks.push(b);
  }
  return { blocks: blocks.length ? blocks : [newBlock()] };
}

export const servicesIn = (text: string): string[] => {
  try {
    const doc = JSON.parse(text) as PolicyDocument;
    return [...new Set(statementsOf(doc).flatMap((s) => arr(s.Action).map((a) => String(a).split(":")[0].toLowerCase())).filter((p) => p && p !== "*"))];
  } catch {
    return [];
  }
};

/** Characters counted toward the size limit (whitespace excluded, as AWS does). */
export const policySize = (text: string) => text.replace(/\s+/g, "").length;
