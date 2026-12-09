import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { getRouteMatcher } from "next/dist/shared/lib/router/utils/route-matcher";
import { getRouteRegex } from "next/dist/shared/lib/router/utils/route-regex";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_BPA, validateBucketName } from "./s3-validation";
import { parsePolicy, policyAllows, isPublicPolicy } from "./s3-policy";
import { presignUrl, signObject, verifyPresign } from "./s3-presign";
import { getAccount } from "./session";
import { checksum } from "./s3-checksum";
import { migrateLifecycle } from "./s3-lifecycle";
import { defaultInput } from "./vpc-plan";
vi.mock("./session", () => ({ getAccount: vi.fn(async () => null) }));
let store: typeof import("./s3-store"),
  storage: typeof import("./s3-storage"),
  http: typeof import("./s3-http"),
  vpc: typeof import("./vpc-store"),
  exports: typeof import("./rds-exports"),
  db: typeof import("./db").db;
let directory: string;
let publicGet: typeof import("../app/s3/[bucket]/[[...key]]/route").GET;
let publicPut: typeof import("../app/s3/[bucket]/[[...key]]/route").PUT;
const account = { id: "s3-account-a", accountId: "123456789012" },
  other = { id: "s3-account-b", accountId: "210987654321" },
  region = "ap-southeast-1";
const savedEnv = {
  DATABASE_PATH: process.env.DATABASE_PATH,
  S3_DATA_DIR: process.env.S3_DATA_DIR,
  S3_MAX_OBJECT_MB: process.env.S3_MAX_OBJECT_MB,
  S3_ACCOUNT_QUOTA_MB: process.env.S3_ACCOUNT_QUOTA_MB,
  RDS_AGENT_URL: process.env.RDS_AGENT_URL,
};
const stream = (...chunks: (string | Uint8Array)[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const chunk of chunks) {
        c.enqueue(typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk);
      }
      c.close();
    },
  });
const bucket = (name = "test-bucket", versioning = false, owner = account) =>
  store.createBucket(owner, { name, region, versioning, blockPublicAccess: { ...DEFAULT_BPA }, tags: [] });
const put = (key = "hello.txt", body = "hello") =>
  store.putObjectFromBuffer(account, "test-bucket", key, body);
const meters = () =>
  db.prepare("SELECT * FROM resources WHERE service = 'S3' AND stopped_at IS NULL").all() as {
    id: string;
    hourly_rate: number;
    type: string;
  }[];
const files = () =>
  readdirSync(storage.storageRoot(), { recursive: true }).filter(
    (f) => typeof f === "string" && /[a-f0-9]{48}(\.tmp)?$/.test(f),
  );
const publicPolicy = (statements: object[] = []) =>
  JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      { Effect: "Allow", Principal: "*", Action: "s3:GetObject", Resource: "arn:rivan:s3:::test-bucket/*" },
      ...statements,
    ],
  });
beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "rivan-s3-"));
  process.env.DATABASE_PATH = join(directory, "test.db");
  process.env.S3_DATA_DIR = join(directory, "bytes");
  ({ db } = await import("./db"));
  const databaseFile = (db.prepare("PRAGMA database_list").all() as { name: string; file: string }[]).find(
    (database) => database.name === "main",
  )?.file;
  // Fail before any mutation if an import ever opens the development database.
  expect(resolve(databaseFile ?? "")).toBe(resolve(directory, "test.db"));
  ({ GET: publicGet, PUT: publicPut } = await import("../app/s3/[bucket]/[[...key]]/route"));
  store = await import("./s3-store");
  storage = await import("./s3-storage");
  http = await import("./s3-http");
  vpc = await import("./vpc-store");
  exports = await import("./rds-exports");
  for (const a of [account, other]) {
    db.prepare(
      `INSERT INTO accounts (id, account_id, account_name, email, password_hash, created_at)
       VALUES (?, ?, ?, ?, 'unused' , ?)`,
    ).run(a.id, a.accountId, a.id, `${a.id}@test.invalid`, Date.now());
  }
});
beforeEach(() => {
  vi.mocked(getAccount).mockResolvedValue(null);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-28T10:00:00Z"));
  process.env.S3_MAX_OBJECT_MB = "100";
  process.env.S3_ACCOUNT_QUOTA_MB = "1024";
  for (const table of [
    "s3_parts",
    "s3_multipart",
    "s3_access_points",
    "s3_account_settings",
    "s3_events",
    "s3_request_metrics",
    "s3_access_logs",
    "s3_batch_jobs",
    "s3_batch_tasks",
    "usage_records",
    "s3_analyzer_archives",
    "s3_objects",
    "s3_buckets",
    "s3_metric_events",
    "s3_export_tasks",
    "vpc_resources",
    "ec2_resources",
    "resources",
    "notifications",
  ]) {
    db.exec(`DELETE FROM ${table}`);
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (savedEnv.RDS_AGENT_URL === undefined) {
    delete process.env.RDS_AGENT_URL;
  } else {
    process.env.RDS_AGENT_URL = savedEnv.RDS_AGENT_URL;
  }
});
afterAll(() => {
  db.close();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  const target = join(directory);
  if (!target.startsWith(join(tmpdir(), "rivan-s3-"))) {
    throw new Error("Unexpected test directory");
  }
  rmSync(target, { recursive: true, force: true });
});
describe("buckets and account isolation", () => {
  it.each(["ab", "ABC", "a..b", "127.0.0.1", "xn--hello", "hello-s3alias", "-abc", "abc-", "a".repeat(64)])(
    "rejects invalid bucket %s",
    (name) => {
      expect(() => validateBucketName(name)).toThrow();
    },
  );
  it("enforces global uniqueness, defaults, regions and ownership", () => {
    bucket();
    expect(() => bucket()).toThrow("You already own");
    expect(() => bucket("test-bucket", false, other)).toThrow("Bucket name already exists");
    expect(store.getBucketView(other, "test-bucket")).toBeNull();
    expect(() =>
      store.createBucket(account, {
        name: "another-bucket",
        region: "invalid",
        versioning: false,
        tags: [],
        blockPublicAccess: DEFAULT_BPA,
      }),
    ).toThrow("region");
    expect(store.getBucketView(account, "test-bucket")).toMatchObject({
      access: "Bucket and objects not public",
      objectCount: 0,
      sizeBytes: 0,
      blockPublicAccess: DEFAULT_BPA,
    });
  });
  it("requires every version and marker removed before deletion", () => {
    bucket("test-bucket", true);
    put();
    store.deleteObjects(account, "test-bucket", { objects: [{ key: "hello.txt" }] });
    expect(() => store.deleteBucket(account, "test-bucket")).toThrow("empty");
    store.updateBucket(account, "test-bucket", { op: "empty" });
    expect(meters()).toHaveLength(0);
    store.deleteBucket(account, "test-bucket");
    expect(store.listBucketViews(account)).toHaveLength(0);
  });
});
describe("versioning", () => {
  it("replaces the null version in unversioned buckets and deletes permanently", () => {
    bucket();
    const first = put();
    put("hello.txt", "new");
    expect(first.versionId).toBeNull();
    expect(store.listObjectVersions(account, "test-bucket", "hello.txt")).toHaveLength(1);
    expect(store.getBucketView(account, "test-bucket")!.sizeBytes).toBe(3);
    store.deleteObjects(account, "test-bucket", { objects: [{ key: "hello.txt" }] });
    expect(store.getObjectView(account, "test-bucket", "hello.txt")).toBeNull();
  });
  it("preserves enabled versions, marks noncurrent, restores by deleting a marker", () => {
    bucket();
    const nullVersion = put();
    store.updateBucket(account, "test-bucket", { op: "versioning", status: "Enabled" });
    const second = put("hello.txt", "second");
    const third = put("hello.txt", "third");
    expect(second.versionId).not.toBe(third.versionId);
    expect(
      db.prepare("SELECT noncurrent_since FROM s3_objects WHERE version_id = ?").get(second.versionId),
    ).toMatchObject({ noncurrent_since: Date.now() });
    const marker = store.deleteObjects(account, "test-bucket", { objects: [{ key: "hello.txt" }] })
      .deleted[0];
    expect(marker.deleteMarker).toBe(true);
    expect(store.getObjectView(account, "test-bucket", "hello.txt")!.deleteMarker).toBe(true);
    store.deleteObjects(account, "test-bucket", {
      objects: [{ key: "hello.txt", versionId: marker.versionId }],
    });
    expect(store.getObjectView(account, "test-bucket", "hello.txt")!.versionId).toBe(third.versionId);
    store.deleteObjects(account, "test-bucket", {
      objects: [
        { key: "hello.txt", versionId: third.versionId },
        { key: "hello.txt", versionId: second.versionId },
      ],
    });
    expect(store.getObjectView(account, "test-bucket", "hello.txt")!.etag).toBe(nullVersion.etag);
  });
  it("suspended writes and markers replace only the null version", () => {
    bucket("test-bucket", true);
    const version = put();
    store.updateBucket(account, "test-bucket", { op: "versioning", status: "Suspended" });
    put("hello.txt", "null1");
    put("hello.txt", "null2");
    expect(store.listObjectVersions(account, "test-bucket", "hello.txt")).toHaveLength(2);
    const marker = store.deleteObjects(account, "test-bucket", { objects: [{ key: "hello.txt" }] })
      .deleted[0];
    expect(marker).toMatchObject({ versionId: null, deleteMarker: true });
    store.deleteObjects(account, "test-bucket", { objects: [{ key: "hello.txt", versionId: null }] });
    expect(store.getObjectView(account, "test-bucket", "hello.txt")!.versionId).toBe(version.versionId);
    store.updateBucket(account, "test-bucket", { op: "versioning", status: "Enabled" });
    expect(store.getBucketView(account, "test-bucket")!.versioning).toBe("Enabled");
  });
  it("never suspends an unversioned bucket directly", () => {
    bucket();
    expect(() =>
      store.updateBucket(account, "test-bucket", { op: "versioning", status: "Suspended" }),
    ).toThrow("Enable");
  });
});
describe("real streamed bytes, limits and safe paths", () => {
  it("streams chunks with MD5 and stores traversal keys only as data", async () => {
    bucket();
    const o = await store.putObjectStream(account, "test-bucket", "../../etc/passwd", stream("one", "two"), {
      metadata: { purpose: "test" },
    });
    expect(o.etag).toBe(`"${createHash("md5").update("onetwo").digest("hex")}"`);
    const row = store.rawObject("test-bucket", o.key)!;
    expect(row.file_id).toMatch(/^[a-f0-9]{48}$/);
    expect(await storedText(row)).toBe("onetwo");
    expect(storage.filePath(row.file_id!)).toContain(join(directory, "bytes"));
    expect(() => storage.filePath("../../bad")).toThrow();
  });
  it("cleans partial files on size and quota aborts", async () => {
    bucket();
    const before = files().length;
    process.env.S3_MAX_OBJECT_MB = String(8 / 1024 ** 2);
    await expect(
      store.putObjectStream(account, "test-bucket", "big", stream("1234", "56789")),
    ).rejects.toMatchObject({
      status: 413,
    });
    expect(files()).toHaveLength(before);
    process.env.S3_MAX_OBJECT_MB = "100";
    process.env.S3_ACCOUNT_QUOTA_MB = String(5 / 1024 ** 2);
    await expect(
      store.putObjectStream(account, "test-bucket", "big", stream("123", "456")),
    ).rejects.toMatchObject({
      status: 413,
    });
    expect(files()).toHaveLength(before);
    expect(store.getBucketView(account, "test-bucket")!.sizeBytes).toBe(0);
  });
  it("cleans interrupted streams without creating object rows", async () => {
    bucket();
    const before = files().length;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        c.error(new Error("connection lost"));
      },
    });
    await expect(store.putObjectStream(account, "test-bucket", "bad", body)).rejects.toThrow(
      "connection lost",
    );
    expect(files()).toHaveLength(before);
  });
  it("quota counts all versions, but allows replacing a null version at quota", async () => {
    bucket();
    process.env.S3_ACCOUNT_QUOTA_MB = String(5 / 1024 ** 2);
    put("hello.txt", "12345");
    await store.putObjectStream(account, "test-bucket", "hello.txt", stream("54321"));
    store.updateBucket(account, "test-bucket", { op: "versioning", status: "Enabled" });
    await expect(
      store.putObjectStream(account, "test-bucket", "hello.txt", stream("x")),
    ).rejects.toMatchObject({
      status: 413,
    });
    expect(store.getBucketView(account, "test-bucket")!.sizeBytes).toBe(5);
  });
  it("rechecks quota at commit for concurrent streams", async () => {
    bucket();
    process.env.S3_ACCOUNT_QUOTA_MB = String(5 / 1024 ** 2);
    const results = await Promise.allSettled([
      store.putObjectStream(account, "test-bucket", "a", stream("1234")),
      store.putObjectStream(account, "test-bucket", "b", stream("1234")),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(store.getBucketView(account, "test-bucket")!.sizeBytes).toBe(4);
  });
  it("validates UTF-8 key byte limits, metadata, tags, classes and empty folders", async () => {
    bucket();
    expect(() => put("😀".repeat(257))).toThrow("1024");
    expect(() => put("bad\0key")).toThrow();
    expect(() =>
      store.putObjectFromBuffer(account, "test-bucket", "a", "a", { metadata: { bad: "line\r\nbreak" } }),
    ).toThrow("Metadata");
    const folder = await store.putObjectStream(account, "test-bucket", "folder/", null);
    expect(folder.sizeBytes).toBe(0);
    await expect(
      store.putObjectStream(account, "test-bucket", "a", stream("a"), {
        storageClass: "INVALID" as "STANDARD",
      }),
    ).rejects.toThrow("STANDARD");
    await expect(
      store.objectOperation(account, "test-bucket", {
        op: "tags",
        key: "folder/",
        tags: Array.from({ length: 11 }, (_, i) => ({ key: String(i), value: "" })),
      }),
    ).rejects.toThrow("10 tags");
  });
  it("copies independent bytes between owned buckets and changes class without copying", async () => {
    bucket();
    bucket("target-bucket");
    put();
    const source = store.rawObject("test-bucket", "hello.txt")!;
    const copied = await store.objectOperation(account, "test-bucket", {
      op: "copy",
      key: "hello.txt",
      targetBucket: "target-bucket",
      targetKey: "copy.txt",
    });
    expect(copied.etag).toBe(source.etag);
    expect(store.rawObject("target-bucket", "copy.txt")!.file_id).not.toBe(source.file_id);
    await store.objectOperation(account, "test-bucket", {
      op: "storage-class",
      key: "hello.txt",
      storageClass: "GLACIER_IR",
    });
    expect(store.rawObject("test-bucket", "hello.txt")!.file_id).not.toBe(source.file_id);
    expect(meters().some((m) => m.type.includes("Glacier"))).toBe(true);
    await expect(
      store.objectOperation(other, "test-bucket", {
        op: "copy",
        key: "hello.txt",
        targetBucket: "target-bucket",
        targetKey: "copy",
      }),
    ).rejects.toMatchObject({ status: 403 });
  });
});
describe("listing, historical metrics and meters", () => {
  it("lists delimiter folders, literal prefixes and pagination without duplicate versions", () => {
    bucket("test-bucket", true);
    for (const key of ["a", "dir/a", "dir/b", "e", "p%_a"]) {
      put(key);
    }
    put("a", "new");
    const p1 = store.listObjects(account, "test-bucket", { limit: 2 });
    expect(p1.objects.map((o) => o.key)).toEqual(["a"]);
    expect(p1.folders).toEqual([{ prefix: "dir/", name: "dir" }]);
    const p2 = store.listObjects(account, "test-bucket", { limit: 2, token: p1.nextToken });
    expect(p2.objects.map((o) => o.key)).toEqual(["e", "p%_a"]);
    expect(p2.nextToken).toBeNull();
    expect(store.listObjects(account, "test-bucket", { prefix: "dir/" }).objects).toHaveLength(2);
    expect(store.listObjects(account, "test-bucket", { prefix: "p%_" }).objects.map((o) => o.key)).toEqual([
      "p%_a",
    ]);
    expect(
      store.listObjects(account, "test-bucket", { versions: true }).objects.filter((o) => o.key === "a"),
    ).toHaveLength(2);
    expect(() => store.listObjects(account, "test-bucket", { prefix: "other", token: p1.nextToken })).toThrow(
      "token",
    );
  });
  it("closes and reopens unique meters as stored bytes change, none at zero", () => {
    bucket();
    put();
    const first = meters()[0];
    expect(first.hourly_rate).toBeGreaterThan(0);
    vi.advanceTimersByTime(60_000);
    put("hello.txt", "larger");
    expect(meters()).toHaveLength(1);
    expect(meters()[0].id).not.toBe(first.id);
    expect(db.prepare("SELECT stopped_at FROM resources WHERE id = ?").get(first.id)).toMatchObject({
      stopped_at: Date.now(),
    });
    store.deleteObjects(account, "test-bucket", { objects: [{ key: "hello.txt" }] });
    expect(meters()).toHaveLength(0);
    put("folder/", "");
    expect(meters()).toHaveLength(0);
  });
  it("coalesces changes younger than 60 seconds and still closes an empty class", () => {
    bucket();
    put();
    const first = meters()[0];
    vi.advanceTimersByTime(59_999);
    put("hello.txt", "larger body");
    expect(meters()).toHaveLength(1);
    expect(meters()[0].id).toBe(first.id);
    expect(meters()[0].hourly_rate).toBeGreaterThan(first.hourly_rate);
    expect(db.prepare("SELECT COUNT(*) AS n FROM resources WHERE service = 'S3'").get()).toMatchObject({
      n: 1,
    });
    store.deleteObjects(account, "test-bucket", { objects: [{ key: "hello.txt" }] });
    expect(meters()).toHaveLength(0);
    expect(db.prepare("SELECT stopped_at FROM resources WHERE id = ?").get(first.id)).toMatchObject({
      stopped_at: Date.now(),
    });
  });
  it("retains past byte and object counts after permanent deletion", () => {
    bucket();
    put();
    vi.advanceTimersByTime(86400_000);
    store.deleteObjects(account, "test-bucket", { objects: [{ key: "hello.txt" }] });
    const points = store.s3Metrics(account).buckets[0].points;
    expect(points).toHaveLength(14);
    expect(points.at(-2)).toMatchObject({ bytes: 5, objects: 1 });
    expect(points.at(-1)).toMatchObject({ bytes: 0, objects: 0 });
  });
});
describe("policy validation, explicit denies, IP and BPA", () => {
  it("evaluates public grants, root principals, explicit deny and IPv4/IPv6 conditions", () => {
    const p = parsePolicy(publicPolicy(), "test-bucket");
    expect(isPublicPolicy(p)).toBe(true);
    const allowed = (policy = p, ip = "192.168.1.1", restrict = false) =>
      policyAllows(policy, "s3:GetObject", "test-bucket", "hello.txt", ip, restrict);
    expect(allowed()).toBe(true);
    expect(allowed(p, "192.168.1.1", true)).toBe(false);
    const deny = parsePolicy(
      publicPolicy([
        { Effect: "Deny", Principal: "*", Action: "s3:*", Resource: "arn:rivan:s3:::test-bucket/*" },
      ]),
      "test-bucket",
    );
    expect(allowed(deny)).toBe(false);
    const ip = parsePolicy(
      JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: "*",
            Action: "s3:GetObject",
            Resource: "arn:rivan:s3:::test-bucket/*",
            Condition: {
              IpAddress: { "aws:SourceIp": ["192.168.0.0/16", "2001:db8::/32"] },
              NotIpAddress: { "aws:SourceIp": "192.168.2.0/24" },
            },
          },
        ],
      }),
      "test-bucket",
    );
    expect(isPublicPolicy(ip)).toBe(false);
    expect(allowed(ip)).toBe(true);
    expect(allowed(ip, "192.168.2.3")).toBe(false);
    expect(allowed(ip, "10.1.1.1")).toBe(false);
    expect(allowed(ip, "2001:db8::1")).toBe(true);
    const principal = parsePolicy(
      JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { AWS: `arn:rivan:iam::${other.accountId}:root` },
            Action: "s3:GetObject",
            Resource: "arn:rivan:s3:::test-bucket/*",
          },
        ],
      }),
      "test-bucket",
    );
    expect(
      policyAllows(principal, "s3:GetObject", "test-bucket", "hello", "local", false, other.accountId),
    ).toBe(true);
    expect(policyAllows(principal, "s3:GetObject", "test-bucket", "hello", "local", false)).toBe(false);
  });
  it.each([
    ["IpAddress", "0.0.0.0/0", true],
    ["IpAddress", "10.0.0.0/7", true],
    ["IpAddress", "::/0", true],
    ["IpAddress", "2001:db8::/31", true],
    ["NotIpAddress", "203.0.113.0/24", true],
    ["IpAddress", "10.0.0.0/8", false],
    ["IpAddress", "203.0.113.0/24", false],
    ["IpAddress", "2001:db8::/32", false],
    ["IpAddress", ["203.0.113.0/24", "0.0.0.0/0"], true],
  ] as const)("classifies %s %s for BPA and the Access label", (op, cidrs, publicGrant) => {
    bucket();
    const policy = JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: "*",
          Action: "s3:GetObject",
          Resource: "arn:rivan:s3:::test-bucket/*",
          Condition: { [op]: { "aws:SourceIp": cidrs } },
        },
      ],
    });
    store.updateBucket(account, "test-bucket", {
      op: "block-public-access",
      settings: { ...DEFAULT_BPA, restrictPublicBuckets: false },
    });
    if (publicGrant) {
      expect(() => store.updateBucket(account, "test-bucket", { op: "policy", policy })).toThrow(
        "blockPublicPolicy",
      );
      expect(store.getBucketView(account, "test-bucket")!.policy).toBeNull();
      store.updateBucket(account, "test-bucket", {
        op: "block-public-access",
        settings: { ...DEFAULT_BPA, blockPublicPolicy: false, restrictPublicBuckets: false },
      });
    }
    store.updateBucket(account, "test-bucket", { op: "policy", policy });
    expect(store.getBucketView(account, "test-bucket")!.access).toBe(
      publicGrant ? "Public" : "Objects can be public",
    );
  });
  it.each([
    ["Action", { Action: "s3:Unsupported" }],
    ["Resource", { Resource: "arn:rivan:s3:::other-bucket/*" }],
    ["Condition", { Condition: { StringEquals: { "aws:UnknownKey": "10.0.0.0/8" } } }],
    ["Condition", { Condition: { IpAddress: { "aws:SourceIp": "10.0.0.0/999" } } }],
    ["Principal", { Principal: { AWS: "arn:rivan:iam::bad:root" } }],
  ])("gives precise statement errors for %s", (field, overrides) => {
    const text = JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: "*",
          Action: "s3:GetObject",
          Resource: "arn:rivan:s3:::test-bucket/*",
          ...overrides,
        },
      ],
    });
    expect(() => parsePolicy(text, "test-bucket")).toThrow(`Statement[0].${field}`);
  });
  it("rejects policies above 20 KB and public saves when blockPublicPolicy is on", () => {
    expect(() => parsePolicy(" ".repeat(20481), "test-bucket")).toThrow("20 KB");
    bucket();
    expect(() =>
      store.updateBucket(account, "test-bucket", { op: "policy", policy: publicPolicy() }),
    ).toThrow("blockPublicPolicy");
    store.updateBucket(account, "test-bucket", {
      op: "block-public-access",
      settings: { ...DEFAULT_BPA, blockPublicPolicy: false, restrictPublicBuckets: false },
    });
    store.updateBucket(account, "test-bucket", { op: "policy", policy: publicPolicy() });
    expect(store.getBucketView(account, "test-bucket")!.access).toBe("Public");
    store.updateBucket(account, "test-bucket", { op: "block-public-access", settings: DEFAULT_BPA });
    expect(store.getBucketView(account, "test-bucket")!.access).toBe("Bucket and objects not public");
  });
});
describe("presigned URLs", () => {
  it("signs method/key/version/expiry, verifies timing-safe, rejects expiry and tampering", () => {
    const exp = Date.now() + 60_000,
      sig = signObject("GET", "test-bucket", "hello.txt", undefined, exp);
    expect(verifyPresign("GET", "test-bucket", "hello.txt", undefined, String(exp), sig)).toBe(true);
    for (const [method, key, version] of [
      ["PUT", "hello.txt", undefined],
      ["GET", "other", undefined],
      ["GET", "hello.txt", null],
    ] as const) {
      expect(verifyPresign(method, "test-bucket", key, version, String(exp), sig)).toBe(false);
    }
    expect(verifyPresign("GET", "test-bucket", "hello.txt", undefined, String(exp), sig, exp)).toBe(false);
    expect(verifyPresign("GET", "test-bucket", "hello.txt", undefined, String(exp), "invalid")).toBe(false);
    const result = presignUrl(
      new Request("http://localhost:3300/api/s3/presign", {
        headers: { "x-forwarded-host": "lab.local:8080", "x-forwarded-proto": "https" },
      }),
      { bucket: "test-bucket", key: "space name.txt", method: "GET", expiresInSeconds: 60 },
    );
    expect(result.url).toMatch(/^https:\/\/lab.local:8080\/s3\/test-bucket\/space%20name.txt/);
    expect(() =>
      presignUrl(new Request("http://localhost"), {
        bucket: "test-bucket",
        key: "a",
        method: "PUT",
        expiresInSeconds: 59,
      }),
    ).toThrow("60 seconds");
  });
});
describe("lazy lifecycle settlement", () => {
  const rule = {
    id: "expire",
    enabled: true,
    prefix: "",
    expirationDays: null,
    transitionToIaDays: null,
    noncurrentExpirationDays: null,
  };
  it("transitions current objects and expires unversioned bytes", () => {
    bucket();
    put("hello.txt", "x".repeat(128 * 1024));
    store.updateBucket(account, "test-bucket", {
      op: "lifecycle",
      rules: [migrateLifecycle({ ...rule, transitionToIaDays: 30, expirationDays: 60 })],
    });
    vi.advanceTimersByTime(30 * 86400_000);
    expect(store.getObjectView(account, "test-bucket", "hello.txt")!.storageClass).toBe("STANDARD_IA");
    expect(meters()[0].type).toContain("Standard-IA");
    vi.advanceTimersByTime(30 * 86400_000);
    expect(store.getObjectView(account, "test-bucket", "hello.txt")).toBeNull();
    expect(meters()).toHaveLength(0);
  });
  it("creates versioned markers and deletes noncurrent versions by noncurrent_since", () => {
    bucket("test-bucket", true);
    put();
    store.updateBucket(account, "test-bucket", {
      op: "lifecycle",
      rules: [migrateLifecycle({ ...rule, expirationDays: 1, noncurrentExpirationDays: 1 })],
    });
    vi.advanceTimersByTime(86400_000);
    expect(store.getObjectView(account, "test-bucket", "hello.txt")!.deleteMarker).toBe(true);
    expect(store.getBucketView(account, "test-bucket")!.sizeBytes).toBe(5);
    vi.advanceTimersByTime(86400_000);
    expect(store.listObjectVersions(account, "test-bucket", "hello.txt")).toHaveLength(1);
    expect(store.getBucketView(account, "test-bucket")!.sizeBytes).toBe(0);
  });
  it("validates unique IDs, nonnegative days, actions and 50-rule limit", () => {
    bucket();
    for (const rules of [
      [rule],
      [{ ...rule, expirationDays: -1 }],
      [
        { ...rule, expirationDays: 1 },
        { ...rule, expirationDays: 2 },
      ],
      Array.from({ length: 51 }, (_, i) => ({ ...rule, id: String(i), expirationDays: 1 })),
    ]) {
      expect(() =>
        store.updateBucket(account, "test-bucket", { op: "lifecycle", rules: rules.map(migrateLifecycle) }),
      ).toThrow();
    }
  });
});
describe("public and website response security", () => {
  it.each(["../../etc/passwd", "a/./b", "a/../b", ".", "..", "a/./%2E", "space /./üñ%20", "%2E", "100%"])(
    "round-trips %s through URL parsing, Next catch-all decoding and signed GET/PUT",
    async (key) => {
      bucket();
      const object = put(key, `body:${key}`);
      const match = getRouteMatcher(getRouteRegex("/s3/[bucket]/[[...key]]"));
      const context = (url: string) => {
        const params = match(new URL(url).pathname);
        expect(params).not.toBe(false);
        return { params: Promise.resolve(params as { bucket: string; key: string[] }) };
      };
      store.updateBucket(account, "test-bucket", {
        op: "block-public-access",
        settings: { ...DEFAULT_BPA, blockPublicPolicy: false, restrictPublicBuckets: false },
      });
      store.updateBucket(account, "test-bucket", { op: "policy", policy: publicPolicy() });
      const unsigned = new Request(new URL(object.url, "http://localhost"));
      const response = await publicGet(unsigned, context(unsigned.url));
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(`body:${key}`);
      store.updateBucket(account, "test-bucket", { op: "block-public-access", settings: DEFAULT_BPA });
      const signed = presignUrl(new Request("http://localhost"), {
        bucket: "test-bucket",
        key,
        method: "GET",
        expiresInSeconds: 60,
      });
      const download = await publicGet(new Request(signed.url), context(signed.url));
      expect(download.status).toBe(200);
      expect(await download.text()).toBe(`body:${key}`);
      const upload = presignUrl(new Request("http://localhost"), {
        bucket: "test-bucket",
        key,
        method: "PUT",
        expiresInSeconds: 60,
      });
      expect(
        (await publicPut(new Request(upload.url, { method: "PUT", body: "updated" }), context(upload.url)))
          .status,
      ).toBe(200);
      expect(store.getObjectView(account, "test-bucket", key)!.sizeBytes).toBe(7);
    },
  );
  it("redirects readable website directory indexes, preserving path encoding", async () => {
    bucket();
    put("site name/index.html", "directory index");
    store.updateBucket(account, "test-bucket", {
      op: "website",
      website: { mode: "host", routingRules: [], indexDocument: "index.html", errorDocument: null },
    });
    store.updateBucket(account, "test-bucket", {
      op: "block-public-access",
      settings: { ...DEFAULT_BPA, blockPublicPolicy: false, restrictPublicBuckets: false },
    });
    const policy = JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: "*",
          Action: "s3:GetObject",
          Resource: "arn:rivan:s3:::test-bucket/site name/index.html",
        },
      ],
    });
    store.updateBucket(account, "test-bucket", { op: "policy", policy });
    const request = new Request("http://localhost/s3-website/test-bucket/site%20name?source=test");
    const redirect = await http.publicS3(request, "test-bucket", ["site name"], true);
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("location")).toBe("/s3-website/test-bucket/site%20name/?source=test");
    const index = await http.publicS3(
      new Request(new URL(redirect.headers.get("location")!, request.url)),
      "test-bucket",
      ["site name"],
      true,
    );
    expect(index.status).toBe(200);
    expect(await index.text()).toBe("directory index");
    store.updateBucket(account, "test-bucket", { op: "block-public-access", settings: DEFAULT_BPA });
    expect((await http.publicS3(request, "test-bucket", ["site name"], true)).status).toBe(403);
    store.updateBucket(account, "test-bucket", {
      op: "block-public-access",
      settings: { ...DEFAULT_BPA, blockPublicPolicy: false, restrictPublicBuckets: false },
    });
    put("site name", "exact object");
    expect((await http.publicS3(request, "test-bucket", ["site name"], true)).status).toBe(403);
  });
  it("rejects malformed extra URL encoding as a client error", async () => {
    bucket();
    const response = await http.publicS3(
      new Request("http://localhost/s3/test-bucket/%25?keyEncoding=uri"),
      "test-bucket",
      ["%"],
    );
    expect(response.status).toBe(400);
  });
  it("serves ranges, conditional GET, HEAD and safe download disposition", async () => {
    bucket();
    put("hello.txt", "0123456789");
    const row = store.rawObject("test-bucket", "hello.txt")!;
    const response = http.objectResponse(
      new Request("http://localhost/download", { headers: { range: "bytes=2-5" } }),
      row,
      true,
    );
    expect(response.status).toBe(206);
    expect(await response.text()).toBe("2345");
    expect(response.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(response.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(response.headers.get("content-security-policy")).toBe(
      "sandbox allow-scripts allow-forms allow-popups allow-downloads",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-rivan-object-size")).toBe("10");
    const head = http.objectResponse(new Request("http://localhost", { method: "HEAD" }), row);
    expect(head.headers.get("content-length")).toBe("10");
    expect(await head.text()).toBe("");
    expect(
      http.objectResponse(new Request("http://localhost", { headers: { "if-none-match": row.etag } }), row)
        .status,
    ).toBe(304);
    expect(
      http.objectResponse(new Request("http://localhost", { headers: { range: "bytes=100-" } }), row).status,
    ).toBe(416);
    const suffix = http.objectResponse(
      new Request("http://localhost", { headers: { range: "bytes=-2" } }),
      row,
    );
    expect(await suffix.text()).toBe("89");
  });
  it("denies anonymous access by default, supports GET/PUT presigns, and renders public website errors safely", async () => {
    bucket();
    put("index.html", "<script>alert(1)</script>");
    expect(
      (
        await http.publicS3(new Request("http://localhost/s3/test-bucket/index.html"), "test-bucket", [
          "index.html",
        ])
      ).status,
    ).toBe(403);
    const p = presignUrl(new Request("http://localhost"), {
      bucket: "test-bucket",
      key: "index.html",
      method: "GET",
      expiresInSeconds: 60,
    });
    const signed = await http.publicS3(new Request(p.url), "test-bucket", ["index.html"]);
    expect(signed.status).toBe(200);
    expect(await signed.text()).toContain("<script>");
    expect(signed.headers.get("content-security-policy")).not.toContain("allow-same-origin");
    const upload = presignUrl(new Request("http://localhost"), {
      bucket: "test-bucket",
      key: "presigned.txt",
      method: "PUT",
      expiresInSeconds: 60,
    });
    expect(
      (
        await http.publicS3(new Request(upload.url, { method: "PUT", body: "signed body" }), "test-bucket", [
          "presigned.txt",
        ])
      ).status,
    ).toBe(200);
    store.updateBucket(account, "test-bucket", {
      op: "block-public-access",
      settings: { ...DEFAULT_BPA, blockPublicPolicy: false, restrictPublicBuckets: false },
    });
    store.updateBucket(account, "test-bucket", { op: "policy", policy: publicPolicy() });
    store.updateBucket(account, "test-bucket", {
      op: "website",
      website: { mode: "host", routingRules: [], indexDocument: "index.html", errorDocument: "error.html" },
    });
    put("error.html", "Missing");
    const index = await http.publicS3(
      new Request("http://localhost/s3-website/test-bucket/"),
      "test-bucket",
      [],
      true,
    );
    expect(index.status).toBe(200);
    await index.text();
    const missing = await http.publicS3(
      new Request("http://localhost/s3-website/test-bucket/missing"),
      "test-bucket",
      ["missing"],
      true,
    );
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("Missing");
    expect(missing.headers.get("x-content-type-options")).toBe("nosniff");
    // Sandboxed website pages (opaque origin) must still load their own CSS and images.
    expect(missing.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(index.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    store.updateBucket(account, "test-bucket", { op: "block-public-access", settings: DEFAULT_BPA });
    expect(
      (await http.publicS3(new Request("http://localhost/s3-website/test-bucket/"), "test-bucket", [], true))
        .status,
    ).toBe(403);
  });
});
describe("VPC and RDS integrations", () => {
  it("fails interrupted real exports after the agent timeout and margin, once", () => {
    const task = {
      id: "interrupted",
      snapshotId: "snapshot-real",
      snapshotName: "real-backup",
      sourceEngine: "postgres",
      bucket: "test-bucket",
      prefix: "",
      status: "IN_PROGRESS",
      message: "Streaming",
      objectKeys: [],
      sizeBytes: 0,
      createdAt: Date.now(),
      completedAt: null,
      simulated: false,
      dbName: "lab",
      engineVersion: "17",
    };
    db.prepare("INSERT INTO s3_export_tasks (account_id, region, id, data) VALUES (?, ?, ?, ?)").run(
      account.id,
      region,
      task.id,
      JSON.stringify(task),
    );
    vi.advanceTimersByTime(15 * 60_000 - 1);
    expect(exports.listExportTasks(account, region)[0].status).toBe("IN_PROGRESS");
    vi.advanceTimersByTime(1);
    expect(exports.listExportTasks(account, region)[0]).toMatchObject({
      status: "FAILED",
      message: "Export interrupted; start a new export.",
      completedAt: Date.now(),
    });
    const notifications = db.prepare("SELECT COUNT(*) AS n FROM notifications").get();
    exports.listExportTasks(account, region);
    expect(db.prepare("SELECT COUNT(*) AS n FROM notifications").get()).toEqual(notifications);
  });
  it("writes an honest flow log using instance IPs and group ports and keeps rivan-logs", async () => {
    bucket();
    const { vpcId } = vpc.createVpc(account, region, {
      ...defaultInput(region),
      mode: "vpc-only",
      name: "lab",
    });
    db.prepare(
      `INSERT INTO vpc_resources (id, account_id, region, type, name, vpc_id, state, data, created_at)
       VALUES ('sg-test', ?, ?, 'sg' , 'web' , ?, 'available' , ?, ?)`,
    ).run(
      account.id,
      region,
      vpcId,
      JSON.stringify({ inbound: [{ port: "443", protocol: "TCP" }] }),
      Date.now(),
    );
    db.prepare(
      `INSERT INTO ec2_resources (id, account_id, region, type, name, vpc_id, state, data, created_at)
       VALUES ('i-test', ?, ?, 'instance' , 'web' , ?, 'running' , ?, ?)`,
    ).run(
      account.id,
      region,
      vpcId,
      JSON.stringify({ privateIp: "10.0.1.5", securityGroupIds: ["sg-test"] }),
      Date.now(),
    );
    const flowLog = {
      name: "sample",
      trafficType: "ALL" as const,
      destinationType: "s3" as const,
      destinationName: "test-bucket",
      interval: 60 as const,
    };
    vpc.updateVpc(account.id, vpcId, { op: "create-flow-log", flowLog });
    const object = db
      .prepare("SELECT * FROM s3_objects WHERE bucket = 'test-bucket'")
      .get() as import("./s3-store").ObjectRow;
    expect(object.key).toMatch(/^AWSLogs\/123456789012\/vpcflowlogs\/ap-southeast-1\/2026\/11\/28\//);
    const body = await storedText(object);
    expect(body).toContain("Lab-generated");
    expect(body).toContain("10.0.1.5 10.0.1.5 49152 443 6");
    vpc.updateVpc(account.id, vpcId, {
      op: "create-flow-log",
      flowLog: { ...flowLog, destinationType: "rivan-logs", destinationName: "logs" },
    });
    try {
      vpc.updateVpc(account.id, vpcId, {
        op: "create-flow-log",
        flowLog: { ...flowLog, destinationName: "not-owned" },
      });
      throw new Error("Expected an input error");
    } catch (e) {
      expect(e).toMatchObject({
        errors: { destinationName: "Choose an existing S3 bucket owned by this account." },
      });
    }
  });
  it("exports simulated snapshot summaries with real status transitions and S3 bytes", async () => {
    bucket();
    db.prepare(
      `INSERT INTO vpc_resources (id, account_id, region, type, name, state, data, created_at)
       VALUES ('snapshot-test', ?, ?, 'rds-snapshot' , 'lab-backup' , 'available' , ?, ?)`,
    ).run(
      account.id,
      region,
      JSON.stringify({ engine: "mysql", engineVersion: "8.4", dbName: "lab", simulated: true }),
      Date.now(),
    );
    await exports.createExportTask(account, region, {
      name: "export-test",
      snapshotId: "snapshot-test",
      bucket: "test-bucket",
      prefix: "backups",
    });
    expect(exports.listExportTasks(account, region)[0].status).toBe("STARTING");
    vi.advanceTimersByTime(1000);
    expect(exports.listExportTasks(account, region)[0].status).toBe("IN_PROGRESS");
    vi.advanceTimersByTime(2000);
    const result = exports.listExportTasks(account, region)[0];
    expect(result.status).toBe("COMPLETE");
    expect(result.message).toContain("no SQL data exists");
    expect(result.objectKeys).toHaveLength(2);
    expect(result.sizeBytes).toBeGreaterThan(0);
    const row = store.rawObject("test-bucket", "backups/export-test/export_info.json")!;
    expect(JSON.parse(await storedText(row))).toMatchObject({
      simulated: true,
      format: "configuration-summary-json",
    });
    expect(exports.listExportTasks(other, region)).toEqual([]);
    expect(exports.listExportTasks(account, "us-east-1")).toEqual([]);
  });
  it("streams real snapshot gzip bytes from the authenticated agent and reports unavailable dumps as FAILED", async () => {
    bucket();
    db.prepare(
      `INSERT INTO vpc_resources (id, account_id, region, type, name, state, data, created_at)
       VALUES ('snapshot-real', ?, ?, 'rds-snapshot' , 'real-backup' , 'available' , ?, ?)`,
    ).run(
      account.id,
      region,
      JSON.stringify({ engine: "postgres", engineVersion: "17", dbName: "lab", simulated: false }),
      Date.now(),
    );
    process.env.RDS_AGENT_URL = "http://agent.test:4100";
    const dump = gzipSync("CREATE DATABASE lab;\n");
    const fetchMock = vi.fn(
      async () => new Response(dump, { headers: { "Content-Type": "application/gzip" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await exports.createExportTask(account, region, {
      name: "real-export",
      snapshotId: "snapshot-real",
      bucket: "test-bucket",
      prefix: "real",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://agent.test:4100/snapshots/snapshot-real",
      expect.objectContaining({ headers: { Authorization: expect.stringMatching(/^Bearer /) } }),
    );
    const row = store.rawObject("test-bucket", "real/real-export/lab.sql.gz")!;
    expect(Buffer.from(await storedBytes(row))).toEqual(dump);
    vi.advanceTimersByTime(3000);
    expect(exports.listExportTasks(account, region)[0]).toMatchObject({
      status: "COMPLETE",
      objectKeys: ["real/real-export/lab.sql.gz", "real/real-export/export_info.json"],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("unavailable", { status: 404 })),
    );
    await exports.createExportTask(account, region, {
      name: "failed-export",
      snapshotId: "snapshot-real",
      bucket: "test-bucket",
      prefix: "",
    });
    expect(exports.listExportTasks(account, region)[0]).toMatchObject({
      status: "FAILED",
      message: "Snapshot dump unavailable (RDS agent HTTP 404).",
    });
  });
});

async function storedBytes(row: import("./s3-store").ObjectRow) {
  const chunks: Buffer[] = [];
  for await (const chunk of storage.readFileStream(row.file_id!, undefined, undefined, !!row.encrypted))
    chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function storedText(row: import("./s3-store").ObjectRow) {
  return (await storedBytes(row)).toString();
}
const sharedPolicy = (actions: string[] = ["s3:GetObject", "s3:GetObjectVersion", "s3:ListBucket"]) =>
  JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Principal: { AWS: other.accountId },
        Action: actions,
        Resource: ["arn:rivan:s3:::test-bucket", "arn:rivan:s3:::test-bucket/*"],
      },
    ],
  });
const signedIn = (a = account) =>
  vi.mocked(getAccount).mockResolvedValue({
    ...a,
    accountName: a.id,
    email: `${a.id}@test.invalid`,
    region,
    createdAt: Date.now(),
  });
describe("F4 encryption, checksums and metadata", () => {
  it("encrypts disk bytes, seeks CTR beyond block boundaries and reads legacy plaintext", async () => {
    bucket();
    const plain = "0123456789".repeat(100);
    put("range.txt", plain);
    let row = store.rawObject("test-bucket", "range.txt")!;
    expect(row.encrypted).toBe(1);
    expect(readFileSync(storage.filePath(row.file_id!))).not.toEqual(Buffer.from(plain));
    for (const [start, end] of [
      [1, 17],
      [16, 33],
      [31, 80],
      [999, 999],
    ]) {
      const response = http.objectResponse(
        new Request("http://localhost", { headers: { range: `bytes=${start}-${end}` } }),
        row,
      );
      expect(await response.text()).toBe(plain.slice(start, end + 1));
    }
    writeFileSync(storage.filePath(row.file_id!), plain);
    db.prepare("UPDATE s3_objects SET encrypted = 0, details = '{}' WHERE id = ?").run(row.id);
    row = store.rawObject("test-bucket", "range.txt")!;
    expect(await http.objectResponse(new Request("http://localhost"), row).text()).toBe(plain);
    expect(store.objectView(row).encryption.type).toBe("SSE-S3");
  });
  it.each([
    ["CRC32", "y/Q5Jg=="],
    ["CRC32C", "4waSgw=="],
    ["CRC64NVME", "rosUhgp5mIg="],
    ["SHA1", createHash("sha1").update("123456789").digest("base64")],
    ["SHA256", createHash("sha256").update("123456789").digest("base64")],
  ] as const)("computes known %s vectors and verifies streamed values", async (algorithm, expected) => {
    bucket();
    expect(checksum(algorithm, Buffer.from("123456789"))).toBe(expected);
    const object = await store.putObjectStream(account, "test-bucket", "checksum", stream("123", "456789"), {
      checksumAlgorithm: algorithm,
      expectedChecksum: expected,
    });
    expect(object.checksum).toEqual({ algorithm, value: expected, type: "FULL_OBJECT" });
    await expect(
      store.putObjectStream(account, "test-bucket", "bad", stream("wrong"), {
        checksumAlgorithm: algorithm,
        expectedChecksum: expected,
      }),
    ).rejects.toThrow("BadDigest");
    expect(store.rawObject("test-bucket", "bad")).toBeNull();
  });
  it("persists system metadata and encryption edits as new versions and enforces conditional writes", async () => {
    bucket("test-bucket", true);
    const first = put();
    const edited = await store.objectOperation(account, "test-bucket", {
      op: "metadata",
      key: "hello.txt",
      metadata: { author: "lab" },
      systemMetadata: { "cache-control": "max-age=10", "content-language": "en" },
    });
    expect(edited.versionId).not.toBe(first.versionId);
    const encryption = await store.objectOperation(account, "test-bucket", {
      op: "encryption",
      key: "hello.txt",
      encryption: { type: "DSSE-KMS", kmsKeyArn: null, bucketKey: true },
    });
    expect(encryption.encryption.kmsKeyArn).toContain("alias/aws/s3");
    const response = http.objectResponse(
      new Request("http://localhost", { method: "HEAD" }),
      store.rawObject("test-bucket", "hello.txt")!,
    );
    expect(response.headers.get("cache-control")).toBe("max-age=10");
    expect(response.headers.get("content-language")).toBe("en");
    await expect(
      store.putObjectStream(account, "test-bucket", "hello.txt", stream("bad"), { ifNoneMatch: "*" }),
    ).rejects.toMatchObject({ status: 412 });
    await expect(
      store.putObjectStream(account, "test-bucket", "hello.txt", stream("bad"), { ifMatch: '"wrong"' }),
    ).rejects.toMatchObject({ status: 412 });
    expect(
      (
        await store.putObjectStream(account, "test-bucket", "hello.txt", stream("new"), {
          ifMatch: first.etag,
        })
      ).sizeBytes,
    ).toBe(3);
  });
  it("supports all read preconditions including 416 for zero-byte suffix", () => {
    bucket();
    put();
    const row = store.rawObject("test-bucket", "hello.txt")!;
    const response = (headers: Record<string, string>) =>
      http.objectResponse(new Request("http://localhost", { method: "HEAD", headers }), row);
    expect(response({ "if-match": '"wrong"' }).status).toBe(412);
    expect(response({ "if-unmodified-since": new Date(Date.now() - 1000).toUTCString() }).status).toBe(412);
    expect(response({ "if-modified-since": new Date().toUTCString() }).status).toBe(304);
    expect(response({ range: "bytes=-0" }).status).toBe(416);
  });
});
describe("F4 policy operators and cross-account authorization", () => {
  it.each([
    ["StringEquals", "aws:PrincipalAccount", other.accountId, other.accountId, true],
    ["StringNotEquals", "aws:PrincipalAccount", account.accountId, other.accountId, true],
    ["StringLike", "s3:prefix", "public/*", "public/docs", true],
    ["StringNotLike", "s3:prefix", "private/*", "public/docs", true],
    ["Bool", "aws:SecureTransport", "true", true, true],
    ["NumericLessThan", "s3:max-keys", 100, 50, true],
    ["NumericLessThanEquals", "s3:max-keys", 50, 50, true],
    ["NumericGreaterThan", "s3:max-keys", 100, 50, false],
    ["DateGreaterThan", "aws:CurrentTime", "2026-01-01T00:00:00Z", "2026-11-28T00:00:00Z", true],
    ["DateLessThanEquals", "aws:CurrentTime", "2026-01-01T00:00:00Z", "2026-11-28T00:00:00Z", false],
    ["Null", "aws:SourceVpce", "true", undefined, true],
    ["Null", "s3:ExistingObjectTag/confidential", "false", "yes", true],
  ] as const)("evaluates %s %s", (op, key, expected, actual, allowed) => {
    const policy = parsePolicy(
      JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: "*",
            Action: "s3:Get*",
            Resource: "arn:rivan:s3:::test-bucket/*",
            Condition: { [op]: { [key]: expected } },
          },
        ],
      }),
      "test-bucket",
    );
    expect(
      policyAllows(
        policy,
        "s3:GetObjectVersion",
        "test-bucket",
        "hello",
        "127.0.0.1",
        false,
        other.accountId,
        { [key]: actual },
      ),
    ).toBe(allowed);
  });
  it("evaluates inverse selectors and explicit denies before owner and ACL grants", async () => {
    bucket();
    put();
    const policy = parsePolicy(
      JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            NotPrincipal: { AWS: account.accountId },
            NotAction: "s3:Delete*",
            NotResource: "arn:rivan:s3:::test-bucket/private/*",
          },
        ],
      }),
      "test-bucket",
    );
    expect(
      policyAllows(policy, "s3:GetObject", "test-bucket", "hello", "local", false, other.accountId),
    ).toBe(true);
    expect(
      policyAllows(policy, "s3:GetObject", "test-bucket", "private/a", "local", false, other.accountId),
    ).toBe(false);
    expect(
      policyAllows(policy, "s3:DeleteObject", "test-bucket", "hello", "local", false, other.accountId),
    ).toBe(false);
    expect(isPublicPolicy(policy)).toBe(true);
    store.updateBucket(account, "test-bucket", {
      op: "policy",
      policy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          { Effect: "Deny", Principal: "*", Action: "s3:Get*", Resource: "arn:rivan:s3:::test-bucket/*" },
        ],
      }),
    });
    expect(() => store.getObjectView(account, "test-bucket", "hello.txt")).toThrow("AccessDenied");
  });
  it("allows policy-shared console and public reads, keeping management owner-only", async () => {
    bucket();
    put();
    store.updateBucket(account, "test-bucket", { op: "policy", policy: sharedPolicy() });
    expect(store.getBucketView(other, "test-bucket")?.ownerId).toBe(account.accountId);
    expect(store.listObjects(other, "test-bucket", {}).objects).toHaveLength(1);
    expect(store.getObjectView(other, "test-bucket", "hello.txt")?.sizeBytes).toBe(5);
    expect(() => store.updateBucket(other, "test-bucket", { op: "tags", tags: [] })).toThrow("not found");
    signedIn(other);
    const response = await http.consoleS3(
      new Request("http://localhost/api/s3/buckets/test-bucket/objects"),
      "objects",
      "test-bucket",
    );
    expect(response.status).toBe(200);
    const publicResponse = await http.publicS3(
      new Request("http://localhost/s3/test-bucket/hello.txt"),
      "test-bucket",
      ["hello.txt"],
    );
    expect(await publicResponse.text()).toBe("hello");
  });
  it("bounds public policies only by trusted fixed conditions, not Referer or Bool", () => {
    const policy = (condition: object) =>
      parsePolicy(
        JSON.stringify({
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Principal: "*",
              Action: "s3:GetObject",
              Resource: "arn:rivan:s3:::test-bucket/*",
              Condition: condition,
            },
          ],
        }),
        "test-bucket",
      );
    expect(isPublicPolicy(policy({ StringEquals: { "aws:PrincipalAccount": account.accountId } }))).toBe(
      false,
    );
    expect(isPublicPolicy(policy({ StringLike: { "aws:Referer": "https://trusted/*" } }))).toBe(true);
    expect(isPublicPolicy(policy({ Bool: { "aws:SecureTransport": true } }))).toBe(true);
    expect(isPublicPolicy(policy({ StringNotEquals: { "aws:PrincipalAccount": other.accountId } }))).toBe(
      true,
    );
  });
});
describe("F4 ACLs, account BPA, access points and analyzer", () => {
  it("resolves canonical grants and evaluates AuthenticatedUsers with effective account BPA", async () => {
    const acl = await import("./s3-acl"),
      config = await import("./s3-config");
    bucket();
    put();
    store.updateBucket(account, "test-bucket", { op: "object-ownership", objectOwnership: "ObjectWriter" });
    store.updateBucket(account, "test-bucket", { op: "block-public-access", settings: config.emptyBpa() });
    await store.objectOperation(account, "test-bucket", {
      op: "acl",
      key: "hello.txt",
      acl: "authenticated-read",
    });
    signedIn(other);
    expect(
      (
        await http.publicS3(new Request("http://localhost/s3/test-bucket/hello.txt"), "test-bucket", [
          "hello.txt",
        ])
      ).status,
    ).toBe(200);
    vi.mocked(getAccount).mockResolvedValue(null);
    expect(
      (
        await http.publicS3(new Request("http://localhost/s3/test-bucket/hello.txt"), "test-bucket", [
          "hello.txt",
        ])
      ).status,
    ).toBe(403);
    config.updateAccountSettings(account, DEFAULT_BPA);
    expect(() => store.getObjectView(other, "test-bucket", "hello.txt")).toThrow("AccessDenied");
    await expect(
      store.objectOperation(account, "test-bucket", { op: "acl", key: "hello.txt", acl: "public-read" }),
    ).rejects.toThrow("blocked");
    const canonical = acl.normalizeAcl(
      {
        ...acl.privateAcl(account.accountId),
        grants: [
          {
            grantee: { type: "CanonicalUser", id: other.accountId, displayName: "other" },
            permission: "READ",
          },
        ],
      },
      account.accountId,
      account.accountId,
      config.emptyBpa(),
    );
    expect(canonical.grants[0].grantee).toMatchObject({ id: acl.canonicalUserId(other.accountId) });
  });
  it("requires intersecting bucket/access-point policies and rejects VPC-origin public requests", async () => {
    const ap = await import("./s3-access-points"),
      config = await import("./s3-config");
    bucket();
    put();
    store.updateBucket(account, "test-bucket", { op: "block-public-access", settings: config.emptyBpa() });
    store.updateBucket(account, "test-bucket", { op: "policy", policy: sharedPolicy() });
    const arn = `arn:rivan:s3:${region}:${account.accountId}:accesspoint/lab-point`;
    const point = ap.createAccessPoint(account, {
      name: "lab-point",
      bucket: "test-bucket",
      networkOrigin: "Internet",
      vpcId: null,
      blockPublicAccess: config.emptyBpa(),
      policy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: other.accountId,
            Action: "s3:GetObject",
            Resource: `${arn}/object/*`,
          },
        ],
      }),
    });
    signedIn(other);
    const response = await http.publicS3(
      new Request(`http://localhost/s3/${point.alias}/hello.txt`),
      point.alias,
      ["hello.txt"],
    );
    expect(await response.text()).toBe("hello");
    ap.updateAccessPoint(account, point.name, { policy: null });
    expect(
      (
        await http.publicS3(new Request(`http://localhost/s3/${point.alias}/hello.txt`), point.alias, [
          "hello.txt",
        ])
      ).status,
    ).toBe(403);
    expect(ap.aliasPoint(point.alias)?.bucket).toBe("test-bucket");
    const stored = { ...point, networkOrigin: "VPC" };
    db.prepare("UPDATE s3_access_points SET data = ? WHERE name = ?").run(JSON.stringify(stored), point.name);
    expect(
      (
        await http.publicS3(new Request(`http://localhost/s3/${point.alias}/hello.txt`), point.alias, [
          "hello.txt",
        ])
      ).status,
    ).toBe(403);
  });
  it("finds external account policy grants and persists archive state", async () => {
    const analyzer = await import("./s3-analyzer");
    bucket();
    store.updateBucket(account, "test-bucket", { op: "policy", policy: sharedPolicy() });
    expect(analyzer.analyzerFindings(account)[0]).toMatchObject({
      access: "Shared",
      externalAccounts: [other.accountId],
      status: "Active",
    });
    analyzer.archiveFinding(account, "test-bucket", "archive");
    expect(analyzer.analyzerFindings(account)[0].status).toBe("Archived");
    analyzer.archiveFinding(account, "test-bucket", "unarchive");
    expect(analyzer.analyzerFindings(account)[0].status).toBe("Active");
    expect(analyzer.analyzerFindings(other)).toEqual([]);
  });
});
describe("F4 Object Lock and restore settlement", () => {
  it.each(["GOVERNANCE", "COMPLIANCE"] as const)(
    "enforces %s on version deletion, empty, lifecycle and retention edits",
    async (mode) => {
      store.createBucket(account, {
        name: "test-bucket",
        region,
        versioning: false,
        objectLock: true,
        blockPublicAccess: DEFAULT_BPA,
        tags: [],
      });
      store.updateBucket(account, "test-bucket", {
        op: "object-lock",
        config: { enabled: true, defaultRetention: { mode, days: 3, years: null } },
      });
      const object = put();
      expect(
        store.deleteObjects(account, "test-bucket", {
          objects: [{ key: object.key, versionId: object.versionId }],
        }).errors,
      ).toHaveLength(1);
      expect(() => store.updateBucket(account, "test-bucket", { op: "empty" })).toThrow("Object Lock");
      await expect(
        store.objectOperation(account, "test-bucket", {
          op: "retention",
          key: object.key,
          mode,
          retainUntil: Date.now() + 86400_000,
        }),
      ).rejects.toThrow("shortened");
      store.deleteObjects(account, "test-bucket", { objects: [{ key: object.key }] });
      expect(store.listObjectVersions(account, "test-bucket", object.key)).toHaveLength(2);
      store.updateBucket(account, "test-bucket", {
        op: "lifecycle",
        rules: [
          migrateLifecycle({
            id: "expire",
            prefix: "",
            enabled: true,
            expirationDays: null,
            transitionToIaDays: null,
            noncurrentExpirationDays: 1,
          }),
        ],
      });
      vi.advanceTimersByTime(86400_000);
      store.settleS3(account);
      expect(store.rawObject("test-bucket", object.key, object.versionId)).not.toBeNull();
      const result = store.deleteObjects(account, "test-bucket", {
        objects: [{ key: object.key, versionId: object.versionId }],
        bypassGovernanceRetention: true,
      });
      expect(result.errors).toHaveLength(mode === "COMPLIANCE" ? 1 : 0);
      expect(() =>
        store.updateBucket(account, "test-bucket", {
          op: "object-lock",
          config: { enabled: false, defaultRetention: null },
        }),
      ).toThrow("cannot be disabled");
    },
  );
  it("legal holds prevent deletion even with a governance bypass", async () => {
    store.createBucket(account, {
      name: "test-bucket",
      region,
      versioning: true,
      objectLock: true,
      blockPublicAccess: DEFAULT_BPA,
      tags: [],
    });
    const object = put();
    await store.objectOperation(account, "test-bucket", {
      op: "legal-hold",
      key: object.key,
      legalHold: true,
    });
    expect(
      store.deleteObjects(account, "test-bucket", {
        objects: [{ key: object.key, versionId: object.versionId }],
        bypassGovernanceRetention: true,
      }).errors,
    ).toHaveLength(1);
  });
  it("settles restore readiness/expiry lazily and rejects Deep Archive expedited", async () => {
    bucket();
    store.putObjectFromBuffer(account, "test-bucket", "cold", "archive", { storageClass: "GLACIER" });
    expect(store.getObjectView(account, "test-bucket", "cold")?.readable).toBe(false);
    expect(() =>
      http.objectResponse(new Request("http://localhost"), store.rawObject("test-bucket", "cold")!),
    ).toThrow("InvalidObjectState");
    await store.objectOperation(account, "test-bucket", {
      op: "restore",
      key: "cold",
      days: 1,
      tier: "Expedited",
    });
    vi.advanceTimersByTime(59_999);
    expect(store.getObjectView(account, "test-bucket", "cold")?.restore?.ongoing).toBe(true);
    vi.advanceTimersByTime(1);
    expect(store.getObjectView(account, "test-bucket", "cold")?.readable).toBe(true);
    vi.advanceTimersByTime(86400_000);
    expect(store.getObjectView(account, "test-bucket", "cold")?.readable).toBe(false);
    store.putObjectFromBuffer(account, "test-bucket", "deep", "archive", { storageClass: "DEEP_ARCHIVE" });
    await expect(
      store.objectOperation(account, "test-bucket", {
        op: "restore",
        key: "deep",
        days: 1,
        tier: "Expedited",
      }),
    ).rejects.toThrow("unavailable");
  });
});
describe("F4 multipart, lifecycle, replication and inventory", () => {
  it("encrypts multipart parts, counts quota and streams composite completion", async () => {
    const multi = await import("./s3-multipart");
    bucket("test-bucket", true);
    const { uploadId } = multi.createMultipart(account, "test-bucket", "large", {
      checksumAlgorithm: "SHA256",
    });
    const first = Buffer.alloc(5 * 1024 ** 2, 97),
      last = Buffer.from("tail");
    const p1 = await multi.uploadPart(account, "test-bucket", uploadId, 1, stream(first));
    const p2 = await multi.uploadPart(account, "test-bucket", uploadId, 2, stream(last));
    expect(store.s3Overview(account).incompleteMultipartUploads).toEqual({
      uploads: 1,
      bytes: first.length + last.length,
    });
    expect(multi.listMultipart(account, "test-bucket")[0].parts).toHaveLength(2);
    const result = await multi.completeMultipart(account, "test-bucket", uploadId, { parts: [p1, p2] });
    const expected = createHash("md5")
      .update(
        Buffer.concat([createHash("md5").update(first).digest(), createHash("md5").update(last).digest()]),
      )
      .digest("hex");
    expect(result.etag).toBe(`"${expected}-2"`);
    expect(result.checksum?.type).toBe("COMPOSITE");
    expect(await storedBytes(store.rawObject("test-bucket", "large")!)).toEqual(Buffer.concat([first, last]));
    expect(multi.multipartUsage(account)).toEqual({ uploads: 0, bytes: 0 });
  });
  it("rejects small nonfinal parts and aborts uploads lazily by lifecycle", async () => {
    const multi = await import("./s3-multipart");
    bucket();
    const { uploadId } = multi.createMultipart(account, "test-bucket", "incomplete", {});
    const p1 = await multi.uploadPart(account, "test-bucket", uploadId, 1, stream("a"));
    const p2 = await multi.uploadPart(account, "test-bucket", uploadId, 2, stream("b"));
    await expect(
      multi.completeMultipart(account, "test-bucket", uploadId, { parts: [p1, p2] }),
    ).rejects.toThrow("EntityTooSmall");
    const rule = migrateLifecycle({
      id: "abort",
      prefix: "",
      enabled: true,
      expirationDays: null,
      transitionToIaDays: null,
      noncurrentExpirationDays: null,
    });
    rule.abortIncompleteMultipartDays = 1;
    store.updateBucket(account, "test-bucket", { op: "lifecycle", rules: [rule] });
    vi.advanceTimersByTime(86400_000);
    store.settleS3(account);
    expect(multi.listMultipart(account, "test-bucket")).toEqual([]);
  });
  it("migrates persisted old lifecycle JSON and filters v2 transitions by tags and size", () => {
    bucket();
    put();
    const raw = store.rawBucket("test-bucket")!;
    const data = JSON.parse(raw.data);
    data.lifecycleRules = [
      {
        id: "old",
        prefix: "",
        enabled: true,
        expirationDays: 1,
        transitionToIaDays: null,
        noncurrentExpirationDays: null,
      },
    ];
    db.prepare("UPDATE s3_buckets SET data = ? WHERE name = ?").run(JSON.stringify(data), raw.name);
    expect(store.getBucketView(account, raw.name)?.lifecycleRules[0].filter.prefix).toBe("");
    const rule = migrateLifecycle(data.lifecycleRules[0]);
    rule.expirationDays = null;
    rule.transitions = [{ days: 30, storageClass: "STANDARD_IA" }];
    rule.filter.tags = [{ key: "tier", value: "cold" }];
    store.updateBucket(account, raw.name, { op: "lifecycle", rules: [rule] });
    store.putObjectFromBuffer(account, raw.name, "large", Buffer.alloc(128 * 1024), {
      tags: [{ key: "tier", value: "cold" }],
    });
    vi.advanceTimersByTime(30 * 86400_000);
    expect(store.getObjectView(account, raw.name, "large")?.storageClass).toBe("STANDARD_IA");
    expect(store.getObjectView(account, raw.name, "hello.txt")?.storageClass).toBe("STANDARD");
  });
  it("replicates encrypted versions across accounts only with destination permissions", () => {
    bucket("test-bucket", true);
    bucket("target-bucket", true, other);
    const rule = {
      id: "cross",
      priority: 1,
      enabled: true,
      filter: { prefix: "", tags: [] },
      destinationBucket: "target-bucket",
      destinationAccountId: other.accountId,
      storageClass: null,
      replicateDeleteMarkers: true,
      ownerOverride: true,
      rtc: true,
    };
    store.updateBucket(account, "test-bucket", { op: "replication", rules: [rule] });
    put();
    store.settleS3(account);
    expect(store.getObjectView(account, "test-bucket", "hello.txt")?.replicationStatus).toBe("FAILED");
    store.updateBucket(other, "target-bucket", {
      op: "policy",
      policy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: account.accountId,
            Action: ["s3:ReplicateObject", "s3:ReplicateDelete"],
            Resource: "arn:rivan:s3:::target-bucket/*",
          },
        ],
      }),
    });
    put("replicate", "new");
    store.settleS3(account);
    expect(store.getObjectView(account, "test-bucket", "replicate")?.replicationStatus).toBe("COMPLETED");
    expect(store.getObjectView(other, "target-bucket", "replicate")?.replicationStatus).toBe("REPLICA");
    store.deleteObjects(account, "test-bucket", { objects: [{ key: "replicate" }] });
    store.settleS3(account);
    expect(store.rawObject("target-bucket", "replicate")?.delete_marker).toBe(1);
  });
  it("delivers gzipped inventory and manifest on next settle, then daily", async () => {
    const { gunzipSync } = await import("node:zlib");
    bucket();
    bucket("inventory-bucket");
    put();
    store.updateBucket(account, "test-bucket", {
      op: "inventory",
      configs: [
        {
          id: "daily",
          enabled: true,
          prefix: "",
          destinationBucket: "inventory-bucket",
          destinationPrefix: "reports",
          frequency: "Daily",
          includedVersions: "All",
          format: "CSV",
          fields: ["Size", "StorageClass", "EncryptionStatus"],
          lastDeliveredAt: null,
        },
      ],
    });
    store.settleS3(account);
    const delivered = store.objects("inventory-bucket");
    expect(delivered).toHaveLength(2);
    const csv = delivered.find((r) => r.key.endsWith(".csv.gz"))!;
    expect(gunzipSync(await storedBytes(csv)).toString()).toContain(
      '"hello.txt","null","true","false","5","STANDARD","SSE-S3"',
    );
    const manifest = JSON.parse(await storedText(delivered.find((r) => r.key.endsWith("manifest.json"))!));
    expect(manifest.fileFormat).toBe("CSV");
    store.settleS3(account);
    expect(store.objects("inventory-bucket")).toHaveLength(2);
    vi.advanceTimersByTime(86400_000);
    store.settleS3(account);
    expect(store.objects("inventory-bucket")).toHaveLength(4);
  });
});
describe("F4 CORS, notifications, metrics, logging and batch", () => {
  it("answers matching CORS preflights and rejects unapproved methods and headers", async () => {
    bucket();
    store.updateBucket(account, "test-bucket", {
      op: "cors",
      cors: JSON.stringify([
        {
          AllowedOrigins: ["https://*.example.com"],
          AllowedMethods: ["GET", "PUT"],
          AllowedHeaders: ["x-rivan-*"],
          ExposeHeaders: ["ETag"],
          MaxAgeSeconds: 600,
        },
      ]),
    });
    const req = (headers: Record<string, string>) =>
      new Request("http://localhost/s3/test-bucket/key", {
        method: "OPTIONS",
        headers: {
          origin: "https://app.example.com",
          "access-control-request-method": "PUT",
          "access-control-request-headers": "x-rivan-checksum-sha256",
          ...headers,
        },
      });
    const response = await http.publicS3(req({}), "test-bucket", ["key"]);
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://app.example.com");
    expect(
      (await http.publicS3(req({ "access-control-request-method": "DELETE" }), "test-bucket", ["key"]))
        .status,
    ).toBe(403);
    expect(
      (
        await http.publicS3(req({ "access-control-request-headers": "authorization" }), "test-bucket", [
          "key",
        ])
      ).status,
    ).toBe(403);
  });
  it("records event destinations, request counters and flushes AWS access log objects lazily", async () => {
    const events = await import("./s3-events"),
      metrics = await import("./s3-request-metrics");
    bucket();
    bucket("logs-bucket");
    store.updateBucket(account, "test-bucket", {
      op: "notifications",
      eventBridge: true,
      notifications: [
        {
          id: "created",
          events: ["s3:ObjectCreated:*"],
          prefix: "",
          suffix: ".txt",
          destination: { type: "SNS", arn: `arn:rivan:sns:${region}:${account.accountId}:topic` },
        },
      ],
    });
    store.updateBucket(account, "test-bucket", {
      op: "logging",
      logging: { targetBucket: "logs-bucket", targetPrefix: "access/" },
    });
    put();
    expect(events.eventHistory(account, "test-bucket")[0].destinations).toHaveLength(2);
    signedIn();
    const req = new Request("http://localhost/api/s3/buckets/test-bucket/object?key=hello.txt", {
      method: "HEAD",
    });
    expect((await http.consoleS3(req, "object", "test-bucket")).status).toBe(200);
    expect(metrics.requestMetrics(account, "test-bucket").points[0].headRequests).toBe(1);
    vi.advanceTimersByTime(60_000);
    store.settleS3(account);
    const log = store.objects("logs-bucket")[0];
    expect(log.key).toMatch(/^access\//);
    expect(await storedText(log)).toContain("REST.HEAD.OBJECT");
    expect(store.s3Overview(account).requests24h.head).toBe(1);
    vi.advanceTimersByTime(86400_000);
    expect(metrics.requestMetrics(account, "test-bucket").points).toEqual([]);
  });
  it("prepares, confirms and executes batch tasks with a completion CSV report", async () => {
    const batch = await import("./s3-batch");
    bucket();
    put("a");
    put("b");
    bucket("report-bucket");
    const job = batch.createBatchJob(account, {
      region,
      description: "Tag objects",
      priority: 10,
      requireConfirmation: true,
      operation: { type: "ReplaceTags", tags: [{ key: "processed", value: "yes" }] },
      manifest: {
        type: "Generated",
        bucket: "test-bucket",
        prefix: "",
        includedVersions: "Current",
        storageClasses: [],
        createdAfter: null,
        createdBefore: null,
        replicationStatus: null,
      },
      report: { bucket: "report-bucket", prefix: "batch/", scope: "AllTasks" },
    });
    expect((await batch.batchJobs(account))[0].status).toBe("Suspended");
    await batch.updateBatchJob(account, job.id, { action: "confirm" });
    const completed = (await batch.batchJobs(account))[0];
    expect(completed).toMatchObject({ status: "Complete", progress: { total: 2, succeeded: 2, failed: 0 } });
    expect(store.getObjectView(account, "test-bucket", "a")?.tags).toEqual([
      { key: "processed", value: "yes" },
    ]);
    expect(await storedText(store.rawObject("report-bucket", completed.reportKey!)!)).toContain("Succeeded");
    expect(batch.parseCsv('"test-bucket","a,b","null"\n')).toEqual([["test-bucket", "a,b", "null"]]);
    expect(await batch.batchJobs(other)).toEqual([]);
  });
  it("rejects anonymous Requester Pays and bills a permitted authenticated requester", async () => {
    bucket();
    put();
    store.updateBucket(account, "test-bucket", { op: "policy", policy: sharedPolicy() });
    store.updateBucket(account, "test-bucket", { op: "requester-pays", enabled: true });
    const req = () =>
      new Request("http://localhost/s3/test-bucket/hello.txt", {
        headers: { "x-amz-request-payer": "requester" },
      });
    expect((await http.publicS3(req(), "test-bucket", ["hello.txt"])).status).toBe(403);
    signedIn(other);
    const response = await http.publicS3(req(), "test-bucket", ["hello.txt"]);
    expect(await response.text()).toBe("hello");
    expect(
      db.prepare("SELECT amount FROM usage_records WHERE account_id = ? AND service = 'S3'").get(other.id),
    ).toMatchObject({ amount: expect.any(Number) });
  });
});
describe("F4 settlement regressions", () => {
  it("settles Intelligent-Tiering tiers and archive restore requirements without timers", async () => {
    bucket();
    store.putObjectFromBuffer(account, "test-bucket", "tiered", Buffer.alloc(128 * 1024), {
      storageClass: "INTELLIGENT_TIERING",
    });
    vi.advanceTimersByTime(30 * 86400_000);
    expect(store.getObjectView(account, "test-bucket", "tiered")?.tieringTier).toBe("INFREQUENT_ACCESS");
    vi.advanceTimersByTime(60 * 86400_000);
    expect(store.getObjectView(account, "test-bucket", "tiered")?.tieringTier).toBe("ARCHIVE_INSTANT_ACCESS");
    store.updateBucket(account, "test-bucket", {
      op: "intelligent-tiering",
      configs: [
        {
          id: "archive",
          enabled: true,
          filter: { prefix: "", tags: [] },
          archiveAccessDays: 90,
          deepArchiveAccessDays: 180,
        },
      ],
    });
    expect(store.getObjectView(account, "test-bucket", "tiered")?.readable).toBe(false);
    await store.objectOperation(account, "test-bucket", {
      op: "restore",
      key: "tiered",
      tier: "Expedited",
      days: 1,
    });
    vi.advanceTimersByTime(60_000);
    const row = store.rawObject("test-bucket", "tiered")!;
    store.settleS3(account);
    const response = http.objectResponse(
      new Request("http://localhost"),
      store.rawObject("test-bucket", "tiered")!,
    );
    expect((await response.arrayBuffer()).byteLength).toBe(row.size);
    expect(store.getObjectView(account, "test-bucket", "tiered")?.tieringTier).toBe("FREQUENT_ACCESS");
  });
  it("preserves a retained newer noncurrent version even when writes share timestamps", () => {
    bucket("test-bucket", true);
    put("key", "one");
    put("key", "two");
    put("key", "three");
    put("key", "latest");
    const rule = migrateLifecycle({
      id: "retain",
      prefix: "",
      enabled: true,
      expirationDays: null,
      transitionToIaDays: null,
      noncurrentExpirationDays: 1,
    });
    rule.noncurrentExpiration!.newerNoncurrentVersions = 1;
    store.updateBucket(account, "test-bucket", { op: "lifecycle", rules: [rule] });
    vi.advanceTimersByTime(86400_000);
    expect(store.listObjectVersions(account, "test-bucket", "key")).toHaveLength(2);
  });
  it("binds cross-account presigns to their issuer and honors later policy removal", async () => {
    bucket();
    put();
    store.updateBucket(account, "test-bucket", { op: "policy", policy: sharedPolicy() });
    signedIn(other);
    const response = await http.consoleS3(
      new Request("http://localhost/api/s3/presign", {
        method: "POST",
        body: JSON.stringify({
          bucket: "test-bucket",
          key: "hello.txt",
          method: "GET",
          expiresInSeconds: 60,
        }),
      }),
      "presign",
    );
    expect(response.status).toBe(200);
    const { url } = await response.json();
    vi.mocked(getAccount).mockResolvedValue(null);
    expect(await (await http.publicS3(new Request(url), "test-bucket", ["hello.txt"])).text()).toBe("hello");
    const tampered = new URL(url);
    tampered.searchParams.set("principal", account.accountId);
    expect((await http.publicS3(new Request(tampered), "test-bucket", ["hello.txt"])).status).toBe(403);
    store.updateBucket(account, "test-bucket", { op: "policy", policy: null });
    expect((await http.publicS3(new Request(url), "test-bucket", ["hello.txt"])).status).toBe(403);
  });
  it("finds a public object ACL and retains default retention for hold-only uploads", async () => {
    const config = await import("./s3-config"),
      analyzer = await import("./s3-analyzer");
    bucket("test-bucket", true);
    put();
    store.updateBucket(account, "test-bucket", { op: "object-ownership", objectOwnership: "ObjectWriter" });
    store.updateBucket(account, "test-bucket", { op: "block-public-access", settings: config.emptyBpa() });
    await store.objectOperation(account, "test-bucket", { op: "acl", key: "hello.txt", acl: "public-read" });
    expect(analyzer.analyzerFindings(account)[0]).toMatchObject({
      access: "Public",
      sharedThrough: ["Bucket ACL"],
    });
    store.updateBucket(account, "test-bucket", {
      op: "object-lock",
      config: { enabled: true, defaultRetention: { mode: "COMPLIANCE", days: 5, years: null } },
    });
    const object = await store.putObjectStream(account, "test-bucket", "held", stream("held"), {
      objectLock: { mode: null, retainUntil: null, legalHold: true },
    });
    expect(object.objectLock).toEqual({
      mode: "COMPLIANCE",
      retainUntil: Date.now() + 5 * 86400_000,
      legalHold: true,
    });
  });
  it("does not execute one batch twice during concurrent list requests", async () => {
    const batch = await import("./s3-batch");
    bucket("test-bucket", true);
    put();
    bucket("target-bucket", true);
    batch.createBatchJob(account, {
      region,
      description: "Concurrent copy",
      priority: 0,
      requireConfirmation: false,
      operation: { type: "Copy", destinationBucket: "target-bucket", prefix: "", storageClass: null },
      manifest: {
        type: "Generated",
        bucket: "test-bucket",
        prefix: "",
        includedVersions: "Current",
        storageClasses: [],
        createdAfter: null,
        createdBefore: null,
        replicationStatus: null,
      },
      report: null,
    });
    const [first, second] = await Promise.all([batch.batchJobs(account), batch.batchJobs(account)]);
    expect(first[0].status).toBe("Complete");
    expect(second[0].progress.succeeded).toBe(1);
    expect(store.listObjectVersions(account, "target-bucket", "hello.txt")).toHaveLength(1);
  });
});

describe("F4 selected-version and website authorization", () => {
  it("uses the selected version ACL rather than the latest version ACL", async () => {
    const config = await import("./s3-config");
    bucket("test-bucket", true);
    store.updateBucket(account, "test-bucket", { op: "object-ownership", objectOwnership: "ObjectWriter" });
    store.updateBucket(account, "test-bucket", { op: "block-public-access", settings: config.emptyBpa() });
    const old = put("hello.txt", "private old");
    put("hello.txt", "public latest");
    await store.objectOperation(account, "test-bucket", { op: "acl", key: "hello.txt", acl: "public-read" });
    expect(() => store.getObjectView(other, "test-bucket", "hello.txt", old.versionId)).toThrow(
      "AccessDenied",
    );
    const request = new Request(`http://localhost/s3/test-bucket/hello.txt?versionId=${old.versionId}`);
    expect((await http.publicS3(request, "test-bucket", ["hello.txt"])).status).toBe(403);
    expect(
      (
        await http.publicS3(new Request("http://localhost/s3/test-bucket/hello.txt"), "test-bucket", [
          "hello.txt",
        ])
      ).status,
    ).toBe(200);
  });
  it("accepts AWS routing JSON, enforces website permission and redirects object locations", async () => {
    bucket();
    put("old.txt");
    signedIn();
    const saved = await http.consoleS3(
      new Request("http://localhost/api/s3/buckets/test-bucket", {
        method: "PATCH",
        body: JSON.stringify({
          op: "website",
          website: {
            mode: "host",
            indexDocument: "index.html",
            errorDocument: null,
            routingRules: [
              {
                Condition: { KeyPrefixEquals: "old" },
                Redirect: { HostName: "example.com", Protocol: "https", ReplaceKeyPrefixWith: "new" },
              },
            ],
          },
        }),
      }),
      "bucket",
      "test-bucket",
    );
    expect(saved.status).toBe(200);
    vi.mocked(getAccount).mockResolvedValue(null);
    const request = new Request("http://localhost/s3-website/test-bucket/old.txt");
    expect((await http.publicS3(request, "test-bucket", ["old.txt"], true)).status).toBe(403);
    store.updateBucket(account, "test-bucket", {
      op: "block-public-access",
      settings: {
        blockPublicPolicy: false,
        restrictPublicBuckets: false,
        blockPublicAcls: true,
        ignorePublicAcls: true,
      },
    });
    store.updateBucket(account, "test-bucket", { op: "policy", policy: publicPolicy() });
    const redirect = await http.publicS3(request, "test-bucket", ["old.txt"], true);
    expect(redirect.status).toBe(301);
    expect(redirect.headers.get("location")).toBe("https://example.com/new.txt");
    store.putObjectFromBuffer(account, "test-bucket", "redirect", "", {
      systemMetadata: { "x-amz-website-redirect-location": "/new-path" },
    });
    const objectRedirect = await http.publicS3(
      new Request("http://localhost/s3-website/test-bucket/redirect"),
      "test-bucket",
      ["redirect"],
      true,
    );
    expect(objectRedirect.headers.get("location")).toBe("/new-path");
  });
});

describe("F4 shared upload ownership", () => {
  it("authorizes cross-account multipart and applies BucketOwnerPreferred ownership", async () => {
    const multi = await import("./s3-multipart"),
      acl = await import("./s3-acl");
    bucket("test-bucket", true);
    store.updateBucket(account, "test-bucket", {
      op: "object-ownership",
      objectOwnership: "BucketOwnerPreferred",
    });
    store.updateBucket(account, "test-bucket", {
      op: "policy",
      policy: sharedPolicy(["s3:PutObject", "s3:GetObject", "s3:AbortMultipartUpload"]),
    });
    const { uploadId } = multi.createMultipart(other, "test-bucket", "shared", {});
    const part = await multi.uploadPart(other, "test-bucket", uploadId, 1, stream("shared bytes"));
    const completed = await multi.completeMultipart(other, "test-bucket", uploadId, { parts: [part] });
    expect(completed.ownerId).toBe(acl.canonicalUserId(other.accountId));
    const preferred = await store.putObjectStream(other, "test-bucket", "preferred", stream("owner"), {
      acl: "bucket-owner-full-control",
    });
    expect(preferred.ownerId).toBe(acl.canonicalUserId(account.accountId));
    expect(store.rawObject("test-bucket", "shared")?.account_id).toBe(account.id);
  });
});

it("serializes additive migrations across independent Next-style workers", async () => {
  const database = join(directory, "migration-race.db");
  const moduleUrl = pathToFileURL(resolve("lib/db.ts")).href;
  const script = `
    const { db } = await import(${JSON.stringify(moduleUrl)});
    const main = db.prepare("PRAGMA database_list").all().find(row => row.name === "main");
    const { resolve } = await import("node:path");
    if (resolve(main.file) !== resolve(process.env.DATABASE_PATH)) throw new Error("Unsafe test database");
    const columns = db.prepare("PRAGMA table_info(s3_objects)").all();
    if (!columns.some(column => column.name === "details") || !columns.some(column => column.name === "encrypted")) throw new Error("Migration incomplete");
    db.close();
  `;
  const results = await Promise.all(
    Array.from(
      { length: 6 },
      () =>
        new Promise<string>((resolveWorker, rejectWorker) => {
          const child = spawn(
            process.execPath,
            ["--conditions=react-server", "--experimental-strip-types", "--input-type=module", "-e", script],
            {
              env: { ...process.env, DATABASE_PATH: database, S3_DATA_DIR: join(directory, "race-bytes") },
              windowsHide: true,
            },
          );
          let error = "";
          child.stderr.on("data", (chunk) => {
            error += chunk.toString();
          });
          child.on("error", rejectWorker);
          child.on("exit", (code) => (code === 0 ? resolveWorker("ok") : rejectWorker(new Error(error))));
        }),
    ),
  );
  expect(results).toHaveLength(6);
});

it("clears request and event history when a global bucket name is reused", async () => {
  const events = await import("./s3-events"),
    metrics = await import("./s3-request-metrics");
  bucket();
  store.updateBucket(account, "test-bucket", { op: "notifications", notifications: [], eventBridge: true });
  put();
  metrics.requestMetric(store.rawBucket("test-bucket")!, "GET", 200, "hello.txt", 0, 5, 1);
  expect(events.eventHistory(account, "test-bucket")).toHaveLength(1);
  store.updateBucket(account, "test-bucket", { op: "empty" });
  store.deleteBucket(account, "test-bucket");
  bucket("test-bucket", false, other);
  expect(events.eventHistory(other, "test-bucket")).toEqual([]);
  expect(metrics.requestMetrics(other, "test-bucket").points).toEqual([]);
});

describe("F4 review round 1 fixes", () => {
  function assertPlainObjects(value: unknown, path = "root") {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => assertPlainObjects(item, `${path}[${index}]`));
      return;
    }
    expect(Object.getPrototypeOf(value), `expected plain Object.prototype at ${path}`).toBe(Object.prototype);
    for (const [k, v] of Object.entries(value)) {
      assertPlainObjects(v, `${path}.${k}`);
    }
  }

  it("returns only plain Object.prototype values across all S3 store and integration views", async () => {
    const ap = await import("./s3-access-points"),
      analyzer = await import("./s3-analyzer"),
      batch = await import("./s3-batch"),
      config = await import("./s3-config"),
      events = await import("./s3-events"),
      metrics = await import("./s3-request-metrics"),
      multi = await import("./s3-multipart");

    bucket("test-bucket", true);
    bucket("report-bucket", true);
    store.updateBucket(account, "test-bucket", {
      op: "policy",
      policy: sharedPolicy(["s3:ListBucket", "s3:GetObject"]),
    });
    store.updateBucket(account, "test-bucket", { op: "notifications", notifications: [], eventBridge: true });
    put("hello.txt", "hello");
    const { uploadId } = multi.createMultipart(account, "test-bucket", "part.bin", {});
    await multi.uploadPart(account, "test-bucket", uploadId, 1, stream("chunk"));
    ap.createAccessPoint(account, {
      name: "plain-point",
      bucket: "test-bucket",
      networkOrigin: "Internet",
      vpcId: null,
      blockPublicAccess: config.emptyBpa(),
      policy: null,
    });
    batch.createBatchJob(account, {
      region,
      description: "Plain job",
      priority: 1,
      requireConfirmation: true,
      operation: { type: "DeleteTags" },
      manifest: {
        type: "Generated",
        bucket: "test-bucket",
        prefix: "",
        includedVersions: "Current",
        storageClasses: [],
        createdAfter: null,
        createdBefore: null,
        replicationStatus: null,
      },
      report: { bucket: "report-bucket", prefix: "reports", scope: "AllTasks" },
    });
    metrics.requestMetric(store.rawBucket("test-bucket")!, "GET", 200, "hello.txt", 0, 5, 2);

    db.prepare(
      `INSERT INTO vpc_resources (id, account_id, region, type, name, vpc_id, state, data, created_at)
       VALUES (?, ?, ?, 'rds-snapshot', 'snap-1', NULL, 'available', ?, ?)`,
    ).run(
      "rds-snap-1",
      account.id,
      region,
      JSON.stringify({ engine: "postgres", engineVersion: "16", dbName: "app", simulated: true }),
      Date.now(),
    );
    await exports.createExportTask(account, region, {
      snapshotId: "rds-snap-1",
      bucket: "test-bucket",
      prefix: "exports",
      name: "exp-1",
    });

    assertPlainObjects(store.s3Overview(account), "s3Overview");
    assertPlainObjects(store.s3Metrics(account), "s3Metrics");
    assertPlainObjects(store.listBucketViews(account), "listBucketViews");
    assertPlainObjects(store.getBucketView(account, "test-bucket"), "getBucketView(owner)");
    assertPlainObjects(store.getBucketView(other, "test-bucket"), "getBucketView(other)");
    assertPlainObjects(store.getObjectView(account, "test-bucket", "hello.txt"), "getObjectView");
    assertPlainObjects(store.listObjects(account, "test-bucket", { versions: true }), "listObjects");
    assertPlainObjects(store.listObjectVersions(account, "test-bucket", "hello.txt"), "listObjectVersions");
    assertPlainObjects(store.bucketNamesForAccount(account), "bucketNamesForAccount");
    assertPlainObjects(store.s3GatewayEndpoints(account, region), "s3GatewayEndpoints");
    assertPlainObjects(ap.accessPoints(account), "accessPoints");
    assertPlainObjects(analyzer.analyzerFindings(account), "analyzerFindings");
    assertPlainObjects(await batch.batchJobs(account), "batchJobs");
    assertPlainObjects(events.eventHistory(account, "test-bucket"), "eventHistory");
    assertPlainObjects(metrics.requestMetrics(account, "test-bucket"), "requestMetrics");
    assertPlainObjects(multi.listMultipart(account, "test-bucket"), "listMultipart");
    assertPlainObjects(multi.multipartUsage(account), "multipartUsage");
    assertPlainObjects(config.accountSettings(account), "accountSettings");
    assertPlainObjects(exports.listExportTasks(account, region), "listExportTasks");
  });

  it("evaluates same-account access point defaults, peer delegation and explicit AP denies", async () => {
    const ap = await import("./s3-access-points"),
      config = await import("./s3-config");
    bucket();
    put();
    store.updateBucket(account, "test-bucket", { op: "block-public-access", settings: config.emptyBpa() });
    // Delegate bucket access to access points owned by this account.
    store.updateBucket(account, "test-bucket", {
      op: "policy",
      policy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: "*",
            Action: "s3:GetObject",
            Resource: "arn:rivan:s3:::test-bucket/*",
            Condition: { StringEquals: { "s3:DataAccessPointAccount": account.accountId } },
          },
        ],
      }),
    });
    const arn = `arn:rivan:s3:${region}:${account.accountId}:accesspoint/owner-point`;
    const point = ap.createAccessPoint(account, {
      name: "owner-point",
      bucket: "test-bucket",
      networkOrigin: "Internet",
      vpcId: null,
      blockPublicAccess: config.emptyBpa(),
      policy: null,
    });

    // 1. Owner via alias without AP policy -> allowed.
    signedIn(account);
    const ownerRes = await http.publicS3(
      new Request(`http://localhost/s3/${point.alias}/hello.txt`),
      point.alias,
      ["hello.txt"],
    );
    expect(ownerRes.status).toBe(200);
    expect(await ownerRes.text()).toBe("hello");

    // 2. Peer without AP policy -> denied.
    signedIn(other);
    const peerNoPolicy = await http.publicS3(
      new Request(`http://localhost/s3/${point.alias}/hello.txt`),
      point.alias,
      ["hello.txt"],
    );
    expect(peerNoPolicy.status).toBe(403);

    // 3. Peer with AP policy Allow + bucket delegation -> allowed.
    ap.updateAccessPoint(account, point.name, {
      policy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: other.accountId,
            Action: "s3:GetObject",
            Resource: `${arn}/object/*`,
          },
        ],
      }),
    });
    const peerWithPolicy = await http.publicS3(
      new Request(`http://localhost/s3/${point.alias}/hello.txt`),
      point.alias,
      ["hello.txt"],
    );
    expect(peerWithPolicy.status).toBe(200);
    expect(await peerWithPolicy.text()).toBe("hello");

    // 4. Explicit AP Deny for owner -> denied.
    ap.updateAccessPoint(account, point.name, {
      policy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Deny",
            Principal: account.accountId,
            Action: "s3:GetObject",
            Resource: `${arn}/object/*`,
          },
        ],
      }),
    });
    signedIn(account);
    const ownerDenied = await http.publicS3(
      new Request(`http://localhost/s3/${point.alias}/hello.txt`),
      point.alias,
      ["hello.txt"],
    );
    expect(ownerDenied.status).toBe(403);
  });

  it("handles system metadata case-insensitively, updates Content-Type and normalizes stored keys", async () => {
    bucket("test-bucket", true);
    signedIn(account);

    // Upload via HTTP headers.
    const uploadRes = await http.consoleS3(
      new Request("http://localhost/api/s3/buckets/test-bucket/objects?key=doc.txt", {
        method: "PUT",
        body: "body",
        headers: {
          "Content-Type": "text/plain",
          "Cache-Control": "max-age=60",
          "Content-Language": "en-US",
          "x-rivan-website-redirect-location": "/dest",
        },
      }),
      "objects",
      "test-bucket",
    );
    expect(uploadRes.status).toBe(200);
    const uploaded = await uploadRes.json();
    expect(uploaded.contentType).toBe("text/plain");
    expect(uploaded.systemMetadata).toEqual({
      "Cache-Control": "max-age=60",
      "Content-Language": "en-US",
      "x-amz-website-redirect-location": "/dest",
    });

    // Edit metadata with PascalCase keys including Content-Type.
    const editedPascal = await store.objectOperation(account, "test-bucket", {
      op: "metadata",
      key: "doc.txt",
      metadata: { env: "prod" },
      systemMetadata: {
        "Content-Type": "text/markdown",
        "Cache-Control": "no-cache",
        "Content-Disposition": "inline",
        "Content-Encoding": "identity",
        "Content-Language": "fr",
        Expires: "Wed, 21 Oct 2026 07:28:00 GMT",
        "X-Amz-Website-Redirect-Location": "/next",
      },
    });
    expect(editedPascal.contentType).toBe("text/markdown");
    expect(editedPascal.systemMetadata).toEqual({
      "Cache-Control": "no-cache",
      "Content-Disposition": "inline",
      "Content-Encoding": "identity",
      "Content-Language": "fr",
      Expires: "Wed, 21 Oct 2026 07:28:00 GMT",
      "x-amz-website-redirect-location": "/next",
    });
    expect("Content-Type" in editedPascal.systemMetadata).toBe(false);

    // GET and HEAD emit the headers.
    for (const method of ["GET", "HEAD"] as const) {
      const res = http.objectResponse(
        new Request("http://localhost/s3/test-bucket/doc.txt", { method }),
        store.rawObject("test-bucket", "doc.txt")!,
      );
      expect(res.headers.get("content-type")).toBe("text/markdown");
      expect(res.headers.get("cache-control")).toBe("no-cache");
      expect(res.headers.get("content-disposition")).toBe("inline");
      expect(res.headers.get("content-encoding")).toBe("identity");
      expect(res.headers.get("content-language")).toBe("fr");
      expect(res.headers.get("expires")).toBe("Wed, 21 Oct 2026 07:28:00 GMT");
      expect(res.headers.get("x-amz-website-redirect-location")).toBeNull();
    }

    // Edit metadata with lowercase keys including content-type.
    const editedLower = await store.objectOperation(account, "test-bucket", {
      op: "metadata",
      key: "doc.txt",
      metadata: {},
      systemMetadata: { "content-type": "application/json", "cache-control": "public, max-age=30" },
    });
    expect(editedLower.contentType).toBe("application/json");
    expect(editedLower.systemMetadata).toEqual({ "Cache-Control": "public, max-age=30" });

    // Copy with REPLACE and PascalCase Content-Type + Cache-Control.
    const copied = await store.objectOperation(account, "test-bucket", {
      op: "copy",
      key: "doc.txt",
      targetBucket: "test-bucket",
      targetKey: "copy.txt",
      metadataDirective: "REPLACE",
      metadata: { copied: "1" },
      systemMetadata: { "Content-Type": "text/csv", "Cache-Control": "max-age=5" },
    });
    expect(copied.contentType).toBe("text/csv");
    expect(copied.systemMetadata).toEqual({ "Cache-Control": "max-age=5" });

    // Legacy lowercase systemMetadata stored in SQLite is normalized on read.
    const raw = store.rawObject("test-bucket", "copy.txt")!;
    const rawDetails = JSON.parse(raw.details);
    rawDetails.systemMetadata = { "cache-control": "max-age=99", "content-language": "de" };
    db.prepare("UPDATE s3_objects SET details = ? WHERE id = ?").run(JSON.stringify(rawDetails), raw.id);
    expect(store.getObjectView(account, "test-bucket", "copy.txt")?.systemMetadata).toEqual({
      "Cache-Control": "max-age=99",
      "Content-Language": "de",
    });

    // Reject unknown system metadata keys.
    await expect(
      store.objectOperation(account, "test-bucket", {
        op: "metadata",
        key: "doc.txt",
        metadata: {},
        systemMetadata: { "X-Not-Allowed": "1" },
      }),
    ).rejects.toThrow("Invalid system metadata");
  });

  it("redacts BucketView configurations and cost/size for cross-account viewers and keeps PATCH owner-only", async () => {
    const config = await import("./s3-config");
    bucket("test-bucket", true);
    bucket("replica-bucket", true);
    bucket("logs-bucket", true);
    put("secret.txt", "top-secret-bytes");

    store.updateBucket(account, "test-bucket", { op: "block-public-access", settings: config.emptyBpa() });
    store.updateBucket(account, "test-bucket", { op: "object-ownership", objectOwnership: "ObjectWriter" });
    store.updateBucket(account, "test-bucket", { op: "tags", tags: [{ key: "env", value: "prod" }] });
    store.updateBucket(account, "test-bucket", {
      op: "encryption",
      encryption: { type: "SSE-KMS", kmsKeyArn: null, bucketKey: true },
    });
    store.updateBucket(account, "test-bucket", {
      op: "cors",
      cors: JSON.stringify([{ AllowedOrigins: ["https://example.com"], AllowedMethods: ["GET"] }]),
    });
    store.updateBucket(account, "test-bucket", {
      op: "website",
      website: { mode: "host", indexDocument: "index.html", errorDocument: "err.html", routingRules: [] },
    });
    store.updateBucket(account, "test-bucket", {
      op: "logging",
      logging: { targetBucket: "logs-bucket", targetPrefix: "logs/" },
    });
    store.updateBucket(account, "test-bucket", {
      op: "notifications",
      eventBridge: true,
      notifications: [
        {
          id: "n1",
          events: ["s3:ObjectCreated:*"],
          prefix: "",
          suffix: "",
          destination: { type: "SNS", arn: `arn:rivan:sns:${region}:${account.accountId}:topic` },
        },
      ],
    });
    store.updateBucket(account, "test-bucket", {
      op: "lifecycle",
      rules: [
        migrateLifecycle({
          id: "expire-old",
          prefix: "tmp/",
          enabled: true,
          expirationDays: 7,
          transitionToIaDays: null,
          noncurrentExpirationDays: null,
        }),
      ],
    });
    store.updateBucket(account, "test-bucket", {
      op: "replication",
      rules: [
        {
          id: "rep-1",
          priority: 1,
          enabled: true,
          filter: { prefix: "", tags: [] },
          destinationBucket: "replica-bucket",
          destinationAccountId: account.accountId,
          storageClass: null,
          replicateDeleteMarkers: false,
          ownerOverride: false,
          rtc: true,
        },
      ],
    });
    store.updateBucket(account, "test-bucket", {
      op: "inventory",
      configs: [
        {
          id: "inv-1",
          enabled: true,
          prefix: "",
          destinationBucket: "logs-bucket",
          destinationPrefix: "inv/",
          frequency: "Daily",
          includedVersions: "Current",
          format: "CSV",
          fields: ["Size"],
          lastDeliveredAt: null,
        },
      ],
    });
    store.updateBucket(account, "test-bucket", {
      op: "intelligent-tiering",
      configs: [
        {
          id: "tier-1",
          enabled: true,
          filter: { prefix: "", tags: [] },
          archiveAccessDays: 90,
          deepArchiveAccessDays: 180,
        },
      ],
    });
    store.updateBucket(account, "test-bucket", { op: "transfer-acceleration", status: "Enabled" });
    store.updateBucket(account, "test-bucket", { op: "requester-pays", enabled: true });

    // Grant only s3:ListBucket to other.
    store.updateBucket(account, "test-bucket", {
      op: "policy",
      policy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: other.accountId,
            Action: "s3:ListBucket",
            Resource: "arn:rivan:s3:::test-bucket",
          },
        ],
      }),
    });

    const ownerView = store.getBucketView(account, "test-bucket")!;
    expect(ownerView.isOwner).toBe(true);
    expect(ownerView.sizeBytes).toBeGreaterThan(0);
    expect(ownerView.hourlyRate).toBeGreaterThan(0);
    expect(ownerView.policy).not.toBeNull();
    expect(ownerView.replicationRules).toHaveLength(1);

    const peerView = store.getBucketView(other, "test-bucket")!;
    expect(peerView.isOwner).toBe(false);
    expect(peerView.policy).toBeNull();
    expect(peerView.cors).toBeNull();
    expect(peerView.acl.grants).toEqual([]);
    expect(peerView.replicationRules).toEqual([]);
    expect(peerView.replicationMetrics).toEqual([]);
    expect(peerView.inventoryConfigs).toEqual([]);
    expect(peerView.logging).toBeNull();
    expect(peerView.notifications).toEqual([]);
    expect(peerView.eventBridge).toBe(false);
    expect(peerView.lifecycleRules).toEqual([]);
    expect(peerView.website).toBeNull();
    expect(peerView.websiteUrl).toBeNull();
    expect(peerView.encryption).toEqual({ type: "SSE-S3", kmsKeyArn: null, bucketKey: false });
    expect(peerView.objectLock).toEqual({ enabled: false, defaultRetention: null });
    expect(peerView.tags).toEqual([]);
    expect(peerView.versioning).toBe("Unversioned");
    expect(peerView.objectOwnership).toBe("BucketOwnerEnforced");
    expect(peerView.transferAcceleration).toBeNull();
    expect(peerView.requesterPays).toBe(false);
    expect(peerView.intelligentTiering).toEqual([]);
    expect(peerView.metricsConfigs).toEqual([]);
    expect(peerView.blockPublicAccess).toEqual(DEFAULT_BPA);
    expect(peerView.effectiveBlockPublicAccess).toEqual(DEFAULT_BPA);
    expect(peerView.sizeBytes).toBe(0);
    expect(peerView.hourlyRate).toBe(0);
    expect(peerView.objectCount).toBe(0);
    expect(peerView.versionCount).toBe(0);

    // Grant specific Get* actions and confirm only those become visible while cost/size stay hidden.
    store.updateBucket(account, "test-bucket", {
      op: "policy",
      policy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: other.accountId,
            Action: [
              "s3:ListBucket",
              "s3:GetBucketVersioning",
              "s3:GetBucketTagging",
              "s3:GetBucketCORS",
              "s3:GetAccelerateConfiguration",
            ],
            Resource: "arn:rivan:s3:::test-bucket",
          },
        ],
      }),
    });
    const selective = store.getBucketView(other, "test-bucket")!;
    expect(selective.isOwner).toBe(false);
    expect(selective.versioning).toBe("Enabled");
    expect(selective.tags).toEqual([{ key: "env", value: "prod" }]);
    expect(selective.cors).not.toBeNull();
    expect(selective.transferAcceleration).toBe("Enabled");
    expect(selective.policy).toBeNull();
    expect(selective.replicationRules).toEqual([]);
    expect(selective.logging).toBeNull();
    expect(selective.sizeBytes).toBe(0);
    expect(selective.hourlyRate).toBe(0);

    // Even with s3:* policy, sizeBytes/hourlyRate stay 0 and PATCH management stays owner-only.
    store.updateBucket(account, "test-bucket", {
      op: "policy",
      policy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: other.accountId,
            Action: "s3:*",
            Resource: ["arn:rivan:s3:::test-bucket", "arn:rivan:s3:::test-bucket/*"],
          },
        ],
      }),
    });
    const wildcard = store.getBucketView(other, "test-bucket")!;
    expect(wildcard.isOwner).toBe(false);
    expect(wildcard.policy).not.toBeNull();
    expect(wildcard.replicationRules).toHaveLength(1);
    expect(wildcard.sizeBytes).toBe(0);
    expect(wildcard.hourlyRate).toBe(0);
    signedIn(other);
    const patchRes = await http.consoleS3(
      new Request("http://localhost/api/s3/buckets/test-bucket", {
        method: "PATCH",
        body: JSON.stringify({ op: "tags", tags: [{ key: "hack", value: "1" }] }),
      }),
      "bucket",
      "test-bucket",
    );
    expect(patchRes.status).toBe(404);
    expect(store.getBucketView(account, "test-bucket")!.tags).toEqual([{ key: "env", value: "prod" }]);
  });

  it("writes Batch Operations completion reports using AWS key layout and manifest.json", async () => {
    const batch = await import("./s3-batch");
    bucket();
    put("item.txt", "data");
    bucket("report-bucket");

    for (const [inputPrefix, expectedRoot] of [
      ["reports", "reports/"],
      ["/reports//", "reports/"],
      ["", ""],
    ] as const) {
      const job = batch.createBatchJob(account, {
        region,
        description: `Report test ${inputPrefix}`,
        priority: 1,
        requireConfirmation: false,
        operation: { type: "ReplaceTags", tags: [{ key: "batch", value: "ok" }] },
        manifest: {
          type: "Generated",
          bucket: "test-bucket",
          prefix: "",
          includedVersions: "Current",
          storageClasses: [],
          createdAfter: null,
          createdBefore: null,
          replicationStatus: null,
        },
        report: { bucket: "report-bucket", prefix: inputPrefix, scope: "AllTasks" },
      });
      const completed = (await batch.batchJobs(account)).find((j) => j.id === job.id)!;
      expect(completed.status).toBe("Complete");
      const escapedRoot = expectedRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      expect(completed.reportKey).toMatch(
        new RegExp(`^${escapedRoot}job-${job.id}/results/[0-9a-f-]+\\.csv$`),
      );
      const manifestKey = `${expectedRoot}job-${job.id}/manifest.json`;
      const manifestRow = store.rawObject("report-bucket", manifestKey);
      expect(manifestRow).not.toBeNull();
      const manifest = JSON.parse(await storedText(manifestRow!));
      expect(manifest.Format).toBe("Report_CSV_20180820");
      expect(manifest.Results[0]).toMatchObject({
        Bucket: "report-bucket",
        Key: completed.reportKey,
        TaskExecutionStatus: "all",
      });
    }
  });

  it("allows owner presigned URLs on Requester Pays buckets and logs effective requester", async () => {
    const config = await import("./s3-config");
    bucket();
    bucket("logs-bucket");
    put("paid.txt", "hello");
    store.updateBucket(account, "test-bucket", {
      op: "logging",
      logging: { targetBucket: "logs-bucket", targetPrefix: "access/" },
    });
    store.updateBucket(account, "test-bucket", { op: "requester-pays", enabled: true });

    // Owner generates a presigned URL; anonymous caller uses it without x-amz-request-payer.
    signedIn(account);
    const presignRes = await http.consoleS3(
      new Request("http://localhost/api/s3/presign", {
        method: "POST",
        body: JSON.stringify({ bucket: "test-bucket", key: "paid.txt", method: "GET", expiresInSeconds: 120 }),
      }),
      "presign",
    );
    expect(presignRes.status).toBe(200);
    const { url: ownerPresigned } = await presignRes.json();

    vi.mocked(getAccount).mockResolvedValue(null);
    const ownerDownload = await http.publicS3(new Request(ownerPresigned), "test-bucket", ["paid.txt"]);
    expect(ownerDownload.status).toBe(200);
    expect(await ownerDownload.text()).toBe("hello");
    // Owner is billed (not rejected).
    expect(
      db.prepare("SELECT amount FROM usage_records WHERE account_id = ? AND service = 'S3'").get(account.id),
    ).toMatchObject({ amount: expect.any(Number) });

    // Anonymous non-presigned request still gets 403 and logs "-" as requester.
    const anonRes = await http.publicS3(
      new Request("http://localhost/s3/test-bucket/paid.txt"),
      "test-bucket",
      ["paid.txt"],
    );
    expect(anonRes.status).toBe(403);

    // Cross-account presigned URL requires x-amz-request-payer: requester and logs peer signer.
    store.updateBucket(account, "test-bucket", { op: "block-public-access", settings: config.emptyBpa() });
    store.updateBucket(account, "test-bucket", { op: "policy", policy: sharedPolicy() });
    signedIn(other);
    const peerPresignRes = await http.consoleS3(
      new Request("http://localhost/api/s3/presign", {
        method: "POST",
        body: JSON.stringify({ bucket: "test-bucket", key: "paid.txt", method: "GET", expiresInSeconds: 120 }),
      }),
      "presign",
    );
    const { url: peerPresigned } = await peerPresignRes.json();
    vi.mocked(getAccount).mockResolvedValue(null);
    expect((await http.publicS3(new Request(peerPresigned), "test-bucket", ["paid.txt"])).status).toBe(403);
    const peerDownload = await http.publicS3(
      new Request(peerPresigned, { headers: { "x-amz-request-payer": "requester" } }),
      "test-bucket",
      ["paid.txt"],
    );
    expect(peerDownload.status).toBe(200);
    expect(await peerDownload.text()).toBe("hello");

    // Session-authenticated request (without presign) logs the session account.
    signedIn(account);
    const sessionRes = await http.publicS3(
      new Request("http://localhost/s3/test-bucket/paid.txt"),
      "test-bucket",
      ["paid.txt"],
    );
    expect(sessionRes.status).toBe(200);

    // Flush server access logs and verify requester field for presigned, session and anonymous calls.
    vi.advanceTimersByTime(60_000);
    store.settleS3(account);
    const logRows = store.objects("logs-bucket");
    expect(logRows.length).toBeGreaterThanOrEqual(1);
    const logText = (await Promise.all(logRows.map(storedText))).join("\n");
    const lines = logText.trim().split("\n");
    const requesters = lines.map((line) => line.split(" ")[5]);
    expect(requesters).toEqual([
      account.accountId,
      "-",
      other.accountId,
      other.accountId,
      account.accountId,
    ]);
    expect(requesters).not.toContain("anonymous");
  });

  it("guards settleS3 re-entrancy per account without skipping other accounts", () => {
    bucket();
    bucket("other-bucket", false, other);
    put("a.txt", "owner-data");
    store.putObjectFromBuffer(other, "other-bucket", "b.txt", "other-data");
    store.updateBucket(other, "other-bucket", {
      op: "lifecycle",
      rules: [
        migrateLifecycle({
          id: "expire-other",
          prefix: "",
          enabled: true,
          expirationDays: 1,
          transitionToIaDays: null,
          noncurrentExpirationDays: null,
        }),
      ],
    });
    vi.advanceTimersByTime(86400_000);

    // While settleS3(account) is running (between transaction commit and settle completion),
    // synchronously trigger both a re-entrant settleS3(account) and a settleS3(other):
    // account re-entry must be skipped while other must still settle.
    const originalPrepare = db.prepare.bind(db);
    let injected = false;
    const spy = vi.spyOn(db, "prepare").mockImplementation((sql: string) => {
      if (!injected && sql.includes("FROM s3_multipart WHERE bucket = ?")) {
        injected = true;
        store.settleS3(account);
        store.settleS3(other);
      }
      return originalPrepare(sql);
    });
    try {
      store.settleS3(account);
    } finally {
      spy.mockRestore();
    }
    expect(injected).toBe(true);
    expect(store.rawObject("other-bucket", "b.txt")).toBeNull();
  });
});
