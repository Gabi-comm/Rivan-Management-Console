import "server-only";
import { randomUUID } from "node:crypto";
import { db } from "./db";
import {
  rawBucket,
  rawObject,
  objects,
  objectView,
  objectOperation,
  putObjectFromBuffer,
  settleS3,
  type Account,
} from "./s3-store";
import { readFileStream } from "./s3-storage";
import { requireAccess } from "./s3-auth";
import { replicateObject } from "./s3-replication";
import { csvCell } from "./s3-inventory";
import { S3Error } from "./s3-validation";
import type { BatchJobView, CreateBatchJobInput, ObjectOp } from "./s3-types";

function save(account: Account, job: BatchJobView) {
  db.prepare("UPDATE s3_batch_jobs SET data = ? WHERE id = ? AND account_id = ?").run(
    JSON.stringify(job),
    job.id,
    account.id,
  );
}

export function createBatchJob(account: Account, input: CreateBatchJobInput): BatchJobView {
  if (
    !input ||
    !Number.isInteger(input.priority) ||
    input.priority < 0 ||
    input.priority > 2147483647 ||
    typeof input.description !== "string" ||
    input.description.length > 256 ||
    ![
      "Copy",
      "ReplaceTags",
      "DeleteTags",
      "ReplaceAcl",
      "Restore",
      "ObjectLockRetention",
      "ObjectLockLegalHold",
      "Replicate",
    ].includes(input.operation?.type) ||
    !["CSV", "Generated"].includes(input.manifest?.type) ||
    typeof input.requireConfirmation !== "boolean"
  )
    throw new S3Error("Invalid batch job configuration.");
  const source = rawBucket(input.manifest.bucket);
  if (!source || source.account_id !== account.id) throw new S3Error("Choose an owned manifest bucket.");
  if (
    input.report &&
    (typeof input.report.prefix !== "string" || rawBucket(input.report.bucket)?.account_id !== account.id)
  )
    throw new S3Error("Choose an owned report bucket.");
  const job: BatchJobView = {
    ...input,
    id: randomUUID(),
    status: input.requireConfirmation ? "Suspended" : "Ready",
    progress: { total: 0, succeeded: 0, failed: 0 },
    failureReasons: [],
    reportKey: null,
    createdAt: Date.now(),
    terminatedAt: null,
  };
  db.prepare("INSERT INTO s3_batch_jobs VALUES (?, ?, ?)").run(job.id, account.id, JSON.stringify(job));
  return job;
}

