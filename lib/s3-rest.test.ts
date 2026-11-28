import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupRestHarness, xmlAll, xmlText } from "./test/s3-rest-harness";

let h: Awaited<ReturnType<typeof setupRestHarness>>;
beforeAll(async () => {
  h = await setupRestHarness();
});
afterAll(async () => {
  await h.teardown();
});

const md5 = (s: string) => createHash("md5").update(s).digest("base64");
const createBucket = (name: string, as: "a" | "b" = "a", region = "ap-southeast-1") =>
  h.call("PUT", `/${name}`, {
    as,
    body: `<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>${region}</LocationConstraint></CreateBucketConfiguration>`,
  });

describe("service and bucket operations", () => {
  it("creates, lists, heads, locates and deletes buckets", async () => {
    expect((await createBucket("rest-core")).status).toBe(200);
    const again = await createBucket("rest-core");
    expect(again.status).toBe(409);
    expect(xmlText(again.text, "Code")).toBe("BucketAlreadyOwnedByYou");
    expect(xmlText((await createBucket("rest-core", "b")).text, "Code")).toBe("BucketAlreadyExists");
    const list = await h.call("GET", "/");
    expect(list.status).toBe(200);
    expect(xmlAll(list.text, "Name")).toContain("rest-core");
    expect(xmlAll((await h.call("GET", "/", { as: "b" })).text, "Name")).not.toContain("rest-core");
    const head = await h.call("HEAD", "/rest-core");
    expect(head.status).toBe(200);
    expect(head.headers["x-amz-bucket-region"]).toBe("ap-southeast-1");
    expect((await h.call("HEAD", "/rest-core", { as: "b" })).status).toBe(403);
    expect((await h.call("HEAD", "/no-such-bucket-x")).status).toBe(404);
    expect(xmlText((await h.call("GET", "/rest-core?location")).text, "LocationConstraint")).toBe("ap-southeast-1");
    expect((await h.call("DELETE", "/rest-core", { as: "b" })).status).toBe(403);
    expect((await h.call("DELETE", "/rest-core")).status).toBe(204);
    expect((await h.call("HEAD", "/rest-core")).status).toBe(404);
  });

  it("rejects anonymous bucket listing and creation, and bad signatures", async () => {
    expect((await h.call("GET", "/", { as: "anonymous" })).status).toBe(403);
    expect((await h.call("PUT", "/anon-bucket", { as: "anonymous" })).status).toBe(403);
    const bad = await h.call("GET", "/", { tamperSignature: true });
    expect(bad.status).toBe(403);
    expect(xmlText(bad.text, "Code")).toBe("SignatureDoesNotMatch");
  });

  it("records access key last use", async () => {
    await h.call("GET", "/");
    const { listAccessKeys } = await import("./access-keys");
    expect(listAccessKeys(h.accounts.a.id)[0].lastUsed?.service).toBe("s3");
  });
});

