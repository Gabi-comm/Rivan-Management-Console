import "server-only";
import { randomBytes } from "node:crypto";
import { db } from "./db";
import {
  computeEksAnywhereListPrice,
  type CreateEksAnywhereSubscriptionInput,
  type EksAnywhereSubscription,
  type EksAnywhereSubscriptionStatus,
  type EksAnywhereTag,
  type EksAnywhereTermYears,
  type UpdateEksAnywhereSubscriptionInput,
} from "@/components/eks/eks-anywhere-types";

/**
 * Per-account persistence for Amazon EKS Anywhere Enterprise Subscriptions.
 * Stored in its own SQLite table created on demand. Informational AWS list prices
 * are recorded on each subscription, and subscriptions are NEVER added to billing meters.
 */

const TABLE_SQL = `
CREATE TABLE IF NOT EXISTS eks_anywhere_subscriptions (
  id              TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL,
  region          TEXT NOT NULL,
  name            TEXT NOT NULL,
  arn             TEXT NOT NULL,
  term_years      INTEGER NOT NULL CHECK (term_years IN (1, 3)),
  license_qty     INTEGER NOT NULL,
  auto_renew      INTEGER NOT NULL DEFAULT 1,
  status          TEXT NOT NULL CHECK (status IN ('ACTIVE', 'CANCELLED', 'EXPIRED')),
  list_price_usd  INTEGER NOT NULL,
  tags            TEXT NOT NULL DEFAULT '[]',
  created_at      INTEGER NOT NULL,
  expires_at      INTEGER NOT NULL,
  cancelled_at    INTEGER
);
CREATE INDEX IF NOT EXISTS eks_anywhere_subs_account
  ON eks_anywhere_subscriptions(account_id, created_at DESC);
`;

let tableReady = false;

function ensureTable() {
  if (tableReady) return;
  db.exec(TABLE_SQL);
  tableReady = true;
}

export type EksAnywhereErrorCode =
  | "InvalidParameterException"
  | "ResourceNotFoundException"
  | "ResourceInUseException";

const STATUS_MAP: Record<EksAnywhereErrorCode, number> = {
  InvalidParameterException: 400,
  ResourceNotFoundException: 404,
  ResourceInUseException: 409,
};

export class EksAnywhereError extends Error {
  status: number;
  constructor(
    public code: EksAnywhereErrorCode,
    message: string,
    public errors?: Record<string, string>,
  ) {
    super(message);
    this.status = STATUS_MAP[code];
  }
}

const invalid = (errors: Record<string, string>) =>
  new EksAnywhereError("InvalidParameterException", Object.values(errors)[0], errors);

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const MAX_LICENSES = 100;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

type SubscriptionRow = {
  id: string;
  account_id: string;
  region: string;
  name: string;
  arn: string;
  term_years: number;
  license_qty: number;
  auto_renew: number;
  status: string;
  list_price_usd: number;
  tags: string;
  created_at: number;
  expires_at: number;
  cancelled_at: number | null;
};

function parseTags(raw: string): EksAnywhereTag[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as EksAnywhereTag[]) : [];
  } catch {
    return [];
  }
}

function toSubscription(row: SubscriptionRow): EksAnywhereSubscription {
  return {
    id: row.id,
    arn: row.arn,
    name: row.name,
    region: row.region,
    termYears: (row.term_years === 3 ? 3 : 1) as EksAnywhereTermYears,
    licenseQuantity: row.license_qty,
    autoRenew: Boolean(row.auto_renew),
    status: row.status as EksAnywhereSubscriptionStatus,
    listPriceUsd: row.list_price_usd,
    tags: parseTags(row.tags),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    cancelledAt: row.cancelled_at ?? null,
  };
}

function cleanTags(input: unknown): EksAnywhereTag[] {
  if (input !== undefined && !Array.isArray(input)) {
    throw invalid({ tags: "Tags must be a list." });
  }
  const raw = Array.isArray(input) ? input : [];
  if (raw.length > 50) throw invalid({ tags: "You can add up to 50 tags." });
  const seen = new Set<string>();
  return raw.map((t: Partial<EksAnywhereTag>, i) => {
    const key = String(t?.key ?? "").trim();
    const value = String(t?.value ?? "").trim();
    if (!key) throw invalid({ [`tag${i}`]: "Tag key is required." });
    if (key.length > 128) throw invalid({ [`tag${i}`]: "Keys can be up to 128 characters." });
    if (key.toLowerCase().startsWith("aws:")) {
      throw invalid({ [`tag${i}`]: "Keys can't start with aws:." });
    }
    if (value.length > 256) throw invalid({ [`tag${i}`]: "Values can be up to 256 characters." });
    if (seen.has(key)) throw invalid({ [`tag${i}`]: "Keys must be unique." });
    seen.add(key);
    return { key, value };
  });
}

const hex = (n: number) => randomBytes(Math.ceil(n / 2)).toString("hex").slice(0, n);

