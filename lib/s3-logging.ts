import "server-only";
import { randomUUID } from "node:crypto";
import { db } from "./db";
import { canonicalUserId } from "./s3-acl";
import { dataOf, accountNumber } from "./s3-config";
import { putObjectFromBuffer, rawBucket, type Account, type BucketRow } from "./s3-store";
const quote = (text: string) => `"${text.replace(/[\r\n]/g, " ").replaceAll('"', "'")}"`;

export function logRequest(
  bucket: BucketRow,
  req: Request,
  status: number,
  key: string,
  requester: string,
  ip: string,
  bytes: number,
  latency: number,
) {
  if (!dataOf(bucket).logging) return;
  const date = new Date();
  const stamp = `${String(date.getUTCDate()).padStart(2, "0")}/${date.toLocaleString("en-US", { month: "short", timeZone: "UTC" })}/${date.getUTCFullYear()}:${date.toISOString().slice(11, 19)} +0000`;
  const id = randomUUID();
  const operation = `REST.${req.method}.${key ? "OBJECT" : "BUCKET"}`;
  const line = `${canonicalUserId(accountNumber(bucket.account_id))} ${bucket.name} [${stamp}] ${ip} ${requester} ${id} ${operation} ${encodeURIComponent(key) || "-"} ${quote(`${req.method} ${new URL(req.url).pathname} HTTP/1.1`)} ${status} ${status >= 400 ? "AccessDenied" : "-"} ${bytes} ${bytes} ${latency} ${latency} ${quote(req.headers.get("referer") ?? "-")} ${quote(req.headers.get("user-agent") ?? "-")} - - - - - - -`;
  db.prepare("INSERT INTO s3_access_logs VALUES (?, ?, ?, ?)").run(id, bucket.name, Date.now(), line);
}

export function settleLogs(account: Account, bucket: BucketRow, now: number) {
  const config = dataOf(bucket).logging;
  if (!config) return;
  const destination = rawBucket(config.targetBucket);
  if (!destination || destination.account_id !== bucket.account_id || destination.region !== bucket.region)
    return;
  const rows = db
    .prepare("SELECT id, line FROM s3_access_logs WHERE bucket = ? AND t <= ? ORDER BY t")
    .all(bucket.name, now - 60_000) as { id: string; line: string }[];
  if (!rows.length) return;
  try {
    const key = `${config.targetPrefix}${new Date(now).toISOString().replace(/[T:]/g, "-").slice(0, 19)}-${randomUUID()}`;
    putObjectFromBuffer(account, config.targetBucket, key, rows.map((r) => r.line).join("\n") + "\n", {
      contentType: "text/plain",
    });
    for (const row of rows) db.prepare("DELETE FROM s3_access_logs WHERE id = ?").run(row.id);
  } catch {
    /* Durable pending rows are retried lazily. */
  }
}
