import type { LifecycleRule, ObjectView } from "./s3-types";

export type LegacyLifecycleRule = {
  id: string;
  enabled: boolean;
  prefix: string;
  expirationDays: number | null;
  transitionToIaDays: number | null;
  noncurrentExpirationDays: number | null;
};

/** Normalize stored Phase 5 JSON without rewriting history or losing existing rules. */
export function migrateLifecycle(input: LifecycleRule | LegacyLifecycleRule): LifecycleRule {
  if ("filter" in input) return input;
  return {
    id: input.id,
    enabled: input.enabled,
    filter: { prefix: input.prefix, tags: [], objectSizeGreaterThan: null, objectSizeLessThan: null },
    expirationDays: input.expirationDays,
    expiredObjectDeleteMarker: false,
    transitions:
      input.transitionToIaDays === null
        ? []
        : [{ days: input.transitionToIaDays, storageClass: "STANDARD_IA" }],
    noncurrentTransitions: [],
    noncurrentExpiration:
      input.noncurrentExpirationDays === null
        ? null
        : { noncurrentDays: input.noncurrentExpirationDays, newerNoncurrentVersions: null },
    abortIncompleteMultipartDays: null,
  };
}

export function lifecycleMatches(rule: LifecycleRule, object: ObjectView) {
  const f = rule.filter;
  return (
    object.key.startsWith(f.prefix) &&
    f.tags.every((t) => object.tags.some((v) => v.key === t.key && v.value === t.value)) &&
    (f.objectSizeGreaterThan === null || object.sizeBytes > f.objectSizeGreaterThan) &&
    (f.objectSizeLessThan === null || object.sizeBytes < f.objectSizeLessThan)
  );
}
