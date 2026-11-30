import "server-only";
import { createCipheriv, createDecipheriv, createHmac } from "node:crypto";

/**
 * Master secret for data at rest: S3_MASTER_KEY, then SESSION_SECRET, then a
 * development-only fallback. Production refuses to run without a real secret.
 */
export function masterSecret(): string {
  const master =
    process.env.S3_MASTER_KEY ||
    process.env.SESSION_SECRET ||
    (process.env.NODE_ENV !== "production" ? "rivan-dev-only-secret-do-not-use-in-prod" : "");
  if (master.length < 16) {
    throw new Error("S3_MASTER_KEY or SESSION_SECRET must contain at least 16 characters.");
  }
  return master;
}

function material(fileId: string) {
  const master = masterSecret();
  const derive = (label: string) =>
    createHmac("sha256", master).update(`rivan:s3:${label}:${fileId}`).digest();
  return { key: derive("key"), iv: derive("iv").subarray(0, 16) };
}

/** Each random internal file ID derives an independent AES key and counter. */
export function encryptor(fileId: string) {
  const { key, iv } = material(fileId);
  return createCipheriv("aes-256-ctr", key, iv);
}

/** Seek CTR to the block containing the requested plaintext offset. */
export function decryptor(fileId: string, offset = 0) {
  const { key, iv } = material(fileId);
  let counter = BigInt(`0x${iv.toString("hex")}`) + BigInt(Math.floor(offset / 16));
  counter &= (BigInt("1") << BigInt("128")) - BigInt("1");
  const cipher = createDecipheriv(
    "aes-256-ctr",
    key,
    Buffer.from(counter.toString(16).padStart(32, "0"), "hex"),
  );
  if (offset % 16) {
    cipher.update(Buffer.alloc(offset % 16));
  }
  return cipher;
}
