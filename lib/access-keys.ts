import "server-only";
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { db } from "./db";
import { masterSecret } from "./s3-crypto";

/**
 * Programmatic access keys (Security credentials). Root keys today; the owner
 * columns let Phase 6 IAM users own keys without a schema change.
 *
 * Secrets must be recoverable (SigV4 needs the plaintext to recompute signatures), so
 * they are stored with AES-256-GCM under a key derived from the at-rest master secret
 * with its own label. Plaintext secrets leave this module only from createAccessKey
 * (shown once) and resolveAccessKey (for signature verification).
 */

export const MAX_ACCESS_KEYS = 2;

export type AccessKeyStatus = "Active" | "Inactive";

export type AccessKeyOwner = { type: "root" } | { type: "user"; userName: string };

/** List/console shape. Never contains the secret. */
export type AccessKeyView = {
  accessKeyId: string;
  status: AccessKeyStatus;
  createdAt: number;
  lastUsed: { at: number; service: string; region: string } | null;
};

/** Returned exactly once, at creation. */
export type CreatedAccessKey = AccessKeyView & { secretAccessKey: string };

/** What SigV4 verification needs about an active key. */
export type ResolvedAccessKey = {
  accessKeyId: string;
  /** Internal account UUID (accounts.id). */
  accountUuid: string;
  /** Public 12-digit account ID. */
  accountId: string;
  secretAccessKey: string;
  /** arn:aws:iam::<accountId>:root for root keys. */
  principalArn: string;
  /** Set for temporary (ASIA…) credentials issued by STS for a role. */
  session?: { roleId: string; roleName: string; sessionName: string; issuedAt: number; expiresAt: number; sessionPolicy: string | null };
};

export class AccessKeyError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code = "InvalidInput",
  ) {
    super(message);
  }
}

type Row = {
  access_key_id: string;
  account_id: string;
  owner_type: "root" | "user";
  owner_name: string;
  status: AccessKeyStatus;
  secret_ciphertext: string;
  created_at: number;
  last_used_at: number | null;
  last_used_service: string | null;
  last_used_region: string | null;
};

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const ACCESS_KEY_ID_PATTERN = /^AKIA[A-Z2-7]{16}$/;

function secretKey() {
  return createHmac("sha256", masterSecret()).update("rivan:access-keys:secret:v1").digest();
}

/** v1.<base64url nonce|tag|ciphertext>; the key ID is bound in as associated data. */
export function sealSecret(accessKeyId: string, secret: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secretKey(), nonce);
  cipher.setAAD(Buffer.from(accessKeyId));
  const body = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return `v1.${Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64url")}`;
}

