import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// AWS documentation examples (Signature Version 4 for Amazon S3).
const AKID = "AKIAIOSFODNN7EXAMPLE";
const SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
const NOW = Date.UTC(2013, 4, 24, 0, 0, 30);
const resolver = (id: string) =>
  id === AKID
    ? {
        accessKeyId: AKID,
        accountUuid: "uuid",
        accountId: "123456789012",
        secretAccessKey: SECRET,
        principalArn: "arn:aws:iam::123456789012:root",
      }
    : null;

let sig: typeof import("./s3-sigv4");
let directory: string;
const oldPath = process.env.DATABASE_PATH;

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "rivan-sigv4-"));
  process.env.DATABASE_PATH = join(directory, "test.db");
  sig = await import("./s3-sigv4");
});
afterAll(async () => {
  (await import("./db")).db.close();
  if (oldPath === undefined) delete process.env.DATABASE_PATH;
  else process.env.DATABASE_PATH = oldPath;
  rmSync(directory, { recursive: true, force: true });
});

const auth = (signedHeaders: string, signature: string) =>
  `AWS4-HMAC-SHA256 Credential=${AKID}/20130524/us-east-1/s3/aws4_request,SignedHeaders=${signedHeaders},Signature=${signature}`;

async function drain(stream: ReadableStream<Uint8Array> | null) {
  if (!stream) return Buffer.alloc(0);
  const parts: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(parts);
    parts.push(value);
  }
}
const bodyOf = (...chunks: (string | Uint8Array)[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const chunk of chunks) c.enqueue(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      c.close();
    },
  });

describe("SigV4 header authentication", () => {
  it("verifies the AWS GET Object example", () => {
    const result = sig.verifySigV4(
      {
        method: "GET",
        rawPath: "/test.txt",
        rawQuery: "",
        headers: {
          host: "examplebucket.s3.amazonaws.com",
          range: "bytes=0-9",
          "x-amz-content-sha256": sig.EMPTY_SHA256,
          "x-amz-date": "20130524T000000Z",
          authorization: auth(
            "host;range;x-amz-content-sha256;x-amz-date",
            "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
          ),
        },
      },
      NOW,
      resolver,
    );
    expect(result.kind).toBe("signed");
  });

  it("verifies the AWS PUT Object example with an encoded key", () => {
    const result = sig.verifySigV4(
      {
        method: "PUT",
        rawPath: "/test%24file.text",
        rawQuery: "",
        headers: {
          host: "examplebucket.s3.amazonaws.com",
          date: "Fri, 24 May 2013 00:00:00 GMT",
          "x-amz-date": "20130524T000000Z",
          "x-amz-storage-class": "REDUCED_REDUNDANCY",
          "x-amz-content-sha256": "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
          authorization: auth(
            "date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class",
            "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd",
          ),
        },
      },
      NOW,
      resolver,
    );
    expect(result.kind === "signed" && result.payload).toEqual({
      type: "sha256",
      hash: "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
    });
  });

  it("rejects wrong signatures, unknown keys, skew and malformed scopes", () => {
    const base = {
      method: "GET",
      rawPath: "/test.txt",
      rawQuery: "",
      headers: {
        host: "examplebucket.s3.amazonaws.com",
        range: "bytes=0-9",
        "x-amz-content-sha256": sig.EMPTY_SHA256,
        "x-amz-date": "20130524T000000Z",
        authorization: auth("host;range;x-amz-content-sha256;x-amz-date", "0".repeat(64)),
      },
    };
    expect(() => sig.verifySigV4(base, NOW, resolver)).toThrow(expect.objectContaining({ code: "SignatureDoesNotMatch" }));
    expect(() =>
      sig.verifySigV4({ ...base, headers: { ...base.headers, authorization: base.headers.authorization.replace(AKID, "AKIAAAAAAAAAAAAAAAAA") } }, NOW, resolver),
    ).toThrow(expect.objectContaining({ code: "InvalidAccessKeyId" }));
    expect(() => sig.verifySigV4(base, NOW + 3600_000, resolver)).toThrow(expect.objectContaining({ code: "RequestTimeTooSkewed" }));
    expect(() =>
      sig.verifySigV4({ ...base, headers: { ...base.headers, authorization: base.headers.authorization.replace("/s3/", "/ec2/") } }, NOW, resolver),
    ).toThrow(expect.objectContaining({ code: "AuthorizationHeaderMalformed" }));
    expect(() =>
      sig.verifySigV4({ ...base, headers: { ...base.headers, authorization: "AWS AKID:abc" } }, NOW, resolver),
    ).toThrow(expect.objectContaining({ code: "InvalidRequest" }));
  });

  it("treats requests without credentials as anonymous", () => {
    expect(
      sig.verifySigV4({ method: "GET", rawPath: "/b/k", rawQuery: "", headers: { host: "x" } }, NOW, resolver).kind,
    ).toBe("anonymous");
  });
});

