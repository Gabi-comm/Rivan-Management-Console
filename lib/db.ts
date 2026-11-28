import "server-only";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * Rivan Console data store: Node's built-in SQLite (no native build, no extra
 * container). One file on disk, mounted as a Docker volume on the VM.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL UNIQUE,
  account_name  TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  region        TEXT NOT NULL DEFAULT 'ap-southeast-1',
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS signup_sessions (
  id              TEXT PRIMARY KEY,
  email           TEXT NOT NULL,
  account_name    TEXT NOT NULL,
  step            TEXT NOT NULL,
  captcha_text    TEXT,
  code_hash       TEXT,
  code_expires_at INTEGER,
  code_sent_at    INTEGER,
  attempts        INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS service_visits (
  account_id TEXT NOT NULL,
  service    TEXT NOT NULL,
  visited_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, service)
);

CREATE TABLE IF NOT EXISTS resources (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL,
  service     TEXT NOT NULL,
  type        TEXT NOT NULL,
  name        TEXT NOT NULL,
  region      TEXT NOT NULL,
  status      TEXT NOT NULL,
  hourly_rate REAL NOT NULL,
  started_at  INTEGER NOT NULL,
  stopped_at  INTEGER
);
CREATE INDEX IF NOT EXISTS resources_account ON resources(account_id);

CREATE TABLE IF NOT EXISTS usage_records (
  account_id TEXT NOT NULL,
  service    TEXT NOT NULL,
  month      TEXT NOT NULL,
  amount     REAL NOT NULL,
  PRIMARY KEY (account_id, service, month)
);

CREATE TABLE IF NOT EXISTS notifications (
  id         TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  kind       TEXT NOT NULL,
  message    TEXT NOT NULL,
  read       INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_account ON notifications(account_id, created_at);

-- Networking resources (VPC service). One row per VPC, subnet, route table, gateway…
CREATE TABLE IF NOT EXISTS vpc_resources (
  id         TEXT PRIMARY KEY,           -- e.g. vpc-0a1b2c3d4e5f67890
  account_id TEXT NOT NULL,
  region     TEXT NOT NULL,
  type       TEXT NOT NULL,              -- vpc, subnet, route-table, igw, nat, endpoint, nacl, sg, …
  name       TEXT NOT NULL DEFAULT '',
  vpc_id     TEXT,
  state      TEXT NOT NULL,
  data       TEXT NOT NULL DEFAULT '{}', -- JSON details per type
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS vpc_resources_account ON vpc_resources(account_id, region, type);
CREATE INDEX IF NOT EXISTS vpc_resources_vpc ON vpc_resources(vpc_id);

CREATE TABLE IF NOT EXISTS ec2_resources (
  id         TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  region     TEXT NOT NULL,
  type       TEXT NOT NULL CHECK (type IN ('instance', 'key-pair', 'volume')),
  name       TEXT NOT NULL DEFAULT '',
  vpc_id     TEXT,
  state      TEXT NOT NULL,
  data       TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ec2_resources_account ON ec2_resources(account_id, region, type);
`;

const globalForDb = globalThis as unknown as { rivanDb?: DatabaseSync };

function open(): DatabaseSync {
  const file = resolve(/*turbopackIgnore: true*/ process.env.DATABASE_PATH || "./data/rivan.db");
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  return db;
}

export const db: DatabaseSync = globalForDb.rivanDb ?? (globalForDb.rivanDb = open());
// Re-apply on every module load (all statements are IF NOT EXISTS) so a dev server
// that cached the connection before a schema change still gets new tables.
db.exec(SCHEMA);

export function newId(): string {
  return crypto.randomUUID();
}
