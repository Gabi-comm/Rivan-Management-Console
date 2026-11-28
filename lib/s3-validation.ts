import type { BlockPublicAccess, LifecycleRule, StorageClass } from "./s3-types";
import { migrateLifecycle, type LegacyLifecycleRule } from "./s3-lifecycle";
import type { Tag } from "./vpc-plan";

export class S3Error extends Error {
  constructor(
    message: string,
    public status = 400,
    public errors?: Record<string, string>,
    public code = /^(AccessDenied|InvalidObjectState|BadDigest|PreconditionFailed|RestoreAlreadyInProgress|NoSuchUpload|InvalidPartOrder|InvalidPart|EntityTooSmall|AccessControlListNotSupported|CORSForbidden)(?=:|$)/.exec(
      message,
    )?.[1] ?? (status === 403 ? "AccessDenied" : status === 404 ? "NoSuchKey" : "InvalidRequest"),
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
  if (
    !value ||
    Object.keys(DEFAULT_BPA).some((k) => typeof value[k as keyof BlockPublicAccess] !== "boolean")
  ) {
    invalid("blockPublicAccess", "All four Block Public Access settings must be booleans.");
  }
  return Object.fromEntries(
    Object.keys(DEFAULT_BPA).map((k) => [k, value[k as keyof BlockPublicAccess]]),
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
  if (
    ![
      "STANDARD",
      "INTELLIGENT_TIERING",
      "STANDARD_IA",
      "ONEZONE_IA",
      "GLACIER_IR",
      "GLACIER",
      "DEEP_ARCHIVE",
    ].includes(value)
  ) {
    invalid("storageClass", "Choose STANDARD, STANDARD_IA or GLACIER_IR.");
  }
  return value as StorageClass;
}

/** Validate lifecycle v2 rules and retain compatibility with stored Phase 5 rules. */
export function validateLifecycle(input: (LifecycleRule | LegacyLifecycleRule)[]) {
  if (!Array.isArray(input) || input.length > 50) invalid("rules", "Use at most 50 lifecycle rules.");
  const seen = new Set<string>();
  return input.map((value, i) => {
    const r = migrateLifecycle(value);
    if (!r || typeof r.id !== "string" || !r.id.trim() || r.id.length > 255 || seen.has(r.id))
      invalid(`rules.${i}.id`, "Rule IDs must be unique and nonempty.");
    seen.add(r.id);
    if (
      typeof r.enabled !== "boolean" ||
      !r.filter ||
      typeof r.filter.prefix !== "string" ||
      Buffer.byteLength(r.filter.prefix) > 1024
    )
      invalid(`rules.${i}`, "Invalid lifecycle filter.");
    validateTags(r.filter.tags, 10);
    for (const size of [r.filter.objectSizeGreaterThan, r.filter.objectSizeLessThan]) {
      if (size !== null && (!Number.isSafeInteger(size) || size < 0))
        invalid("filter", "Size must be a nonnegative integer.");
    }
    if (
      r.filter.objectSizeGreaterThan !== null &&
      r.filter.objectSizeLessThan !== null &&
      r.filter.objectSizeGreaterThan >= r.filter.objectSizeLessThan
    )
      invalid("filter", "Invalid size interval.");
    const ages = [
      r.expirationDays,
      r.abortIncompleteMultipartDays,
      r.noncurrentExpiration?.noncurrentDays ?? null,
    ];
    if (!Array.isArray(r.transitions) || !Array.isArray(r.noncurrentTransitions))
      invalid("rules", "Transitions must be arrays.");
    for (const [transitions, noncurrent] of [
      [r.transitions, false],
      [r.noncurrentTransitions, true],
    ] as const) {
      let previous = -1;
      let previousClass = -1;
      const order = [
        "STANDARD",
        "INTELLIGENT_TIERING",
        "STANDARD_IA",
        "ONEZONE_IA",
        "GLACIER_IR",
        "GLACIER",
        "DEEP_ARCHIVE",
      ];
      for (const transition of transitions) {
        const days = "days" in transition ? transition.days : transition.noncurrentDays;
        const storageClass = validateStorageClass(transition.storageClass);
        ages.push(days);
        if (days <= previous || order.indexOf(storageClass) <= previousClass || storageClass === "STANDARD")
          invalid("transitions", "Transition ages and storage classes must increase.");
        if (["STANDARD_IA", "ONEZONE_IA"].includes(storageClass) && days < 30 && "filter" in value)
          invalid("transitions", "IA transitions require at least 30 days.");
        if (
          noncurrent &&
          "newerNoncurrentVersions" in transition &&
          transition.newerNoncurrentVersions !== null &&
          (!Number.isInteger(transition.newerNoncurrentVersions) ||
            transition.newerNoncurrentVersions < 1 ||
            transition.newerNoncurrentVersions > 100)
        )
          invalid("transitions", "Retain 1?100 newer versions.");
        previous = days;
        previousClass = order.indexOf(storageClass);
      }
    }
    if (
      r.noncurrentExpiration?.newerNoncurrentVersions !== null &&
      r.noncurrentExpiration?.newerNoncurrentVersions !== undefined &&
      (!Number.isInteger(r.noncurrentExpiration.newerNoncurrentVersions) ||
        r.noncurrentExpiration.newerNoncurrentVersions < 1 ||
        r.noncurrentExpiration.newerNoncurrentVersions > 100)
    )
      invalid("rules", "Retain 1?100 newer versions.");
    if (
      (!r.expiredObjectDeleteMarker &&
        !r.transitions.length &&
        !r.noncurrentTransitions.length &&
        ages.every((d) => d === null)) ||
      ages.some((d) => d !== null && (!Number.isSafeInteger(d) || d < 0))
    )
      invalid(`rules.${i}`, "Specify at least one action; days must be non-negative integers.");
    return r;
  });
}
