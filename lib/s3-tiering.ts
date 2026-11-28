import type {
  IntelligentTieringConfig,
  ObjectRestore,
  ObjectView,
  RestoreTier,
  StorageClass,
} from "./s3-types";
import { S3Error } from "./s3-validation";

export function needsRestore(storageClass: StorageClass, tier: ObjectView["tieringTier"]) {
  return (
    ["GLACIER", "DEEP_ARCHIVE"].includes(storageClass) ||
    tier === "ARCHIVE_ACCESS" ||
    tier === "DEEP_ARCHIVE_ACCESS"
  );
}

export function readable(
  storageClass: StorageClass,
  tier: ObjectView["tieringTier"],
  restore: ObjectRestore | null,
  now = Date.now(),
) {
  return (
    !needsRestore(storageClass, tier) ||
    !!(restore && !restore.ongoing && restore.expiresAt && restore.expiresAt > now)
  );
}

export function restoreRequest(
  storageClass: StorageClass,
  tieringTier: ObjectView["tieringTier"],
  days: number,
  tier: RestoreTier,
  previous: ObjectRestore | null,
  now = Date.now(),
): ObjectRestore {
  if (!needsRestore(storageClass, tieringTier))
    throw new S3Error("InvalidObjectState: this object does not require restore.");
  if (!Number.isInteger(days) || days < 1 || days > 365 || !["Expedited", "Standard", "Bulk"].includes(tier))
    throw new S3Error("Invalid restore duration or tier.");
  const deep = storageClass === "DEEP_ARCHIVE" || tieringTier === "DEEP_ARCHIVE_ACCESS";
  if (deep && tier === "Expedited") throw new S3Error("Expedited retrieval is unavailable for Deep Archive.");
  if (previous?.ongoing) throw new S3Error("RestoreAlreadyInProgress", 409);
  if (previous?.expiresAt && previous.expiresAt > now)
    return { ...previous, expiresAt: now + days * 86400_000 };
  const minutes = deep ? (tier === "Standard" ? 12 : 30) : { Expedited: 1, Standard: 5, Bulk: 15 }[tier];
  const scale = Number(process.env.S3_RESTORE_SCALE ?? 1);
  if (!Number.isFinite(scale) || scale <= 0) throw new S3Error("S3_RESTORE_SCALE must be positive.");
  return { ongoing: true, tier, requestedAt: now, readyAt: now + minutes * 60_000 * scale, expiresAt: null };
}

export function accessTier(
  ageDays: number,
  configs: IntelligentTieringConfig[],
  object: ObjectView,
): ObjectView["tieringTier"] {
  const matches = configs.filter(
    (c) =>
      c.enabled &&
      object.key.startsWith(c.filter.prefix) &&
      c.filter.tags.every((t) => object.tags.some((v) => v.key === t.key && v.value === t.value)),
  );
  if (matches.some((c) => c.deepArchiveAccessDays !== null && ageDays >= c.deepArchiveAccessDays))
    return "DEEP_ARCHIVE_ACCESS";
  if (matches.some((c) => c.archiveAccessDays !== null && ageDays >= c.archiveAccessDays))
    return "ARCHIVE_ACCESS";
  return ageDays >= 90 ? "ARCHIVE_INSTANT_ACCESS" : ageDays >= 30 ? "INFREQUENT_ACCESS" : "FREQUENT_ACCESS";
}