describe("SigV4 query authentication", () => {
  const query =
    "X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404";
  const request = (rawQuery: string) => ({
    method: "GET",
    rawPath: "/test.txt",
    rawQuery,
    headers: { host: "examplebucket.s3.amazonaws.com" },
  });

  it("verifies the AWS presigned URL example", () => {
    expect(sig.verifySigV4(request(query), NOW, resolver).kind).toBe("signed");
  });

  it("rejects expired and tampered presigned URLs", () => {
    expect(() => sig.verifySigV4(request(query), NOW + 86_401_000, resolver)).toThrow(
      expect.objectContaining({ code: "AccessDenied", message: "Request has expired" }),
    );
    expect(() => sig.verifySigV4(request(query.replace("86400", "86401")), NOW, resolver)).toThrow(
      expect.objectContaining({ code: "SignatureDoesNotMatch" }),
    );
    expect(() => sig.verifySigV4(request(query.replace("86400", "604801")), NOW, resolver)).toThrow(
      expect.objectContaining({ code: "AuthorizationQueryParametersError" }),
    );
  });
});

describe("canonicalization helpers", () => {
  it("encodes per RFC 3986 and sorts query parameters", () => {
    expect(sig.awsEncode("a b/c~d*")).toBe("a%20b%2Fc~d%2A");
    expect(sig.awsEncode("a b/c", true)).toBe("a%20b/c");
    expect(sig.canonicalQuery(sig.parseQuery("prefix=a+b&list-type=2&acl"))).toBe("acl=&list-type=2&prefix=a%20b");
    expect(sig.canonicalUris("/b/a!b")).toEqual(["/b/a!b", "/b/a%21b"]);
  });
});