describe("objects", () => {
  beforeAll(async () => {
    await createBucket("rest-objects");
  });

  it("puts, heads, gets with ranges and conditionals, and deletes", async () => {
    const put = await h.call("PUT", "/rest-objects/dir/hello world.txt", {
      body: "hello world",
      headers: { "content-type": "text/plain", "x-amz-meta-color": "blue", "x-amz-tagging": "a=1&b=2" },
    });
    expect(put.status).toBe(200);
    const etag = put.headers.ETag;
    expect(etag).toBe(`"${createHash("md5").update("hello world").digest("hex")}"`);
    const head = await h.call("HEAD", "/rest-objects/dir/hello world.txt");
    expect(head.status).toBe(200);
    expect(head.headers["Content-Length"]).toBe("11");
    expect(head.headers["x-amz-meta-color"]).toBe("blue");
    expect(head.headers["x-amz-tagging-count"]).toBe("2");
    expect(head.body.length).toBe(0);
    const get = await h.call("GET", "/rest-objects/dir/hello world.txt");
    expect(get.text).toBe("hello world");
    const range = await h.call("GET", "/rest-objects/dir/hello world.txt", { headers: { range: "bytes=6-" } });
    expect(range.status).toBe(206);
    expect(range.text).toBe("world");
    expect(range.headers["Content-Range"]).toBe("bytes 6-10/11");
    expect((await h.call("GET", "/rest-objects/dir/hello world.txt", { headers: { range: "bytes=50-60" } })).status).toBe(416);
    expect((await h.call("GET", "/rest-objects/dir/hello world.txt", { headers: { "if-none-match": etag } })).status).toBe(304);
    expect((await h.call("GET", "/rest-objects/dir/hello world.txt", { headers: { "if-match": '"nope"' } })).status).toBe(412);
    expect((await h.call("DELETE", "/rest-objects/dir/hello world.txt")).status).toBe(204);
    const missing = await h.call("GET", "/rest-objects/dir/hello world.txt");
    expect(missing.status).toBe(404);
    expect(xmlText(missing.text, "Code")).toBe("NoSuchKey");
  });

  it("rejects a payload whose hash does not match", async () => {
    const r = await h.call("PUT", "/rest-objects/tampered", {
      body: "abc",
      headers: { "x-amz-content-sha256": createHash("sha256").update("abd").digest("hex") },
    });
    expect(r.status).toBe(400);
    expect(xmlText(r.text, "Code")).toBe("XAmzContentSHA256Mismatch");
    expect((await h.call("HEAD", "/rest-objects/tampered")).status).toBe(404);
  });

  it("omits whole-object checksum headers on partial reads", async () => {
    await h.call("PUT", "/rest-objects/checksummed", { body: "0123456789", headers: { "x-amz-sdk-checksum-algorithm": "SHA256" } });
    const full = await h.call("GET", "/rest-objects/checksummed", { headers: { "x-amz-checksum-mode": "ENABLED" } });
    expect(full.headers["x-amz-checksum-sha256"]).toBeTruthy();
    const conditional = await h.call("GET", "/rest-objects/checksummed", { headers: { "x-amz-checksum-mode": "ENABLED", "if-none-match": full.headers.ETag } });
    expect(conditional.status).toBe(304);
    expect(conditional.headers["x-amz-checksum-sha256"]).toBeUndefined();
    const range = await h.call("GET", "/rest-objects/checksummed", { headers: { "x-amz-checksum-mode": "ENABLED", range: "bytes=2-5" } });
    expect(range.status).toBe(206);
    expect(range.text).toBe("2345");
    expect(range.headers["x-amz-checksum-sha256"]).toBeUndefined();
    await h.call("DELETE", "/rest-objects/checksummed");
  });

  it("lists v2 with delimiter, prefix, pagination and v1 markers", async () => {
    for (const k of ["a/1", "a/2", "b/1", "c", "d"]) await h.call("PUT", `/rest-objects/${k}`, { body: k });
    const top = await h.call("GET", "/rest-objects?list-type=2&delimiter=%2F");
    expect(xmlAll(top.text, "Prefix").filter((p) => p)).toEqual(["a/", "b/"]);
    expect(xmlAll(top.text, "Key")).toEqual(["c", "d"]);
    const flat = await h.call("GET", "/rest-objects?list-type=2&max-keys=2");
    expect(xmlAll(flat.text, "Key")).toEqual(["a/1", "a/2"]);
    expect(xmlText(flat.text, "IsTruncated")).toBe("true");
    const token = xmlText(flat.text, "NextContinuationToken")!;
    const next = await h.call("GET", `/rest-objects?list-type=2&max-keys=2&continuation-token=${encodeURIComponent(token)}`);
    expect(xmlAll(next.text, "Key")).toEqual(["b/1", "c"]);
    const prefixed = await h.call("GET", "/rest-objects?list-type=2&prefix=a%2F");
    expect(xmlAll(prefixed.text, "Key")).toEqual(["a/1", "a/2"]);
    const v1 = await h.call("GET", "/rest-objects?marker=b%2F1");
    expect(xmlAll(v1.text, "Key")).toEqual(["c", "d"]);
    expect((await h.call("GET", "/rest-objects?list-type=2", { as: "b" })).status).toBe(403);
  });

  it("copies objects with metadata directives and deletes in batches", async () => {
    await h.call("PUT", "/rest-objects/src", { body: "copy me", headers: { "x-amz-meta-x": "1" } });
    const copy = await h.call("PUT", "/rest-objects/dst", { headers: { "x-amz-copy-source": "/rest-objects/src" } });
    expect(copy.status).toBe(200);
    expect(xmlText(copy.text, "ETag")).toBeTruthy();
    expect((await h.call("HEAD", "/rest-objects/dst")).headers["x-amz-meta-x"]).toBe("1");
    const replaced = await h.call("PUT", "/rest-objects/dst2", {
      headers: { "x-amz-copy-source": "/rest-objects/src", "x-amz-metadata-directive": "REPLACE", "x-amz-meta-y": "2" },
    });
    expect(replaced.status).toBe(200);
    const head = await h.call("HEAD", "/rest-objects/dst2");
    expect(head.headers["x-amz-meta-y"]).toBe("2");
    expect(head.headers["x-amz-meta-x"]).toBeUndefined();
    const encrypted = await h.call("PUT", "/rest-objects/encrypted-copy", { headers: { "x-amz-copy-source": "/rest-objects/src", "x-amz-server-side-encryption": "aws:kms", "x-amz-checksum-algorithm": "SHA256" } });
    expect(encrypted.status, encrypted.text).toBe(200);
    const encryptedHead = await h.call("HEAD", "/rest-objects/encrypted-copy", { headers: { "x-amz-checksum-mode": "ENABLED" } });
    expect(encryptedHead.headers["x-amz-server-side-encryption"]).toBe("aws:kms");
    expect(encryptedHead.headers["x-amz-checksum-sha256"]).toBe(createHash("sha256").update("copy me").digest("base64"));
    expect((await h.call("PUT", "/rest-objects/src", { headers: { "x-amz-copy-source": "/rest-objects/src" } })).status).toBe(400);
    const body = `<Delete><Object><Key>dst</Key></Object><Object><Key>dst2</Key></Object></Delete>`;
    const del = await h.call("POST", "/rest-objects?delete", { body, headers: { "content-md5": md5(body) } });
    expect(del.status).toBe(200);
    expect(xmlAll(del.text, "Key")).toEqual(["dst", "dst2"]);
    expect((await h.call("HEAD", "/rest-objects/dst")).status).toBe(404);
  });

  it("denies cross-account object access until a bucket policy allows it", async () => {
    await h.call("PUT", "/rest-objects/shared.txt", { body: "shared" });
    expect((await h.call("GET", "/rest-objects/shared.txt", { as: "b" })).status).toBe(403);
    const store = await import("./s3-store");
    store.updateBucket(h.accounts.a, "rest-objects", {
      op: "policy",
      policy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { AWS: `arn:rivan:iam::${h.accounts.b.accountId}:root` },
            Action: "s3:GetObject",
            Resource: "arn:rivan:s3:::rest-objects/*",
          },
        ],
      }),
    });
    expect((await h.call("GET", "/rest-objects/shared.txt", { as: "b" })).text).toBe("shared");
    expect((await h.call("PUT", "/rest-objects/shared.txt", { as: "b", body: "x" })).status).toBe(403);
    expect((await h.call("GET", "/rest-objects/shared.txt", { as: "anonymous" })).status).toBe(403);
  });
});

