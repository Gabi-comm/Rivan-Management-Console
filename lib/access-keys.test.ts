import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

let keys: typeof import("./access-keys");
let db: typeof import("./db").db;
let directory: string;
const oldPath = process.env.DATABASE_PATH;
const a = { id: "ak-account-a", accountId: "111122223333" };
const b = { id: "ak-account-b", accountId: "444455556666" };

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "rivan-keys-"));
  process.env.DATABASE_PATH = join(directory, "test.db");
  ({ db } = await import("./db"));
  const main = (db.prepare("PRAGMA database_list").all() as { name: string; file: string }[]).find(
    (d) => d.name === "main",
  );
  expect(resolve(main?.file ?? "")).toBe(resolve(directory, "test.db"));
  keys = await import("./access-keys");
  for (const acct of [a, b])
    db.prepare(
      `INSERT INTO accounts (id, account_id, account_name, email, password_hash, created_at)
       VALUES (?, ?, ?, ?, 'unused', ?)`,
    ).run(acct.id, acct.accountId, acct.id, `${acct.id}@test.invalid`, Date.now());
});

beforeEach(() => {
  db.prepare("DELETE FROM access_keys").run();
});

afterAll(() => {
  db.close();
  if (oldPath === undefined) delete process.env.DATABASE_PATH;
  else process.env.DATABASE_PATH = oldPath;
  rmSync(directory, { recursive: true, force: true });
});

describe("access keys", () => {
  it("creates AWS-shaped keys, shows the secret once and stores it encrypted", () => {
    const created = keys.createAccessKey(a.id);
    expect(created.accessKeyId).toMatch(/^AKIA[A-Z2-7]{16}$/);
    expect(created.secretAccessKey).toHaveLength(40);
    expect(created.status).toBe("Active");
    const listed = keys.listAccessKeys(a.id);
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(created.secretAccessKey);
    expect(listed[0]).not.toHaveProperty("secretAccessKey");
    const row = db.prepare("SELECT * FROM access_keys").get() as Record<string, string>;
    expect(JSON.stringify(row)).not.toContain(created.secretAccessKey);
    expect(row.secret_ciphertext).toMatch(/^v1\./);
  });

  it("enforces the two-key limit per account", () => {
    keys.createAccessKey(a.id);
    keys.createAccessKey(a.id);
    expect(() => keys.createAccessKey(a.id)).toThrow(keys.AccessKeyError);
    expect(keys.listAccessKeys(a.id)).toHaveLength(keys.MAX_ACCESS_KEYS);
    // Another account is unaffected.
    expect(keys.createAccessKey(b.id).status).toBe("Active");
  });

  it("isolates accounts for list, status and delete", () => {
    const k = keys.createAccessKey(a.id);
    expect(keys.listAccessKeys(b.id)).toEqual([]);
    expect(() => keys.setAccessKeyStatus(b.id, k.accessKeyId, "Inactive")).toThrow(/not found/);
    expect(() => keys.deleteAccessKey(b.id, k.accessKeyId)).toThrow(/not found/);
    expect(keys.resolveAccessKey(k.accessKeyId)?.accountUuid).toBe(a.id);
  });

  it("resolves only active keys with the principal contract", () => {
    const k = keys.createAccessKey(a.id);
    expect(keys.resolveAccessKey(k.accessKeyId)).toEqual({
      accessKeyId: k.accessKeyId,
      accountUuid: a.id,
      accountId: a.accountId,
      secretAccessKey: k.secretAccessKey,
      principalArn: `arn:aws:iam::${a.accountId}:root`,
    });
    keys.setAccessKeyStatus(a.id, k.accessKeyId, "Inactive");
    expect(keys.resolveAccessKey(k.accessKeyId)).toBeNull();
    keys.setAccessKeyStatus(a.id, k.accessKeyId, "Active");
    expect(keys.resolveAccessKey(k.accessKeyId)).not.toBeNull();
    keys.deleteAccessKey(a.id, k.accessKeyId);
    expect(keys.resolveAccessKey(k.accessKeyId)).toBeNull();
    expect(keys.resolveAccessKey("AKIAAAAAAAAAAAAAAAAA")).toBeNull();
    expect(keys.resolveAccessKey("not-a-key")).toBeNull();
    expect(() => keys.setAccessKeyStatus(a.id, "x", "Bogus" as "Active")).toThrow(/Active or Inactive/);
  });

  it("records last-used metadata", () => {
    const k = keys.createAccessKey(a.id);
    expect(keys.listAccessKeys(a.id)[0].lastUsed).toBeNull();
    keys.markAccessKeyUsed(k.accessKeyId, "s3", "ap-southeast-1", 1_800_000_000_000);
    expect(keys.listAccessKeys(a.id)[0].lastUsed).toEqual({
      at: 1_800_000_000_000,
      service: "s3",
      region: "ap-southeast-1",
    });
  });

  it("binds ciphertext to its key ID and rejects tampering", () => {
    const sealed = keys.sealSecret("AKIAAAAAAAAAAAAAAAAA", "secret-value");
    expect(keys.openSecret("AKIAAAAAAAAAAAAAAAAA", sealed)).toBe("secret-value");
    expect(() => keys.openSecret("AKIABBBBBBBBBBBBBBBB", sealed)).toThrow();
    const raw = Buffer.from(sealed.slice(3), "base64url");
    raw[raw.length - 1] ^= 1;
    expect(() => keys.openSecret("AKIAAAAAAAAAAAAAAAAA", `v1.${raw.toString("base64url")}`)).toThrow();
    // Random nonce: sealing twice differs.
    expect(keys.sealSecret("AKIAAAAAAAAAAAAAAAAA", "x")).not.toBe(keys.sealSecret("AKIAAAAAAAAAAAAAAAAA", "x"));
  });
});