/** RFC 4180 CSV parser supports quoted keys, embedded commas and escaped quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" && !quoted) {
      row.push(cell.replace(/\r$/, ""));
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (quoted) throw new S3Error("Invalid CSV manifest.");
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

async function manifest(account: Account, job: BatchJobView) {
  const m = job.manifest;
  if (m.type === "CSV") {
    const bucket = rawBucket(m.bucket)!;
    requireAccess(bucket, m.key, "s3:GetObject", account);
    const r = rawObject(m.bucket, m.key);
    if (!r?.file_id || !objectView(r).readable) throw new S3Error("Manifest is not readable.");
    const chunks: Buffer[] = [];
    for await (const chunk of readFileStream(r.file_id, undefined, undefined, !!r.encrypted))
      chunks.push(chunk as Buffer);
    return parseCsv(Buffer.concat(chunks).toString()).map(([bucket, key, versionId]) => ({
      bucket,
      key: decodeURIComponent(key),
      versionId: versionId === "null" ? null : versionId,
    }));
  }
  return objects(m.bucket)
    .filter(
      (r) =>
        !r.delete_marker &&
        r.key.startsWith(m.prefix) &&
        (m.includedVersions === "All" || r.is_latest) &&
        (!m.storageClasses.length || m.storageClasses.includes(r.storage_class)) &&
        (m.createdAfter === null || r.created_at > m.createdAfter) &&
        (m.createdBefore === null || r.created_at < m.createdBefore) &&
        (m.replicationStatus === null || (objectView(r).replicationStatus ?? "NONE") === m.replicationStatus),
    )
    .map((r) => ({ bucket: r.bucket, key: r.key, versionId: r.version_id }));
}
const running = new Map<string, Promise<BatchJobView[]>>();

export function batchJobs(account: Account): Promise<BatchJobView[]> {
  const existing = running.get(account.id);
  if (existing) return existing;
  const operation = runJobs(account).finally(() => running.delete(account.id));
  running.set(account.id, operation);
  return operation;
}

async function runJobs(account: Account): Promise<BatchJobView[]> {
  settleS3(account);
  const rows = db
    .prepare(
      "SELECT data FROM s3_batch_jobs WHERE account_id = ? ORDER BY json_extract(data, '$.priority') DESC, rowid DESC",
    )
    .all(account.id) as { data: string }[];
  const jobs = rows.map((r) => JSON.parse(r.data) as BatchJobView);
  for (const job of jobs) {
    if (!["Ready", "Active"].includes(job.status)) continue;
    job.status = "Active";
    save(account, job);
    const report: string[] = [];
    try {
      let persisted = db
        .prepare("SELECT data FROM s3_batch_tasks WHERE job_id = ? ORDER BY task_index")
        .all(job.id) as { data: string }[];
      if (!persisted.length) {
        const generated = await manifest(account, job);
        for (const [index, entry] of generated.entries())
          db.prepare("INSERT INTO s3_batch_tasks VALUES (?, ?, ?, NULL)").run(
            job.id,
            index,
            JSON.stringify(entry),
          );
        persisted = generated.map((entry) => ({ data: JSON.stringify(entry) }));
      }
      const entries = persisted.map(
        (row) => JSON.parse(row.data) as { bucket: string; key: string; versionId?: string | null },
      );
      job.progress.total = entries.length;
      // Progress is persisted per task; an interrupted process resumes the remaining suffix.
      for (let i = job.progress.succeeded + job.progress.failed; i < entries.length; i++) {
        const current = db.prepare("SELECT data FROM s3_batch_jobs WHERE id = ?").get(job.id) as {
          data: string;
        };
        const control = JSON.parse(current.data) as BatchJobView;
        if (control.status === "Cancelled") {
          job.status = "Cancelled";
          break;
        }
        job.priority = control.priority;
        const item = entries[i];
        let failure = "";
        try {
          const base = { key: item.key, versionId: item.versionId };
          const operation = job.operation;
          let op: ObjectOp | null = null;
          switch (operation.type) {
            case "Copy":
              op = {
                op: "copy",
                ...base,
                targetBucket: operation.destinationBucket,
                targetKey: `${operation.prefix}${item.key}`,
                storageClass: operation.storageClass,
              };
              break;
            case "ReplaceTags":
              op = { op: "tags", ...base, tags: operation.tags };
              break;
            case "DeleteTags":
              op = { op: "tags", ...base, tags: [], delete: true };
              break;
            case "ReplaceAcl":
              op = { op: "acl", ...base, acl: operation.acl };
              break;
            case "Restore":
              op = { op: "restore", ...base, days: operation.days, tier: operation.tier };
              break;
            case "ObjectLockRetention":
              op = { op: "retention", ...base, mode: operation.mode, retainUntil: operation.retainUntil, bypassGovernanceRetention: operation.bypassGovernanceRetention };
              break;
            case "ObjectLockLegalHold":
              op = { op: "legal-hold", ...base, legalHold: operation.legalHold };
              break;
            case "Replicate": {
              const b = rawBucket(item.bucket);
              const r = rawObject(item.bucket, item.key, item.versionId);
              if (!b || b.account_id !== account.id || !r) throw new S3Error("Source object not found.");
              replicateObject(account, b, r);
              break;
            }
          }
          if (op) await objectOperation(account, item.bucket, op);
          job.progress.succeeded++;
        } catch (error) {
          failure = error instanceof Error ? error.message : "Task failed";
          job.progress.failed++;
          if (job.failureReasons.length < 10) job.failureReasons.push(failure);
        }
        const line =
          !job.report || job.report.scope === "AllTasks" || failure
            ? [item.bucket, item.key, item.versionId, failure ? "Failed" : "Succeeded", failure]
                .map(csvCell)
                .join(",")
            : "";
        db.prepare("UPDATE s3_batch_tasks SET result = ? WHERE job_id = ? AND task_index = ?").run(
          line,
          job.id,
          i,
        );
        save(account, job);
      }
      if (job.status === "Cancelled") {
        job.terminatedAt = Date.now();
        save(account, job);
        continue;
      }
      if (job.report) {
        const results = db
          .prepare("SELECT result FROM s3_batch_tasks WHERE job_id = ? ORDER BY task_index")
          .all(job.id) as { result: string | null }[];
        report.push(...results.map((row) => row.result ?? "").filter(Boolean));
        const cleanPrefix = job.report.prefix.replace(/\/+/g, "/").replace(/^\/|\/$/g, "");
        const base = cleanPrefix ? `${cleanPrefix}/job-${job.id}` : `job-${job.id}`;
        const taskId = randomUUID();
        const resultsKey = `${base}/results/${taskId}.csv`;
        const manifestKey = `${base}/manifest.json`;
        const csvBody = report.length ? report.join("\n") + "\n" : "";
        const csvObject = putObjectFromBuffer(account, job.report.bucket, resultsKey, csvBody, {
          contentType: "text/csv",
        });
        const manifestBody = JSON.stringify(
          {
            Format: "Report_CSV_20180820",
            ReportCreationDate: new Date().toISOString(),
            Results: [
              {
                TaskExecutionStatus: job.report.scope === "FailedTasksOnly" ? "failed" : "all",
                Bucket: job.report.bucket,
                MD5Checksum: csvObject.etag.replaceAll('"', ""),
                Key: resultsKey,
              },
            ],
          },
          null,
          2,
        );
        putObjectFromBuffer(account, job.report.bucket, manifestKey, manifestBody, {
          contentType: "application/json",
        });
        job.reportKey = resultsKey;
      }
      job.status = "Complete";
    } catch (error) {
      job.status = "Failed";
      job.failureReasons.push(error instanceof Error ? error.message : "Job failed");
    }
    job.terminatedAt = Date.now();
    save(account, job);
  }
  return jobs;
}

export async function updateBatchJob(
  account: Account,
  id: string,
  input: { action?: string; priority?: number },
) {
  const row = db
    .prepare("SELECT data FROM s3_batch_jobs WHERE id = ? AND account_id = ?")
    .get(id, account.id) as { data: string } | undefined;
  if (!row) throw new S3Error("Job not found.", 404);
  const job = JSON.parse(row.data) as BatchJobView;
  if (input.action === "confirm" && job.status === "Suspended") job.status = "Ready";
  else if (input.action === "cancel" && !["Complete", "Failed", "Cancelled"].includes(job.status)) {
    job.status = "Cancelled";
    job.terminatedAt = Date.now();
  } else if (
    input.priority !== undefined &&
    Number.isInteger(input.priority) &&
    input.priority >= 0 &&
    input.priority <= 2147483647
  )
    job.priority = input.priority;
  else throw new S3Error("Invalid job action.");
  save(account, job);
  return job;
}