describe("versioning-aware listing and deletes", () => {
  it("lists versions and delete markers", async () => {
    await createBucket("rest-versions");
    const store = await import("./s3-store");
    store.updateBucket(h.accounts.a, "rest-versions", { op: "versioning", status: "Enabled" });
    const v1 = (await h.call("PUT", "/rest-versions/k", { body: "1" })).headers["x-amz-version-id"];
    const v2 = (await h.call("PUT", "/rest-versions/k", { body: "2" })).headers["x-amz-version-id"];
    expect(v1).not.toBe(v2);
    const del = await h.call("DELETE", "/rest-versions/k");
    expect(del.headers["x-amz-delete-marker"]).toBe("true");
    const gone = await h.call("GET", "/rest-versions/k");
    expect(gone.status).toBe(404);
    expect(gone.headers["x-amz-delete-marker"]).toBe("true");
    expect((await h.call("GET", `/rest-versions/k?versionId=${v1}`)).text).toBe("1");
    const versions = await h.call("GET", "/rest-versions?versions");
    expect(xmlAll(versions.text, "VersionId").sort()).toEqual([del.headers["x-amz-version-id"], v2, v1].sort());
    expect(versions.text).toContain("<DeleteMarker>");
    expect((await h.call("DELETE", `/rest-versions/k?versionId=${del.headers["x-amz-version-id"]}`)).status).toBe(204);
    expect((await h.call("GET", "/rest-versions/k")).text).toBe("2");
  });
});