export function openSecret(accessKeyId: string, sealed: string): string {
  if (!sealed.startsWith("v1.")) throw new Error("Unknown access key secret format.");
  const raw = Buffer.from(sealed.slice(3), "base64url");
  const decipher = createDecipheriv("aes-256-gcm", secretKey(), raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(accessKeyId));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

function newKeyId(): string {
  for (;;) {
    const bytes = randomBytes(16);
    let id = "AKIA";
    for (const b of bytes) id += BASE32[b & 31];
    if (!db.prepare("SELECT 1 FROM access_keys WHERE access_key_id = ?").get(id)) return id;
  }
}

/** 40 characters from the same alphabet AWS secrets use. */
function newSecret(): string {
  return randomBytes(30).toString("base64");
}

function ownerArgs(owner: AccessKeyOwner): [string, string] {
  return owner.type === "root" ? ["root", ""] : ["user", owner.userName];
}

function view(r: Row): AccessKeyView {
  return {
    accessKeyId: r.access_key_id,
    status: r.status,
    createdAt: r.created_at,
    lastUsed:
      r.last_used_at === null
        ? null
        : { at: r.last_used_at, service: r.last_used_service ?? "", region: r.last_used_region ?? "" },
  };
}

function ownedRow(accountUuid: string, accessKeyId: string, owner: AccessKeyOwner): Row {
  const [type, name] = ownerArgs(owner);
  const row = db
    .prepare(
      "SELECT * FROM access_keys WHERE access_key_id = ? AND account_id = ? AND owner_type = ? AND owner_name = ?",
    )
    .get(String(accessKeyId), accountUuid, type, name) as Row | undefined;
  if (!row) throw new AccessKeyError("The access key was not found.", 404, "NoSuchEntity");
  return row;
}

export function listAccessKeys(accountUuid: string, owner: AccessKeyOwner = { type: "root" }): AccessKeyView[] {
  const [type, name] = ownerArgs(owner);
  return (
    db
      .prepare(
        "SELECT * FROM access_keys WHERE account_id = ? AND owner_type = ? AND owner_name = ? ORDER BY created_at, rowid",
      )
      .all(accountUuid, type, name) as Row[]
  ).map(view);
}

export function createAccessKey(accountUuid: string, owner: AccessKeyOwner = { type: "root" }): CreatedAccessKey {
  const [type, name] = ownerArgs(owner);
  db.exec("BEGIN IMMEDIATE");
  try {
    const { n } = db
      .prepare("SELECT COUNT(*) AS n FROM access_keys WHERE account_id = ? AND owner_type = ? AND owner_name = ?")
      .get(accountUuid, type, name) as { n: number };
    if (n >= MAX_ACCESS_KEYS)
      throw new AccessKeyError(
        `You can have at most ${MAX_ACCESS_KEYS} access keys. Delete one before creating another.`,
        409,
        "LimitExceeded",
      );
    const accessKeyId = newKeyId();
    const secretAccessKey = newSecret();
    const createdAt = Date.now();
    db.prepare(
      `INSERT INTO access_keys (access_key_id, account_id, owner_type, owner_name, status, secret_ciphertext, created_at)
       VALUES (?, ?, ?, ?, 'Active', ?, ?)`,
    ).run(accessKeyId, accountUuid, type, name, sealSecret(accessKeyId, secretAccessKey), createdAt);
    db.exec("COMMIT");
    return { accessKeyId, status: "Active", createdAt, lastUsed: null, secretAccessKey };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export function setAccessKeyStatus(
  accountUuid: string,
  accessKeyId: string,
  status: AccessKeyStatus,
  owner: AccessKeyOwner = { type: "root" },
): AccessKeyView {
  if (status !== "Active" && status !== "Inactive")
    throw new AccessKeyError("Status must be Active or Inactive.");
  const row = ownedRow(accountUuid, accessKeyId, owner);
  db.prepare("UPDATE access_keys SET status = ? WHERE access_key_id = ?").run(status, row.access_key_id);
  return view({ ...row, status });
}

export function deleteAccessKey(
  accountUuid: string,
  accessKeyId: string,
  owner: AccessKeyOwner = { type: "root" },
): void {
  const row = ownedRow(accountUuid, accessKeyId, owner);
  db.prepare("DELETE FROM access_keys WHERE access_key_id = ?").run(row.access_key_id);
}

/** Active key → credentials for signature checks; missing, inactive or orphaned → null. */
export function resolveAccessKey(accessKeyId: string): ResolvedAccessKey | null {
  if (typeof accessKeyId !== "string" || !ACCESS_KEY_ID_PATTERN.test(accessKeyId)) return null;
  const row = db
    .prepare(
      `SELECT k.*, a.account_id AS public_id FROM access_keys k JOIN accounts a ON a.id = k.account_id
       WHERE k.access_key_id = ? AND k.status = 'Active'`,
    )
    .get(accessKeyId) as (Row & { public_id: string }) | undefined;
  if (!row) return null;
  return {
    accessKeyId,
    accountUuid: row.account_id,
    accountId: row.public_id,
    secretAccessKey: openSecret(accessKeyId, row.secret_ciphertext),
    principalArn:
      row.owner_type === "root"
        ? `arn:aws:iam::${row.public_id}:root`
        : `arn:aws:iam::${row.public_id}:user/${row.owner_name}`,
  };
}

/** Call only after a request's signature verified. */
export function markAccessKeyUsed(accessKeyId: string, service: string, region: string, now = Date.now()): void {
  db.prepare(
    "UPDATE access_keys SET last_used_at = ?, last_used_service = ?, last_used_region = ? WHERE access_key_id = ?",
  ).run(now, service, region, accessKeyId);
}

/** JSON error for the console API; never echoes request bodies or secrets. */
export function accessKeyErrorResponse(e: unknown) {
  const headers = { "Cache-Control": "no-store" };
  if (e instanceof AccessKeyError)
    return Response.json({ error: e.message, code: e.code }, { status: e.status, headers });
  console.error("Access key request failed");
  return Response.json({ error: "Access key request failed." }, { status: 500, headers });
}
