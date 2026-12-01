import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { ACCESS_LEVELS, type CatalogService, type CatalogServiceSummary, type ConditionKeyInfo } from "./iam-types";

/**
 * Every IAM action, resource type and condition key, generated from @cloud-copilot/iam-data
 * by scripts/gen-iam-actions.mjs into lib/iam-catalog/catalog.json.gz.
 */
type Raw = {
  services: CatalogServiceSummary[];
  catalog: Record<string, CatalogService>;
  globalConditions: { k: string; t: string; d: string }[];
};

const g = globalThis as unknown as { rivanIamCatalog?: Raw };

function load(): Raw {
  if (g.rivanIamCatalog) return g.rivanIamCatalog;
  const file = join(/*turbopackIgnore: true*/ process.cwd(), "lib", "iam-catalog", "catalog.json.gz");
  const raw = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")) as Raw;
  return (g.rivanIamCatalog = raw);
}

export const listServices = (): CatalogServiceSummary[] => load().services;

export function getService(prefix: string): CatalogService | null {
  return load().catalog[prefix.toLowerCase()] ?? null;
}

export function globalConditionKeys(): ConditionKeyInfo[] {
  return load().globalConditions;
}

/** Exact action lookup (case-insensitive), e.g. "ec2:RunInstances". */
export function findAction(action: string) {
  const [prefix, name] = action.split(":");
  const svc = prefix && name ? getService(prefix) : null;
  const lower = name?.toLowerCase();
  const found = svc?.actions.find((a) => a.n.toLowerCase() === lower);
  return found ? { service: prefix.toLowerCase(), action: found, level: ACCESS_LEVELS[found.l] } : null;
}

/** All "svc:Action" names a pattern such as "ec2:Describe*" or "*" matches in one service. */
export function expandActionPattern(prefix: string, pattern: string): string[] {
  const svc = getService(prefix);
  if (!svc) return [];
  const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".")}$`, "i");
  return svc.actions.filter((a) => re.test(a.n)).map((a) => a.n);
}