describe("aws-chunked payloads", () => {
  // AWS example: 64 KiB + 1 KiB of "a", seeded by the request signature.
  const seed = "4f232c4386841ef735655705268965c44a0e4690baa4adea153f7db9fa80a0a9";
  const headers = {
    host: "s3.amazonaws.com",
    "x-amz-date": "20130524T000000Z",
    "x-amz-storage-class": "REDUCED_REDUNDANCY",
    "content-encoding": "aws-chunked",
    "x-amz-decoded-content-length": "66560",
    "content-length": "66824",
    "x-amz-content-sha256": "STREAMING-AWS4-HMAC-SHA256-PAYLOAD",
    authorization: auth(
      "content-encoding;content-length;host;x-amz-content-sha256;x-amz-date;x-amz-decoded-content-length;x-amz-storage-class",
      seed,
    ),
  };
  const chunked = (s1: string, s2: string, s3: string) => [
    `10000;chunk-signature=${s1}\r\n`,
    "a".repeat(65536),
    `\r\n400;chunk-signature=${s2}\r\n`,
    "a".repeat(1024),
    `\r\n0;chunk-signature=${s3}\r\n\r\n`,
  ];
  const sigs = [
    "ad80c730a21e5b8d04586a2213dd63b9a0e99e0e2307b0ade35a65485a288648",
    "0055627c9e194cb4542bae2aa5492e3c1575bbb81b612b7d234b86a503ef5497",
    "b6c6ea8a5354eaf15b3cb7646744f4275b71ea724fed81ceb9323e279d449df9",
  ] as const;
  const authenticate = () =>
    sig.verifySigV4({ method: "PUT", rawPath: "/examplebucket/chunkObject.txt", rawQuery: "", headers }, NOW, resolver);

  it("verifies the seed and every chunk signature of the AWS example", async () => {
    const a = authenticate();
    // Split the body at awkward boundaries to exercise the incremental parser.
    const joined = Buffer.from(chunked(...sigs).join(""));
    const pieces = [joined.subarray(0, 7), joined.subarray(7, 70000), joined.subarray(70000)];
    const out = await drain(sig.decodePayload(bodyOf(...pieces), a, { decodedLength: 66560 }));
    expect(out.length).toBe(66560);
    expect(out.every((b) => b === 97)).toBe(true);
  });

  it("rejects a tampered chunk or chunk signature", async () => {
    const a = authenticate();
    const tampered = chunked(...sigs);
    tampered[3] = "b" + "a".repeat(1023);
    await expect(drain(sig.decodePayload(bodyOf(...tampered), a))).rejects.toMatchObject({ code: "SignatureDoesNotMatch" });
    await expect(drain(sig.decodePayload(bodyOf(...chunked(sigs[0], sigs[0], sigs[2])), authenticate()))).rejects.toMatchObject({
      code: "SignatureDoesNotMatch",
    });
    await expect(
      drain(sig.decodePayload(bodyOf(...chunked(...sigs)), authenticate(), { decodedLength: 5 })),
    ).rejects.toMatchObject({ code: "IncompleteBody" });
  });

  it("decodes unsigned trailer payloads and verifies the trailing checksum", async () => {
    const { checksum } = await import("./s3-checksum");
    const crc = checksum("CRC32", Buffer.from("hello world"));
    const anonymous = { kind: "anonymous" as const, payload: { type: "streaming-unsigned-trailer" as const } };
    const body = (value: string) => bodyOf("5\r\nhello\r\n6\r\n world\r\n0\r\n", `x-amz-checksum-crc32:${value}\r\n\r\n`);
    let seen = "";
    const out = await drain(
      sig.decodePayload(body(crc), anonymous, {
        trailer: ["x-amz-checksum-crc32"],
        decodedLength: 11,
        onTrailer: (_a, v) => (seen = v),
      }),
    );
    expect(out.toString()).toBe("hello world");
    expect(seen).toBe(crc);
    await expect(
      drain(sig.decodePayload(body("AAAAAA=="), anonymous, { trailer: ["x-amz-checksum-crc32"] })),
    ).rejects.toMatchObject({ code: "BadDigest" });
  });

  it("verifies signed checksum trailers and rejects trailer signature tampering", async () => {
    const { createHash, createHmac } = await import("node:crypto");
    const { checksum } = await import("./s3-checksum");
    const a = authenticate();
    if (a.kind !== "signed") throw new Error("Expected signed authentication");
    const trailerAuth = { ...a, payload: { type: "streaming-signed" as const, trailer: true } };
    const hash = (s: string) => createHash("sha256").update(s).digest("hex");
    const hmac = (s: string) => createHmac("sha256", a.signingKey).update(s).digest("hex");
    const first = hmac(`AWS4-HMAC-SHA256-PAYLOAD\n${a.amzDate}\n${a.scope}\n${a.signature}\n${sig.EMPTY_SHA256}\n${hash("hello")}`);
    const last = hmac(`AWS4-HMAC-SHA256-PAYLOAD\n${a.amzDate}\n${a.scope}\n${first}\n${sig.EMPTY_SHA256}\n${sig.EMPTY_SHA256}`);
    const crc = checksum("CRC32C", Buffer.from("hello")), canonical = `x-amz-checksum-crc32c:${crc}\n`;
    const trailerSignature = hmac(`AWS4-HMAC-SHA256-TRAILER\n${a.amzDate}\n${a.scope}\n${last}\n${hash(canonical)}`);
    const wire = (signature: string) => bodyOf(`5;chunk-signature=${first}\r\nhello\r\n0;chunk-signature=${last}\r\nx-amz-checksum-crc32c:${crc}\r\nx-amz-trailer-signature:${signature}\r\n\r\n`);
    const checks = { trailer: ["x-amz-checksum-crc32c"], decodedLength: 5 };
    expect((await drain(sig.decodePayload(wire(trailerSignature), trailerAuth, checks))).toString()).toBe("hello");
    await expect(drain(sig.decodePayload(wire("0".repeat(64)), trailerAuth, checks))).rejects.toMatchObject({ code: "SignatureDoesNotMatch" });
  });

  it("verifies plain sha256 payload hashes and Content-MD5", async () => {
    const hash = (await import("node:crypto")).createHash("sha256").update("data").digest("hex");
    const md5 = (await import("node:crypto")).createHash("md5").update("data").digest("base64");
    const mode = { kind: "anonymous" as const, payload: { type: "sha256" as const, hash } };
    expect((await drain(sig.decodePayload(bodyOf("da", "ta"), mode, { contentMd5: md5 }))).toString()).toBe("data");
    await expect(drain(sig.decodePayload(bodyOf("datA"), mode))).rejects.toMatchObject({
      code: "XAmzContentSHA256Mismatch",
    });
    await expect(drain(sig.decodePayload(bodyOf("data"), mode, { contentMd5: "AAAA" }))).rejects.toMatchObject({
      code: "BadDigest",
    });
  });
});
