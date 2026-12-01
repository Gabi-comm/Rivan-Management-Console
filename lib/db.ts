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
CREATE TABLE IF NOT EXISTS s3_buckets (
  name TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  region TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  data TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS s3_buckets_account ON s3_buckets(account_id);
CREATE TABLE IF NOT EXISTS s3_objects (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  bucket TEXT NOT NULL REFERENCES s3_buckets(name),
  key TEXT NOT NULL,
  version_id TEXT,
  is_latest INTEGER NOT NULL,
  delete_marker INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL,
  etag TEXT NOT NULL,
  content_type TEXT NOT NULL,
  storage_class TEXT NOT NULL,
  metadata TEXT NOT NULL DEFAULT '{}',
  tags TEXT NOT NULL DEFAULT '[]',
  file_id TEXT,
  created_at INTEGER NOT NULL,
  noncurrent_since INTEGER
);
CREATE INDEX IF NOT EXISTS s3_objects_key ON s3_objects(bucket, key, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS s3_objects_latest ON s3_objects(bucket, key) WHERE is_latest = 1;
CREATE UNIQUE INDEX IF NOT EXISTS s3_objects_version ON s3_objects(bucket, key, IFNULL(version_id, 'null'));
CREATE INDEX IF NOT EXISTS s3_objects_account ON s3_objects(account_id);
-- Absolute snapshots at each storage mutation; old history survives permanent deletion.
CREATE TABLE IF NOT EXISTS s3_metric_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  bucket TEXT NOT NULL,
  t INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  objects INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS s3_metric_history ON s3_metric_events(account_id, bucket, t);
CREATE TABLE IF NOT EXISTS s3_export_tasks (
  account_id TEXT NOT NULL,
  region TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (account_id, id)
);
`;
// F4 state is additive: Phase 5 metadata and files retain their original meaning.
const F4_SCHEMA = `
CREATE TABLE IF NOT EXISTS s3_account_settings (
  account_id TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS s3_access_points (
  name TEXT NOT NULL,
  account_id TEXT NOT NULL,
  alias TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL,
  PRIMARY KEY(account_id,
  name)
);
CREATE TABLE IF NOT EXISTS s3_multipart (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  bucket TEXT NOT NULL,
  key TEXT NOT NULL,
  initiated_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS s3_parts (
  upload_id TEXT NOT NULL,
  part_number INTEGER NOT NULL,
  file_id TEXT NOT NULL,
  size INTEGER NOT NULL,
  etag TEXT NOT NULL,
  checksum TEXT,
  PRIMARY KEY(upload_id,
  part_number)
);
CREATE TABLE IF NOT EXISTS s3_events (
  id TEXT PRIMARY KEY,
  bucket TEXT NOT NULL,
  time INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS s3_events_bucket ON s3_events(bucket, time);
CREATE TABLE IF NOT EXISTS s3_request_metrics (
  bucket TEXT NOT NULL,
  filter_id TEXT NOT NULL,
  t INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY(bucket,
  filter_id,
  t)
);
CREATE TABLE IF NOT EXISTS s3_access_logs (
  id TEXT PRIMARY KEY,
  bucket TEXT NOT NULL,
  t INTEGER NOT NULL,
  line TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS s3_batch_jobs (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS s3_batch_tasks (
  job_id TEXT NOT NULL,
  task_index INTEGER NOT NULL,
  data TEXT NOT NULL,
  result TEXT,
  PRIMARY KEY(job_id,
  task_index)
);
CREATE TABLE IF NOT EXISTS s3_analyzer_archives (
  account_id TEXT NOT NULL,
  bucket TEXT NOT NULL,
  PRIMARY KEY(account_id,
  bucket)
);
`;
// F4.2 access keys. owner_type/owner_name leave room for Phase 6 IAM users;
// root keys use owner_type 'root' and an empty owner_name.
const ACCESS_KEY_SCHEMA = `
CREATE TABLE IF NOT EXISTS access_keys (
  access_key_id     TEXT PRIMARY KEY,
  account_id        TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  owner_type        TEXT NOT NULL DEFAULT 'root' CHECK (owner_type IN ('root', 'user')),
  owner_name        TEXT NOT NULL DEFAULT '',
  status            TEXT NOT NULL CHECK (status IN ('Active', 'Inactive')),
  secret_ciphertext TEXT NOT NULL,
  created_at        INTEGER NOT NULL,
  last_used_at      INTEGER,
  last_used_service TEXT,
  last_used_region  TEXT
);
CREATE INDEX IF NOT EXISTS access_keys_owner ON access_keys(account_id, owner_type, owner_name);
`;
const IAM_SCHEMA = `
CREATE TABLE IF NOT EXISTS help_feedback (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  topic      TEXT NOT NULL,
  helpful    INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS iam_resources (
  id         TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  name       TEXT NOT NULL,
  path       TEXT NOT NULL DEFAULT '/',
  arn        TEXT NOT NULL,
  data       TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS iam_resources_name ON iam_resources(account_id, type, lower(name));
CREATE TABLE IF NOT EXISTS iam_sessions (
  access_key_id     TEXT PRIMARY KEY,
  account_id        TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  role_id           TEXT NOT NULL,
  session_name      TEXT NOT NULL,
  secret_ciphertext TEXT NOT NULL,
  token_hash        TEXT NOT NULL,
  source            TEXT NOT NULL DEFAULT '',
  created_at        INTEGER NOT NULL,
  expires_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS iam_sessions_role ON iam_sessions(account_id, role_id);
CREATE TABLE IF NOT EXISTS iam_account_settings (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  data       TEXT NOT NULL DEFAULT '{}'
);
`;
const globalForDb = globalThis as unknown as { rivanDb?: DatabaseSync };

function open(): DatabaseSync {
  const file = resolve(/*turbopackIgnore: true*/ process.env.DATABASE_PATH || "./data/rivan.db");
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 5000");
  // Switching to WAL can fail with SQLITE_BUSY without honouring busy_timeout while another
  // process (a second Next.js worker) is doing the same, so retry it briefly.
  for (let attempt = 0; ; attempt++) {
    try {
      db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
      break;
    } catch (err) {
      if ((err as { errcode?: number }).errcode !== 5 || attempt >= 100) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  db.exec(SCHEMA);
  return db;
}

export const db: DatabaseSync = globalForDb.rivanDb ?? (globalForDb.rivanDb = open());
// Re-apply on every module load (all statements are IF NOT EXISTS) so a dev server
// that cached the connection before a schema change still gets new tables.
db.exec(SCHEMA);
db.exec(F4_SCHEMA);
db.exec(ACCESS_KEY_SCHEMA);
db.exec(IAM_SCHEMA);
// Multiple Next workers can initialize the same database concurrently.
// The schema check and ALTER must hold one write lock to avoid duplicate-column races.
db.exec("BEGIN IMMEDIATE");
try {
  const objectColumns = db.prepare("PRAGMA table_info(s3_objects)").all() as { name: string }[];
  if (!objectColumns.some((column) => column.name === "details")) {
    db.exec("ALTER TABLE s3_objects ADD COLUMN details TEXT NOT NULL DEFAULT '{}'");
  }
  if (!objectColumns.some((column) => column.name === "encrypted")) {
    db.exec("ALTER TABLE s3_objects ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0");
  }
  db.exec("COMMIT");
} catch (error) {
  db.exec("ROLLBACK");
  throw error;
}

export function newId(): string {
  return crypto.randomUUID();
}