export function listSubscriptions(accountUuid: string): EksAnywhereSubscription[] {
  ensureTable();
  const rows = db
    .prepare(
      `SELECT id, account_id, region, name, arn, term_years, license_qty, auto_renew, status,
              list_price_usd, tags, created_at, expires_at, cancelled_at
         FROM eks_anywhere_subscriptions
        WHERE account_id = ?
        ORDER BY created_at DESC`,
    )
    .all(accountUuid) as SubscriptionRow[];
  return rows.map(toSubscription);
}

export function getSubscription(accountUuid: string, id: string): EksAnywhereSubscription | null {
  ensureTable();
  const row = db
    .prepare(
      `SELECT id, account_id, region, name, arn, term_years, license_qty, auto_renew, status,
              list_price_usd, tags, created_at, expires_at, cancelled_at
         FROM eks_anywhere_subscriptions
        WHERE account_id = ? AND id = ?`,
    )
    .get(accountUuid, id) as SubscriptionRow | undefined;
  return row ? toSubscription(row) : null;
}

export function createSubscription(
  account: { id: string; accountId: string },
  region: string,
  input: CreateEksAnywhereSubscriptionInput,
): EksAnywhereSubscription {
  ensureTable();
  const errors: Record<string, string> = {};
  const name = String(input.name ?? "").trim();
  if (!NAME_RE.test(name)) {
    errors.name =
      "Use 1 to 100 letters, numbers, hyphens, and underscores, starting with a letter or number.";
  }

  const termNum = Number(input.termYears);
  if (termNum !== 1 && termNum !== 3) {
    errors.termYears = "Choose a 1-year or 3-year subscription term.";
  }

  const qty = Number(input.licenseQuantity);
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_LICENSES) {
    errors.licenseQuantity = `Enter a whole number of licenses between 1 and ${MAX_LICENSES}.`;
  }

  if (Object.keys(errors).length) throw invalid(errors);

  const tags = cleanTags(input.tags);
  const existing = db
    .prepare(
      "SELECT id FROM eks_anywhere_subscriptions WHERE account_id = ? AND name = ? AND status = 'ACTIVE'",
    )
    .get(account.id, name) as { id: string } | undefined;
  if (existing) {
    throw invalid({ name: `An active subscription named ${name} already exists.` });
  }

  const termYears = termNum as EksAnywhereTermYears;
  const autoRenew = input.autoRenew ?? true;
  const id = `sub-${hex(17)}`;
  const arn = `arn:aws:eks:${region}:${account.accountId}:eks-anywhere-subscription/${id}`;
  const now = Date.now();
  const expiresAt = now + termYears * YEAR_MS;
  const { totalTermUsd } = computeEksAnywhereListPrice(termYears, qty);

  db.prepare(
    `INSERT INTO eks_anywhere_subscriptions
      (id, account_id, region, name, arn, term_years, license_qty, auto_renew, status,
       list_price_usd, tags, created_at, expires_at, cancelled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, NULL)`,
  ).run(
    id,
    account.id,
    region,
    name,
    arn,
    termYears,
    qty,
    autoRenew ? 1 : 0,
    totalTermUsd,
    JSON.stringify(tags),
    now,
    expiresAt,
  );

  return getSubscription(account.id, id)!;
}

export function updateSubscription(
  accountUuid: string,
  id: string,
  input: UpdateEksAnywhereSubscriptionInput,
): EksAnywhereSubscription {
  ensureTable();
  const current = getSubscription(accountUuid, id);
  if (!current) {
    throw new EksAnywhereError("ResourceNotFoundException", `No subscription found with id: ${id}.`);
  }

  if (input.status === "CANCELLED") {
    return cancelSubscription(accountUuid, id);
  }

  if (typeof input.autoRenew === "boolean") {
    if (current.status !== "ACTIVE") {
      throw new EksAnywhereError(
        "ResourceInUseException",
        `Subscription ${current.name} is ${current.status} and cannot be modified.`,
      );
    }
    db.prepare(
      "UPDATE eks_anywhere_subscriptions SET auto_renew = ? WHERE account_id = ? AND id = ?",
    ).run(input.autoRenew ? 1 : 0, accountUuid, id);
  }

  return getSubscription(accountUuid, id)!;
}

export function cancelSubscription(accountUuid: string, id: string): EksAnywhereSubscription {
  ensureTable();
  const current = getSubscription(accountUuid, id);
  if (!current) {
    throw new EksAnywhereError("ResourceNotFoundException", `No subscription found with id: ${id}.`);
  }
  if (current.status === "CANCELLED") {
    return current;
  }
  const now = Date.now();
  db.prepare(
    `UPDATE eks_anywhere_subscriptions
        SET status = 'CANCELLED', auto_renew = 0, cancelled_at = ?
      WHERE account_id = ? AND id = ?`,
  ).run(now, accountUuid, id);
  return getSubscription(accountUuid, id)!;
}
