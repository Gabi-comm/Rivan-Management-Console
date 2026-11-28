import type { BlockPublicAccess, LifecycleRule, StorageClass } from "./s3-types";
import type { Tag } from "./vpc-plan";

export class S3Error extends Error {
  constructor(
    message: string,
    public status = 400,
    public errors?: Record<string, string>,
  ) {
    super(message);
  }
}

/** Throw a structured validation error for a specific input field. */
export function invalid(field: string, message: string): never {
  throw new S3Error(message, 400, { [field]: message });
}

/** Enforce the supported globally unique bucket-name format. */
export function validateBucketName(name: string) {
  if (
    typeof name !== "string" ||
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(name) ||
    name.includes("..") ||
    /^\d+\.\d+\.\d+\.\d+$/.test(name) ||
    name.startsWith("xn--") ||
    name.endsWith("-s3alias")
  ) {
    invalid(
      "name",
      "Bucket names must use 3–63 lowercase letters, digits, dots or hyphens, start and end with a letter or digit, and cannot contain consecutive dots, resemble an IP address, start with xn-- or end with -s3alias.",
    );
  }
}

/** Accept bounded UTF-8 object keys while rejecting control characters. */
export function validateKey(key: string) {
  if (
    typeof key !== "string" ||
    Buffer.from(key, "utf8").toString("utf8") !== key ||
    Buffer.byteLength(key, "utf8") < 1 ||
    Buffer.byteLength(key, "utf8") > 1024 ||
    /[\u0000-\u001f\u007f-\u009f]/u.test(key)
  ) {
    invalid("key", "Keys must be 1–1024 UTF-8 bytes without control characters.");
  }
}
export const DEFAULT_BPA: BlockPublicAccess = {
  blockPublicAcls: true,
  ignorePublicAcls: true,
  blockPublicPolicy: true,
  restrictPublicBuckets: true,
};
/** Validate and retain the four supported Block Public Access settings. */
export function validateBpa(value: BlockPublicAccess) {
  if (!value || Object.keys(DEFAULT_BPA).some(k => typeof value[k as keyof BlockPublicAccess] !== "boolean")) {
    invalid("blockPublicAccess", "All four Block Public Access settings must be booleans.");
  }
  return Object.fromEntries(
    Object.keys(DEFAULT_BPA).map(k => [k, value[k as keyof BlockPublicAccess]]),
  ) as BlockPublicAccess;
}

/** Validate unique bounded tag keys and values. */
export function validateTags(tags: Tag[], max = 50): Tag[] {
  if (!Array.isArray(tags) || tags.length > max) {
    invalid("tags", `Use at most ${max} tags.`);
  }
  const seen = new Set<string>();
  for (const t of tags) {
    if (
      !t ||
      typeof t.key !== "string" ||
      !t.key ||
      t.key.length > 128 ||
      typeof t.value !== "string" ||
      t.value.length > 256 ||
      seen.has(t.key)
    ) {
      invalid("tags", "Tags need unique keys (1–128 characters) and values up to 256 characters.");
    }
    seen.add(t.key);
  }
  return tags;
}

/** Require a supported storage class. */
export function validateStorageClass(value: string): StorageClass {
  if (!["STANDARD", "STANDARD_IA", "GLACIER_IR"].includes(value)) {
    invalid("storageClass", "Choose STANDARD, STANDARD_IA or GLACIER_IR.");
  }
  return value as StorageClass;
}

/** Validate lifecycle rule IDs, filters and nonnegative action ages. */
export function validateLifecycle(rules: LifecycleRule[]) {
  if (!Array.isArray(rules) || rules.length > 50) {
    invalid("rules", "Use at most 50 lifecycle rules.");
  }
  const seen = new Set<string>();
  for (const [i, r] of rules.entries()) {
    if (!r || typeof r.id !== "string" || !r.id.trim() || r.id.length > 255 || seen.has(r.id)) {
      invalid(`rules.${i}.id`, "Rule IDs must be unique, nonempty and at most 255 characters.");
    }
    seen.add(r.id);
    if (typeof r.enabled !== "boolean" || typeof r.prefix !== "string" || Buffer.byteLength(r.prefix) > 1024) {
      invalid(`rules.${i}`, "A rule needs an enabled boolean and a prefix up to 1024 bytes.");
    }
    const days = [r.expirationDays, r.transitionToIaDays, r.noncurrentExpirationDays];
    if (days.every(d => d === null) || days.some(d => d !== null && (!Number.isSafeInteger(d) || d < 0))) {
      invalid(`rules.${i}`, "Specify at least one action; days must be non-negative integers or null.");
    }
  }
  return rules;
}
