import "server-only";
import { randomInt } from "node:crypto";
import { db, newId } from "./db";

export type Account = {
  id: string;
  accountId: string;
  accountName: string;
  email: string;
  region: string;
  createdAt: number;
};

type AccountRow = {
  id: string;
  account_id: string;
  account_name: string;
  email: string;
  password_hash: string;
  region: string;
  created_at: number;
};

function toAccount(r: AccountRow): Account {
  return {
    id: r.id,
    accountId: r.account_id,
    accountName: r.account_name,
    email: r.email,
    region: r.region,
    createdAt: r.created_at,
  };
}

/** 12-digit account ID, like 631860342131. Never starts with 0. */
export function generateAccountId(): string {
  for (;;) {
    let id = String(randomInt(1, 10));
    for (let i = 0; i < 11; i++) id += String(randomInt(0, 10));
    const taken = db.prepare("SELECT 1 FROM accounts WHERE account_id = ?").get(id);
    if (!taken) return id;
  }
}

export function findAccountByEmail(email: string): (Account & { passwordHash: string }) | null {
  const row = db.prepare("SELECT * FROM accounts WHERE email = ?").get(email.toLowerCase()) as
    | AccountRow
    | undefined;
  return row ? { ...toAccount(row), passwordHash: row.password_hash } : null;
}

export function findAccountById(id: string): Account | null {
  const row = db.prepare("SELECT * FROM accounts WHERE id = ?").get(id) as AccountRow | undefined;
  return row ? toAccount(row) : null;
}

export function createAccount(input: {
  email: string;
  accountName: string;
  passwordHash: string;
}): Account {
  const id = newId();
  const accountId = generateAccountId();
  const now = Date.now();
  db.prepare(
    `INSERT INTO accounts (id, account_id, account_name, email, password_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, accountId, input.accountName, input.email.toLowerCase(), input.passwordHash, now);
  return findAccountById(id)!;
}

export function setAccountRegion(id: string, region: string) {
  db.prepare("UPDATE accounts SET region = ? WHERE id = ?").run(region, id);
}

export function formatAccountId(accountId: string): string {
  return accountId.replace(/(\d{4})(\d{4})(\d{4})/, "$1-$2-$3");
}
