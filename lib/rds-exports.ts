import "server-only";
import { db } from "./db";
import { addNotification } from "./console-data";
import { signToken } from "./jwt";
import { getBucketView, putObjectFromBuffer, putObjectStream, transaction, type Account } from "./s3-store";
import { S3Error, invalid, validateKey } from "./s3-validation";
import type { CreateExportInput, ExportTaskView } from "./s3-types";

type Task = ExportTaskView & { simulated: boolean; dbName: string; engineVersion: string; prepared?: boolean };
const AGENT_FETCH_TIMEOUT_MS = 10 * 60_000;
const INTERRUPTED_EXPORT_TIMEOUT_MS = AGENT_FETCH_TIMEOUT_MS + 5 * 60_000;
function save(account: Account, t: Task) {
  db.prepare("UPDATE s3_export_tasks SET data = ? WHERE account_id = ? AND id = ?").run(
    JSON.stringify(t),
    account.id,
    t.id,
  );
}

/** Validate a snapshot export and stream a real dump when available. */
export async function createExportTask(
  account: Account,
  region: string,
  input: CreateExportInput,
): Promise<{ id: string }> {
  if (!input || typeof input.name !== "string" || !/^[a-zA-Z][a-zA-Z0-9-]{0,59}$/.test(input.name)) {
    invalid("name", "Use a name starting with a letter, up to 60 letters, digits or hyphens.");
  }
  if (typeof input.prefix !== "string" || Buffer.byteLength(input.prefix) > 700) {
    invalid("prefix", "Prefix must be at most 700 UTF-8 bytes.");
  }
  if (input.prefix) {
    validateKey(input.prefix);
  }
  const snapshot = db
    .prepare(
      `SELECT name, state, data
       FROM vpc_resources
       WHERE id = ? AND account_id = ? AND region = ? AND type = 'rds-snapshot'`,
    )
    .get(input.snapshotId, account.id, region) as { name: string; state: string; data: string } | undefined;
  if (!snapshot || snapshot.state !== "available") {
    invalid("snapshotId", "Choose an available snapshot in this region.");
  }
  const bucket = getBucketView(account, input.bucket);
  if (!bucket || !bucket.isOwner) {
    invalid("bucket", "Choose an existing S3 bucket owned by this account.");
  }
  if (bucket.region !== region) {
    invalid("bucket", "The export bucket must be in the snapshot's region.");
  }
  const source = JSON.parse(snapshot.data),
    simulated = !!source.simulated;
  const t: Task = {
    id: input.name,
    snapshotId: input.snapshotId,
    snapshotName: snapshot.name,
    sourceEngine: String(source.engine),
    bucket: input.bucket,
    prefix: input.prefix.replace(/^\/+|\/+$/g, ""),
    status: "STARTING",
    message: "Export task starting.",
    objectKeys: [],
    sizeBytes: 0,
    createdAt: Date.now(),
    completedAt: null,
    simulated,
    dbName: String(source.dbName || "database"),
    engineVersion: String(source.engineVersion || ""),
  };
  transaction(() => {
    if (db.prepare("SELECT 1 FROM s3_export_tasks WHERE account_id = ? AND id = ?").get(account.id, t.id)) {
      invalid("name", "An export with this name already exists.");
    }
    db.prepare("INSERT INTO s3_export_tasks (account_id, region, id, data) VALUES (?, ?, ?, ?)").run(
      account.id,
      region,
      t.id,
      JSON.stringify(t),
    );
    addNotification(account.id, "s3", `RDS export ${t.id} started for snapshot ${snapshot.name}.`);
  });
  if (!simulated) {
    try {
      t.status = "IN_PROGRESS";
      t.message = "Streaming the snapshot's real SQL dump to S3.";
      save(account, t);
      const base = process.env.RDS_AGENT_URL?.replace(/\/$/, "");
      if (!base) {
        throw new Error("This is a real snapshot. Configure RDS_AGENT_URL to export its dump.");
      }
      const token = await signToken({}, { subject: "rivan-console", audience: "rds-agent", expiresIn: "60s" });
      const response = await fetch(`${base}/snapshots/${encodeURIComponent(t.snapshotId)}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: AbortSignal.timeout(AGENT_FETCH_TIMEOUT_MS),
      });
      if (!response.ok || !response.body) {
        throw new Error(`Snapshot dump unavailable (RDS agent HTTP ${response.status}).`);
      }
      const name = t.dbName.replace(/[^A-Za-z0-9_-]/g, "_");
      const key = `${t.prefix ? t.prefix + "/" : ""}${t.id}/${name}.sql.gz`;
      const object = await putObjectStream(account, t.bucket, key, response.body, {
        contentType: "application/gzip",
        metadata: { "rds-snapshot-id": t.snapshotId, "export-id": t.id },
      });
      t.objectKeys.push(key);
      t.sizeBytes += object.sizeBytes;
      t.prepared = true;
      t.message = "Snapshot dump stored; preparing export manifest.";
      save(account, t);
    } catch (e) {
      fail(account, t, e);
    }
  }
  return { id: t.id };
}

function fail(account: Account, t: Task, e: unknown) {
  t.status = "FAILED";
  t.message = e instanceof Error ? e.message : "Export failed.";
  t.completedAt = Date.now();
  save(account, t);
  addNotification(account.id, "s3", `RDS export ${t.id} failed: ${t.message}`);
}

function finish(account: Account, t: Task) {
  try {
    const root = `${t.prefix ? t.prefix + "/" : ""}${t.id}/`;
    if (t.simulated) {
      const key = `${root}schema_summary.json`;
      const object = putObjectFromBuffer(
        account,
        t.bucket,
        key,
        JSON.stringify(
          {
            snapshotId: t.snapshotId,
            engine: t.sourceEngine,
            engineVersion: t.engineVersion,
            schema: t.dbName,
            tables: [],
            tableDataAvailable: false,
            note: "Simulated RDS instance: no database or table rows exist. This is a configuration summary, not a data dump.",
          },
          null,
          2,
        ),
        { contentType: "application/json" },
      );
      t.objectKeys.push(key);
      t.sizeBytes += object.sizeBytes;
    }
    const key = `${root}export_info.json`;
    const message = t.simulated
      ? "Simulated RDS: exported snapshot configuration and an empty table summary; no SQL data exists."
      : "Exported the snapshot's real gzip-compressed logical SQL dump (all databases in the snapshot).";
    const object = putObjectFromBuffer(
      account,
      t.bucket,
      key,
      JSON.stringify(
        {
          exportId: t.id,
          snapshotId: t.snapshotId,
          snapshotName: t.snapshotName,
          sourceEngine: t.sourceEngine,
          simulated: t.simulated,
          format: t.simulated ? "configuration-summary-json" : "sql-gzip",
          objectKeys: [...t.objectKeys, key],
          completedAt: Date.now(),
          message,
        },
        null,
        2,
      ),
      { contentType: "application/json" },
    );
    t.objectKeys.push(key);
    t.sizeBytes += object.sizeBytes;
    t.status = "COMPLETE";
    t.completedAt = Date.now();
    t.message = message;
    save(account, t);
    addNotification(account.id, "s3", `RDS export ${t.id} completed in ${t.bucket}. ${message}`);
  } catch (e) {
    fail(account, t, e);
  }
}

/** Settle export progress and fail interrupted real streams after their timeout. */
export function listExportTasks(account: Account, region: string): ExportTaskView[] {
  const tasks = (
    db
      .prepare("SELECT data FROM s3_export_tasks WHERE account_id = ? AND region = ? ORDER BY rowid DESC")
      .all(account.id, region) as { data: string }[]
  ).map(row => JSON.parse(row.data) as Task);
  for (const t of tasks) {
    const elapsed = Date.now() - t.createdAt;
    if (t.status === "STARTING" && elapsed >= 1000) {
      t.status = "IN_PROGRESS";
      t.message = "Preparing snapshot export objects.";
      save(account, t);
    }
    if (t.status === "IN_PROGRESS" && !t.simulated && !t.prepared && elapsed >= INTERRUPTED_EXPORT_TIMEOUT_MS) {
      fail(account, t, new Error("Export interrupted; start a new export."));
    }
    if (t.status === "IN_PROGRESS" && elapsed >= 3000 && (t.simulated || t.prepared)) {
      finish(account, t);
    }
  }
  return tasks.map(t => ({
    id: t.id,
    snapshotId: t.snapshotId,
    snapshotName: t.snapshotName,
    sourceEngine: t.sourceEngine,
    bucket: t.bucket,
    prefix: t.prefix,
    status: t.status,
    message: t.message,
    objectKeys: t.objectKeys,
    sizeBytes: t.sizeBytes,
    createdAt: t.createdAt,
    completedAt: t.completedAt,
  }));
}
// The API uses the same structured input errors as S3 operations.
export { S3Error };