describe("multipart uploads", () => {
  it("creates, uploads, lists, completes and aborts", async () => {
    await createBucket("rest-multipart");
    const init = await h.call("POST", "/rest-multipart/big.bin?uploads");
    expect(init.status).toBe(200);
    const uploadId = xmlText(init.text, "UploadId")!;
    const part1 = Buffer.alloc(5 * 1024 * 1024, 1);
    const p1 = await h.call("PUT", `/rest-multipart/big.bin?partNumber=1&uploadId=${uploadId}`, { body: part1 });
    const p2 = await h.call("PUT", `/rest-multipart/big.bin?partNumber=2&uploadId=${uploadId}`, { body: "tail" });
    expect(p1.status).toBe(200);
    const uploads = await h.call("GET", "/rest-multipart?uploads");
    expect(xmlText(uploads.text, "UploadId")).toBe(uploadId);
    const parts = await h.call("GET", `/rest-multipart/big.bin?uploadId=${uploadId}`);
    expect(xmlAll(parts.text, "PartNumber")).toEqual(["1", "2"]);
    const complete = `<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>${p1.headers.ETag}</ETag></Part><Part><PartNumber>2</PartNumber><ETag>${p2.headers.ETag}</ETag></Part></CompleteMultipartUpload>`;
    const done = await h.call("POST", `/rest-multipart/big.bin?uploadId=${uploadId}`, { body: complete });
    expect(done.status).toBe(200);
    expect(xmlText(done.text, "ETag")).toMatch(/-2&quot;$|-2"$/);
    const head = await h.call("HEAD", "/rest-multipart/big.bin");
    expect(head.headers["Content-Length"]).toBe(String(part1.length + 4));
    expect(head.headers["x-amz-mp-parts-count"]).toBe("2");
    const attributes = await h.call("GET", "/rest-multipart/big.bin?attributes", { headers: { "x-amz-object-attributes": "ObjectParts" } });
    expect(xmlText(attributes.text, "PartsCount")).toBe("2");
    expect(xmlAll(attributes.text, "PartNumber")).toEqual(["1", "2"]);
    const second = xmlText((await h.call("POST", "/rest-multipart/other?uploads")).text, "UploadId")!;
    const copiedPart = await h.call("PUT", `/rest-multipart/other?uploadId=${second}&partNumber=1`, { headers: { "x-amz-copy-source": "/rest-multipart/big.bin", "x-amz-copy-source-range": "bytes=0-3" } });
    expect(copiedPart.status, copiedPart.text).toBe(200);
    expect(xmlText(copiedPart.text, "ETag")).toBeTruthy();
    expect((await h.call("DELETE", `/rest-multipart/other?uploadId=${second}`)).status).toBe(204);
    expect((await h.call("DELETE", `/rest-multipart/other?uploadId=${second}`)).status).toBe(404);
  });
});
