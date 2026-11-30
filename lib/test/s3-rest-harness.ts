import { createHash, createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";

/**
 * Shared harness for S3 REST tests: an isolated temporary DATABASE_PATH/S3_DATA_DIR,
 * two accounts with real access keys, and a SigV4 client that signs like botocore.
 *
 *   const h = await setupRestHarness();         // in beforeAll
 *   const r = await h.call("PUT", "/bucket");   // signed as account A
 *   await h.teardown();                          // in afterAll
 *
 * Import only from *.test.ts files.
 */

export type CallOptions = {
  headers?: Record<string, string>;
  body?: string | Buffer;
  /** "a" (default), "b", or "anonymous". */
  as?: "a" | "b" | "anonymous";
  /** Sign the payload hash (default) or send UNSIGNED-PAYLOAD. */
  unsignedPayload?: boolean;
  region?: string;
  tamperSignature?: boolean;
};

export type CallResult = {
  status: number;
  headers: Record<string, string>;
  text: string;
  body: Buffer;
};

const enc = (value: string, keepSlash = false) =>
  Array.from(Buffer.from(value, "utf8"))
    .map((b) => {
      const c = String.fromCharCode(b);
      return /[A-Za-z0-9\-._~]/.test(c) || (keepSlash && c === "/")
        ? c
        : `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
    })
    .join("");

/** Encode a "/bucket/key with spaces" path the way botocore does. */
export const encodePath = (path: string) => enc(path, true);

export async function setupRestHarness() {
  const directory = mkdtempSync(join(tmpdir(), "rivan-rest-"));
  const saved = {
    DATABASE_PATH: process.env.DATABASE_PATH,
    S3_DATA_DIR: process.env.S3_DATA_DIR,
  };
  process.env.DATABASE_PATH = join(directory, "test.db");
  process.env.S3_DATA_DIR = join(directory, "bytes");
  const { db } = await import("../db");
  const main = (db.prepare("PRAGMA database_list").all() as { name: string; file: string }[]).find(
    (d) => d.name === "main",
  );
  if (resolve(main?.file ?? "") !== resolve(directory, "test.db")) throw new Error("Unsafe test database");
  const keys = await import("../access-keys");
  const rest = await import("../s3-rest");
  const accounts = {
    a: { id: "rest-account-a", accountId: "111111111111" },
    b: { id: "rest-account-b", accountId: "222222222222" },
  };
  for (const acct of Object.values(accounts))
    db.prepare(
      `INSERT OR IGNORE INTO accounts (id, account_id, account_name, email, password_hash, created_at)
       VALUES (?, ?, ?, ?, 'unused', ?)`,
    ).run(acct.id, acct.accountId, acct.id, `${acct.id}@test.invalid`, Date.now());
  const credentials = {
    a: keys.createAccessKey(accounts.a.id),
    b: keys.createAccessKey(accounts.b.id),
  };

  /** Build headers + raw request the way the AWS CLI would, then dispatch. */
  async function call(method: string, path: string, opts: CallOptions = {}): Promise<CallResult> {
    const q = path.indexOf("?");
    const rawPath = encodePath(q < 0 ? path : path.slice(0, q));
    const rawQuery = q < 0 ? "" : path.slice(q + 1);
    const body = opts.body === undefined ? null : Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body);
    const now = new Date();
    const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const date = amzDate.slice(0, 8);
    const region = opts.region ?? "ap-southeast-1";
    const headers: Record<string, string> = { host: "s3.rivan.internal:9000" };
    for (const [k, v] of Object.entries(opts.headers ?? {})) headers[k.toLowerCase()] = v;
    if (body) headers["content-length"] = String(body.length);
    const as = opts.as ?? "a";
    if (as !== "anonymous") {
      const cred = credentials[as];
      headers["x-amz-date"] = amzDate;
      headers["x-amz-content-sha256"] ??= opts.unsignedPayload
        ? "UNSIGNED-PAYLOAD"
        : createHash("sha256").update(body ?? Buffer.alloc(0)).digest("hex");
      const signed = Object.keys(headers)
        .filter((h) => h === "host" || h.startsWith("x-amz-") || h === "content-md5" || h === "content-type" || h === "range")
        .sort();
      const pairs = rawQuery
        ? rawQuery.split("&").map((p) => {
            const i = p.indexOf("=");
            const n = decodeURIComponent(i < 0 ? p : p.slice(0, i));
            const v = i < 0 ? "" : decodeURIComponent(p.slice(i + 1));
            return [enc(n), enc(v)];
          })
        : [];
      pairs.sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : 1));
      const canonical = [
        method,
        rawPath,
        pairs.map(([n, v]) => `${n}=${v}`).join("&"),
        signed.map((h) => `${h}:${headers[h].trim()}\n`).join(""),
        signed.join(";"),
        headers["x-amz-content-sha256"],
      ].join("\n");
      const scope = `${date}/${region}/s3/aws4_request`;
      const toSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${createHash("sha256").update(canonical).digest("hex")}`;
      const h = (k: string | Buffer, d: string) => createHmac("sha256", k).update(d).digest();
      const kSign = h(h(h(h(`AWS4${cred.secretAccessKey}`, date), region), "s3"), "aws4_request");
      headers.authorization = `AWS4-HMAC-SHA256 Credential=${cred.accessKeyId}/${scope}, SignedHeaders=${signed.join(";")}, Signature=${createHmac("sha256", kSign).update(toSign).digest("hex")}`;
    }
    if (opts.tamperSignature && headers.authorization)
      headers.authorization = headers.authorization.replace(/Signature=[a-f0-9]+$/, `Signature=${"0".repeat(64)}`);
    const result = await rest.handleS3Rest({
      method,
      rawPath,
      rawQuery,
      headers,
      body: body ? (Readable.toWeb(Readable.from([body])) as ReadableStream<Uint8Array>) : null,
      ip: "203.0.113.10",
      protocol: "http",
    });
    let bytes: Buffer;
    if (result.body === null || result.body === undefined) bytes = Buffer.alloc(0);
    else if (typeof result.body === "string") bytes = Buffer.from(result.body);
    else if (Buffer.isBuffer(result.body)) bytes = result.body;
    else {
      const parts: Buffer[] = [];
      for await (const chunk of result.body as Readable) parts.push(Buffer.from(chunk));
      bytes = Buffer.concat(parts);
    }
    return { status: result.status, headers: result.headers ?? {}, text: bytes.toString("utf8"), body: bytes };
  }

  async function teardown() {
    db.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(directory, { recursive: true, force: true });
  }

  return { db, call, teardown, accounts, credentials, directory };
}

/** Pull the text of the first <Tag>…</Tag> (good enough for assertions). */
export const xmlText = (xml: string, tag: string) => new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`).exec(xml)?.[1];
export const xmlAll = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, "g"))].map((m) => m[1]);
