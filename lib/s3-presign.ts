import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { S3Error } from "./s3-validation";
import { objectUrl } from "./s3-url";
import type { PresignInput, PresignResult } from "./s3-types";

function signingKey() {
  let secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("SESSION_SECRET must be set (at least 16 characters).");
    }
    secret = "rivan-dev-only-secret-do-not-use-in-prod";
  }
  return createHmac("sha256", secret).update("rivan:s3:presign:v1").digest();
}

/** Bind an HMAC signature to the exact method, key, version and expiry. */
export function signObject(
  method: string,
  bucket: string,
  key: string,
  versionId: string | null | undefined,
  expires: number,
  principal?: string,
) {
  // undefined (latest) and null (the null version) are distinct signed targets.
  return createHmac("sha256", signingKey())
    .update(
      JSON.stringify([
        method,
        bucket,
        key,
        versionId === undefined ? { latest: true } : versionId,
        expires,
        ...(principal ? [principal] : []),
      ]),
    )
    .digest("hex");
}

/** Verify a supported, unexpired signature using a timing-safe comparison. */
export function verifyPresign(
  method: string,
  bucket: string,
  key: string,
  versionId: string | null | undefined,
  expires: string | null,
  signature: string | null,
  now = Date.now(),
  principal?: string,
) {
  if (!expires || !/^\d+$/.test(expires) || !signature || !/^[a-f0-9]{64}$/.test(signature)) {
    return false;
  }
  const expiry = Number(expires);
  if (
    !Number.isSafeInteger(expiry) ||
    expiry <= now ||
    expiry > now + 7 * 86400_000 ||
    !["GET", "PUT"].includes(method)
  ) {
    return false;
  }
  return timingSafeEqual(
    Buffer.from(signature, "hex"),
    Buffer.from(signObject(method, bucket, key, versionId, expiry, principal), "hex"),
  );
}

/** Build a LAN-accessible signed URL for an exact GET or PUT target. */
export function presignUrl(req: Request, input: PresignInput, principal?: string): PresignResult {
  if (
    !["GET", "PUT"].includes(input.method) ||
    !Number.isInteger(input.expiresInSeconds) ||
    input.expiresInSeconds < 60 ||
    input.expiresInSeconds > 604800
  ) {
    throw new S3Error("Presigned URLs support GET/PUT and expiry from 60 seconds to 7 days.");
  }
  if (input.method === "PUT" && input.versionId !== undefined) {
    throw new S3Error("PUT cannot target an existing version.");
  }
  const expiresAt = Date.now() + input.expiresInSeconds * 1000;
  const origin = new URL(req.url);
  const host = req.headers.get("x-forwarded-host")?.split(",")[0].trim() || req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0].trim();
  if (host) {
    origin.host = host;
  }
  if (proto === "http" || proto === "https") {
    origin.protocol = `${proto}:`;
  }
  const url = new URL(objectUrl(input.bucket, input.key), origin);
  if (input.versionId !== undefined) {
    url.searchParams.set("versionId", input.versionId ?? "null");
  }
  if (principal) url.searchParams.set("principal", principal);
  url.searchParams.set("expires", String(expiresAt));
  url.searchParams.set(
    "signature",
    signObject(input.method, input.bucket, input.key, input.versionId, expiresAt, principal),
  );
  return { url: url.toString(), expiresAt };
}
