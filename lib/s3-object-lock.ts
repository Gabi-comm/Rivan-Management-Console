import type { ObjectLockConfig, ObjectView } from "./s3-types";
import { S3Error } from "./s3-validation";

export type ObjectLock = ObjectView["objectLock"];

export const emptyLock = (): ObjectLock => ({ mode: null, retainUntil: null, legalHold: false });

export function defaultLock(config: ObjectLockConfig, now = Date.now()): ObjectLock {
  const retention = config.defaultRetention;
  if (!config.enabled || !retention) return emptyLock();
  return {
    mode: retention.mode,
    retainUntil: now + (retention.days ?? (retention.years ?? 0) * 365) * 86400_000,
    legalHold: false,
  };
}

/** All permanent removal paths must pass this check, including lifecycle. */
export function assertDeletable(lock: ObjectLock, bypass = false, now = Date.now()) {
  if (
    lock.legalHold ||
    (lock.retainUntil !== null && lock.retainUntil > now && (lock.mode === "COMPLIANCE" || !bypass))
  ) {
    throw new S3Error("AccessDenied: object version is protected by Object Lock.", 403);
  }
}

export function validateRetention(previous: ObjectLock, next: ObjectLock, bypass: boolean, now = Date.now()) {
  if (next.mode !== null && !["GOVERNANCE", "COMPLIANCE"].includes(next.mode))
    throw new S3Error("Invalid retention mode.");
  if (
    (next.mode === null) !== (next.retainUntil === null) ||
    (next.retainUntil !== null && (!Number.isFinite(next.retainUntil) || next.retainUntil <= now))
  )
    throw new S3Error("Retention requires a future date and a mode.");
  if (previous.retainUntil && previous.retainUntil > now) {
    const shortened =
      next.retainUntil === null || next.retainUntil < previous.retainUntil ||
      (next.mode !== previous.mode && !(previous.mode === "GOVERNANCE" && next.mode === "COMPLIANCE"));
    if (shortened && (previous.mode === "COMPLIANCE" || !bypass))
      throw new S3Error("AccessDenied: active retention cannot be shortened.", 403);
  }
}
