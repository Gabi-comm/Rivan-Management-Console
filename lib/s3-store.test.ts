import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { getRouteMatcher } from "next/dist/shared/lib/router/utils/route-matcher";
import { getRouteRegex } from "next/dist/shared/lib/router/utils/route-regex";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_BPA, validateBucketName } from "./s3-validation";
import { parsePolicy, policyAllows, isPublicPolicy } from "./s3-policy";
import { presignUrl, signObject, verifyPresign } from "./s3-presign";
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
const put = (key = "hello.txt", body = "hello") => store.putObjectFromBuffer(account, "test-bucket", key, body);
const meters = () =>
  db.prepare("SELECT * FROM resources WHERE service = 'S3' AND stopped_at IS NULL").all() as {
    id: string;
    hourly_rate: number;
    type: string;
  }[];
const files = () =>
  readdirSync(storage.storageRoot(), { recursive: true }).filter(
    f => typeof f === "string" && /[a-f0-9]{48}(\.tmp)?$/.test(f),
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
    database => database.name === "main",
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
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-28T10:00:00Z"));
  process.env.S3_MAX_OBJECT_MB = "100";
  process.env.S3_ACCOUNT_QUOTA_MB = "1024";
  for (const table of [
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
    name => {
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
    const marker = store.deleteObjects(account, "test-bucket", { objects: [{ key: "hello.txt" }] }).deleted[0];
    expect(marker.deleteMarker).toBe(true);
    expect(store.getObjectView(account, "test-bucket", "hello.txt")!.deleteMarker).toBe(true);
    store.deleteObjects(account, "test-bucket", { objects: [{ key: "hello.txt", versionId: marker.versionId }] });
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
    const marker = store.deleteObjects(account, "test-bucket", { objects: [{ key: "hello.txt" }] }).deleted[0];
    expect(marker).toMatchObject({ versionId: null, deleteMarker: true });
    store.deleteObjects(account, "test-bucket", { objects: [{ key: "hello.txt", versionId: null }] });
    expect(store.getObjectView(account, "test-bucket", "hello.txt")!.versionId).toBe(version.versionId);
    store.updateBucket(account, "test-bucket", { op: "versioning", status: "Enabled" });
    expect(store.getBucketView(account, "test-bucket")!.versioning).toBe("Enabled");
  });
  it("never suspends an unversioned bucket directly", () => {
    bucket();
    expect(() => store.updateBucket(account, "test-bucket", { op: "versioning", status: "Suspended" })).toThrow(
      "Enable",
    );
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
    expect(readFileSync(storage.filePath(row.file_id!), "utf8")).toBe("onetwo");
    expect(storage.filePath(row.file_id!)).toContain(join(directory, "bytes"));
    expect(() => storage.filePath("../../bad")).toThrow();
  });
  it("cleans partial files on size and quota aborts", async () => {
    bucket();
    const before = files().length;
    process.env.S3_MAX_OBJECT_MB = String(8 / 1024 ** 2);
    await expect(store.putObjectStream(account, "test-bucket", "big", stream("1234", "56789"))).rejects.toMatchObject({
      status: 413,
    });
    expect(files()).toHaveLength(before);
    process.env.S3_MAX_OBJECT_MB = "100";
    process.env.S3_ACCOUNT_QUOTA_MB = String(5 / 1024 ** 2);
    await expect(store.putObjectStream(account, "test-bucket", "big", stream("123", "456"))).rejects.toMatchObject({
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
    await expect(store.putObjectStream(account, "test-bucket", "bad", body)).rejects.toThrow("connection lost");
    expect(files()).toHaveLength(before);
  });
  it("quota counts all versions, but allows replacing a null version at quota", async () => {
    bucket();
    process.env.S3_ACCOUNT_QUOTA_MB = String(5 / 1024 ** 2);
    put("hello.txt", "12345");
    await store.putObjectStream(account, "test-bucket", "hello.txt", stream("54321"));
    store.updateBucket(account, "test-bucket", { op: "versioning", status: "Enabled" });
    await expect(store.putObjectStream(account, "test-bucket", "hello.txt", stream("x"))).rejects.toMatchObject({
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
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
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
      store.putObjectStream(account, "test-bucket", "a", stream("a"), { storageClass: "INVALID" as "STANDARD" }),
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
    expect(store.rawObject("test-bucket", "hello.txt")!.file_id).toBe(source.file_id);
    expect(meters().some(m => m.type.includes("Glacier"))).toBe(true);
    await expect(
      store.objectOperation(other, "test-bucket", {
        op: "copy",
        key: "hello.txt",
        targetBucket: "target-bucket",
        targetKey: "copy",
      }),
    ).rejects.toMatchObject({ status: 404 });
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
    expect(p1.objects.map(o => o.key)).toEqual(["a"]);
    expect(p1.folders).toEqual([{ prefix: "dir/", name: "dir" }]);
    const p2 = store.listObjects(account, "test-bucket", { limit: 2, token: p1.nextToken });
    expect(p2.objects.map(o => o.key)).toEqual(["e", "p%_a"]);
    expect(p2.nextToken).toBeNull();
    expect(store.listObjects(account, "test-bucket", { prefix: "dir/" }).objects).toHaveLength(2);
    expect(store.listObjects(account, "test-bucket", { prefix: "p%_" }).objects.map(o => o.key)).toEqual(["p%_a"]);
    expect(
      store.listObjects(account, "test-bucket", { versions: true }).objects.filter(o => o.key === "a"),
    ).toHaveLength(2);
    expect(() => store.listObjects(account, "test-bucket", { prefix: "other", token: p1.nextToken })).toThrow("token");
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
    expect(db.prepare("SELECT COUNT(*) AS n FROM resources WHERE service = 'S3'").get()).toMatchObject({ n: 1 });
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
      publicPolicy([{ Effect: "Deny", Principal: "*", Action: "s3:*", Resource: "arn:rivan:s3:::test-bucket/*" }]),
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
    expect(isPublicPolicy(ip)).toBe(true);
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
    expect(policyAllows(principal, "s3:GetObject", "test-bucket", "hello", "local", false, other.accountId)).toBe(true);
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
      expect(() => store.updateBucket(account, "test-bucket", { op: "policy", policy })).toThrow("blockPublicPolicy");
      expect(store.getBucketView(account, "test-bucket")!.policy).toBeNull();
      store.updateBucket(account, "test-bucket", {
        op: "block-public-access",
        settings: { ...DEFAULT_BPA, blockPublicPolicy: false, restrictPublicBuckets: false },
      });
    }
    store.updateBucket(account, "test-bucket", { op: "policy", policy });
    expect(store.getBucketView(account, "test-bucket")!.access).toBe(publicGrant ? "Public" : "Objects can be public");
  });
  it.each([
    ["Action", { Action: "s3:Unsupported" }],
    ["Resource", { Resource: "arn:rivan:s3:::other-bucket/*" }],
    ["Condition", { Condition: { StringEquals: { "aws:SourceIp": "10.0.0.0/8" } } }],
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
    expect(() => store.updateBucket(account, "test-bucket", { op: "policy", policy: publicPolicy() })).toThrow(
      "blockPublicPolicy",
    );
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
    put();
    store.updateBucket(account, "test-bucket", {
      op: "lifecycle",
      rules: [{ ...rule, transitionToIaDays: 1, expirationDays: 2 }],
    });
    vi.advanceTimersByTime(86400_000);
    expect(store.getObjectView(account, "test-bucket", "hello.txt")!.storageClass).toBe("STANDARD_IA");
    expect(meters()[0].type).toContain("Standard-IA");
    vi.advanceTimersByTime(86400_000);
    expect(store.getObjectView(account, "test-bucket", "hello.txt")).toBeNull();
    expect(meters()).toHaveLength(0);
  });
  it("creates versioned markers and deletes noncurrent versions by noncurrent_since", () => {
    bucket("test-bucket", true);
    put();
    store.updateBucket(account, "test-bucket", {
      op: "lifecycle",
      rules: [{ ...rule, expirationDays: 1, noncurrentExpirationDays: 1 }],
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
      expect(() => store.updateBucket(account, "test-bucket", { op: "lifecycle", rules })).toThrow();
    }
  });
});
describe("public and website response security", () => {
  it.each(["../../etc/passwd", "a/./b", "a/../b", ".", "..", "a/./%2E", "space /./üñ%20", "%2E", "100%"])(
    "round-trips %s through URL parsing, Next catch-all decoding and signed GET/PUT",
    async key => {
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
        (await publicPut(new Request(upload.url, { method: "PUT", body: "updated" }), context(upload.url))).status,
      ).toBe(200);
      expect(store.getObjectView(account, "test-bucket", key)!.sizeBytes).toBe(7);
    },
  );
  it("redirects readable website directory indexes, preserving path encoding", async () => {
    bucket();
    put("site name/index.html", "directory index");
    store.updateBucket(account, "test-bucket", {
      op: "website",
      website: { indexDocument: "index.html", errorDocument: null },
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
      http.objectResponse(new Request("http://localhost", { headers: { "if-none-match": row.etag } }), row).status,
    ).toBe(304);
    expect(http.objectResponse(new Request("http://localhost", { headers: { range: "bytes=100-" } }), row).status).toBe(
      416,
    );
    const suffix = http.objectResponse(new Request("http://localhost", { headers: { range: "bytes=-2" } }), row);
    expect(await suffix.text()).toBe("89");
  });
  it("denies anonymous access by default, supports GET/PUT presigns, and renders public website errors safely", async () => {
    bucket();
    put("index.html", "<script>alert(1)</script>");
    expect(
      (await http.publicS3(new Request("http://localhost/s3/test-bucket/index.html"), "test-bucket", ["index.html"]))
        .status,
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
      website: { indexDocument: "index.html", errorDocument: "error.html" },
    });
    put("error.html", "Missing");
    const index = await http.publicS3(new Request("http://localhost/s3-website/test-bucket/"), "test-bucket", [], true);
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
    store.updateBucket(account, "test-bucket", { op: "block-public-access", settings: DEFAULT_BPA });
    expect(
      (await http.publicS3(new Request("http://localhost/s3-website/test-bucket/"), "test-bucket", [], true)).status,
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
  it("writes an honest flow log using instance IPs and group ports and keeps rivan-logs", () => {
    bucket();
    const { vpcId } = vpc.createVpc(account, region, { ...defaultInput(region), mode: "vpc-only", name: "lab" });
    db.prepare(
      `INSERT INTO vpc_resources (id, account_id, region, type, name, vpc_id, state, data, created_at)
       VALUES ('sg-test', ?, ?, 'sg' , 'web' , ?, 'available' , ?, ?)`,
    ).run(account.id, region, vpcId, JSON.stringify({ inbound: [{ port: "443", protocol: "TCP" }] }), Date.now());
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
    const body = readFileSync(storage.filePath(object.file_id!), "utf8");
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
      expect(e).toMatchObject({ errors: { destinationName: "Choose an existing S3 bucket owned by this account." } });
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
    expect(JSON.parse(readFileSync(storage.filePath(row.file_id!), "utf8"))).toMatchObject({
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
    const fetchMock = vi.fn(async () => new Response(dump, { headers: { "Content-Type": "application/gzip" } }));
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
    expect(readFileSync(storage.filePath(row.file_id!))).toEqual(dump);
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
