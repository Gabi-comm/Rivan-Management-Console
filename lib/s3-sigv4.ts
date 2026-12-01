import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { ResolvedAccessKey } from "./access-keys";
import { resolveCredentials } from "./iam-auth";

/** accessKeyId (+ X-Amz-Security-Token for temporary keys) -> credentials. */
export type KeyResolver = (accessKeyId: string, sessionToken?: string | null) => ResolvedAccessKey | null;
import { checksummer } from "./s3-checksum";
import type { ChecksumAlgorithm } from "./s3-types";

/**
 * AWS Signature Version 4 for the S3 REST endpoint: Authorization header and query
 * (presigned) authentication, payload hash modes and aws-chunked decoding.
 * https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-authenticating-requests.html
 */

export class S3RestError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
    public extra: Record<string, string> = {},
  ) {
    super(message);
  }
}

export const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const ALGORITHM = "AWS4-HMAC-SHA256";
const MAX_SKEW_MS = 15 * 60_000;
const MAX_PRESIGN_SECONDS = 604_800;

/** The request exactly as received (raw path and query, lowercase header names). */
export type RawRequest = {
  method: string;
  /** Percent-encoded path as sent on the wire, e.g. /bucket/my%20key */
  rawPath: string;
  /** Query string without the leading "?" (may be ""). */
  rawQuery: string;
  headers: Record<string, string>;
};

export type PayloadMode =
  | { type: "sha256"; hash: string }
  | { type: "unsigned" }
  | { type: "streaming-signed"; trailer: boolean }
  | { type: "streaming-unsigned-trailer" };

export type SigV4Auth =
  | { kind: "anonymous"; payload: PayloadMode }
  | {
      kind: "signed";
      presigned: boolean;
      key: ResolvedAccessKey;
      region: string;
      amzDate: string;
      scope: string;
      signature: string;
      signingKey: Buffer;
      payload: PayloadMode;
    };

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();

/** RFC 3986 encoding as SigV4 requires: unreserved characters stay, everything else %XX. */
export function awsEncode(value: string, keepSlash = false): string {
  let out = "";
  for (const byte of Buffer.from(value, "utf8")) {
    const c = String.fromCharCode(byte);
    if (/[A-Za-z0-9\-._~]/.test(c) || (keepSlash && c === "/")) out += c;
    else out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** Decode %XX sequences without treating "+" as a space (S3 paths). */
export function decodePath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new S3RestError("InvalidURI", "Couldn't parse the specified URI.", 400);
  }
}

/** Query values: "+" means space in form encoding, which some clients send. */
function decodeQueryPart(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, "%20"));
  } catch {
    throw new S3RestError("InvalidURI", "Couldn't parse the specified URI.", 400);
  }
}

/** Parsed query pairs, in order, with decoded names and values. */
export function parseQuery(rawQuery: string): [string, string][] {
  if (!rawQuery) return [];
  return rawQuery
    .split("&")
    .filter(Boolean)
    .map((part) => {
      const i = part.indexOf("=");
      return i < 0
        ? [decodeQueryPart(part), ""]
        : [decodeQueryPart(part.slice(0, i)), decodeQueryPart(part.slice(i + 1))];
    });
}

export function canonicalQuery(pairs: [string, string][], exclude?: string): string {
  return pairs
    .filter(([name]) => name !== exclude)
    .map(([name, value]) => [awsEncode(name), awsEncode(value)] as const)
    .sort(([an, av], [bn, bv]) => (an < bn ? -1 : an > bn ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
}

/** S3 does not normalize paths; the canonical URI is the path encoded once. */
export function canonicalUris(rawPath: string): string[] {
  const path = rawPath || "/";
  const normalized = path
    .split("/")
    .map((segment) => awsEncode(decodePath(segment)))
    .join("/");
  return normalized === path ? [path] : [path, normalized];
}

function canonicalHeaderValue(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

export function signingKey(secret: string, date: string, region: string, service = "s3") {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, date), region), service), "aws4_request");
}

export function canonicalRequest(
  method: string,
  uri: string,
  query: string,
  headers: Record<string, string>,
  signedHeaders: string[],
  payloadHash: string,
) {
  const lines = signedHeaders.map((h) => `${h}:${canonicalHeaderValue(headers[h] ?? "")}\n`).join("");
  return `${method}\n${uri}\n${query}\n${lines}\n${signedHeaders.join(";")}\n${payloadHash}`;
}

export function stringToSign(amzDate: string, scope: string, canonical: string) {
  return `${ALGORITHM}\n${amzDate}\n${scope}\n${sha256(canonical)}`;
}

function safeEqualHex(a: string, b: string) {
  const x = Buffer.from(a, "utf8"),
    y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Parse YYYYMMDD'T'HHMMSS'Z'. */
function amzDateMs(value: string) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

function payloadMode(value: string | undefined, presigned: boolean): PayloadMode {
  if (value === undefined) {
    if (presigned) return { type: "unsigned" };
    throw new S3RestError("InvalidRequest", "Missing required header for this request: x-amz-content-sha256", 400);
  }
  if (value === "UNSIGNED-PAYLOAD") return { type: "unsigned" };
  if (value === "STREAMING-AWS4-HMAC-SHA256-PAYLOAD") return { type: "streaming-signed", trailer: false };
  if (value === "STREAMING-AWS4-HMAC-SHA256-PAYLOAD-TRAILER") return { type: "streaming-signed", trailer: true };
  if (value === "STREAMING-UNSIGNED-PAYLOAD-TRAILER") return { type: "streaming-unsigned-trailer" };
  if (/^[a-f0-9]{64}$/.test(value)) return { type: "sha256", hash: value };
  throw new S3RestError(
    "InvalidArgument",
    "x-amz-content-sha256 must be UNSIGNED-PAYLOAD, STREAMING-* or a valid sha256 value.",
    400,
    { ArgumentName: "x-amz-content-sha256", ArgumentValue: value },
  );
}

type Credential = { accessKeyId: string; date: string; region: string; service: string; terminator: string };

function parseCredential(value: string): Credential {
  const parts = value.split("/");
  if (parts.length !== 5)
    throw new S3RestError(
      "AuthorizationHeaderMalformed",
      `The authorization header is malformed; the Credential is mal-formed; expecting "<YOUR-AKID>/YYYYMMDD/REGION/SERVICE/aws4_request".`,
      400,
    );
  const [accessKeyId, date, region, service, terminator] = parts;
  return { accessKeyId, date, region, service, terminator };
}

function checkScope(cred: Credential, amzDate: string, service = "s3") {
  if (!/^\d{8}$/.test(cred.date) || cred.date !== amzDate.slice(0, 8))
    throw new S3RestError(
      "AuthorizationHeaderMalformed",
      `The authorization header is malformed; Invalid credential date "${cred.date}". This date is not the same as X-Amz-Date: "${amzDate.slice(0, 8)}".`,
      400,
    );
  if (!/^[a-z0-9-]{1,32}$/.test(cred.region))
    throw new S3RestError("AuthorizationHeaderMalformed", "The authorization header is malformed; the region is invalid.", 400);
  if (cred.service !== service)
    throw new S3RestError(
      "AuthorizationHeaderMalformed",
      `The authorization header is malformed; incorrect service "${cred.service}". This endpoint belongs to "${service}".`,
      400,
    );
  if (cred.terminator !== "aws4_request")
    throw new S3RestError(
      "AuthorizationHeaderMalformed",
      `The authorization header is malformed; incorrect terminal "${cred.terminator}". This endpoint uses "aws4_request".`,
      400,
    );
}

function lookup(accessKeyId: string, resolve: KeyResolver, sessionToken: string | null) {
  const key = resolve(accessKeyId, sessionToken);
  if (!key && accessKeyId.startsWith("ASIA"))
    throw new S3RestError("InvalidToken", "The provided token is malformed, expired or otherwise invalid.", 400);
  if (!key)
    throw new S3RestError(
      "InvalidAccessKeyId",
      "The AWS Access Key Id you provided does not exist in our records.",
      403,
      { AWSAccessKeyId: accessKeyId },
    );
  return key;
}

/**
 * Authenticate a request. Anonymous requests (no Authorization header and no
 * X-Amz-Signature) are allowed through for policy/ACL evaluation.
 */
export function verifySigV4(
  req: RawRequest,
  now = Date.now(),
  resolve: KeyResolver = resolveCredentials,
  service = "s3",
  payloadHashOverride?: string,
  presignLifetimeSeconds?: number,
): SigV4Auth {
  const pairs = parseQuery(req.rawQuery);
  const query = new Map(pairs);
  const authorization = req.headers.authorization;
  const presigned = query.has("X-Amz-Signature") || query.has("X-Amz-Algorithm");
  if (!authorization && !presigned) {
    const content = req.headers["x-amz-content-sha256"];
    return { kind: "anonymous", payload: content ? payloadMode(content, true) : { type: "unsigned" } };
  }
  if (authorization && presigned)
    throw new S3RestError("InvalidArgument", "Only one auth mechanism allowed; only the X-Amz-Algorithm query parameter, Signature query string parameter or the Authorization header should be specified.", 400);

  let cred: Credential, signedHeaders: string[], signature: string, amzDate: string, payload: PayloadMode;
  if (authorization) {
    if (authorization.startsWith("AWS "))
      throw new S3RestError("InvalidRequest", "The authorization mechanism you have provided is not supported. Please use AWS4-HMAC-SHA256.", 400);
    const m = /^AWS4-HMAC-SHA256\s+([\s\S]*)$/.exec(authorization);
    if (!m) throw new S3RestError("AuthorizationHeaderMalformed", "The authorization header is malformed; unsupported algorithm.", 400);
    const fields = Object.fromEntries(
      m[1].split(",").map((part) => {
        const [k, ...v] = part.trim().split("=");
        return [k, v.join("=")];
      }),
    );
    if (!fields.Credential || !fields.SignedHeaders || !fields.Signature)
      throw new S3RestError("AuthorizationHeaderMalformed", "The authorization header is malformed; missing Credential, SignedHeaders or Signature.", 400);
    cred = parseCredential(fields.Credential);
    signedHeaders = fields.SignedHeaders.split(";");
    signature = fields.Signature;
    amzDate = req.headers["x-amz-date"] ?? "";
    if (!amzDate && req.headers.date) {
      const ms = Date.parse(req.headers.date);
      if (Number.isFinite(ms)) amzDate = new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    }
    if (!Number.isFinite(amzDateMs(amzDate)))
      throw new S3RestError("AccessDenied", "AWS authentication requires a valid Date or x-amz-date header", 403);
    checkScope(cred, amzDate, service);
    if (Math.abs(now - amzDateMs(amzDate)) > MAX_SKEW_MS)
      throw new S3RestError("RequestTimeTooSkewed", "The difference between the request time and the current time is too large.", 403, {
        RequestTime: amzDate,
        ServerTime: new Date(now).toISOString(),
        MaxAllowedSkewMilliseconds: String(MAX_SKEW_MS),
      });
    payload = payloadMode(req.headers["x-amz-content-sha256"] ?? payloadHashOverride, false);
  } else {
    if (query.get("X-Amz-Algorithm") !== ALGORITHM)
      throw new S3RestError("AuthorizationQueryParametersError", "X-Amz-Algorithm only supports \"AWS4-HMAC-SHA256\"", 400);
    for (const name of ["X-Amz-Credential", "X-Amz-Date", "X-Amz-Expires", "X-Amz-SignedHeaders", "X-Amz-Signature"])
      if (!query.has(name))
        throw new S3RestError(
          "AuthorizationQueryParametersError",
          "Query-string authentication version 4 requires the X-Amz-Algorithm, X-Amz-Credential, X-Amz-Signature, X-Amz-Date, X-Amz-SignedHeaders, and X-Amz-Expires parameters.",
          400,
        );
    cred = parseCredential(query.get("X-Amz-Credential")!);
    amzDate = query.get("X-Amz-Date")!;
    signedHeaders = query.get("X-Amz-SignedHeaders")!.split(";");
    signature = query.get("X-Amz-Signature")!;
    const expires = Number(query.get("X-Amz-Expires"));
    const issued = amzDateMs(amzDate);
    if (!Number.isFinite(issued))
      throw new S3RestError("AuthorizationQueryParametersError", "X-Amz-Date must be in the ISO8601 Long Format \"yyyyMMdd'T'HHmmss'Z'\"", 400);
    if (!Number.isInteger(expires) || expires < 1)
      throw new S3RestError("AuthorizationQueryParametersError", "X-Amz-Expires should be a number", 400);
    if (expires > MAX_PRESIGN_SECONDS)
      throw new S3RestError("AuthorizationQueryParametersError", "X-Amz-Expires must be less than a week (in seconds) that is 604800", 400);
    checkScope(cred, amzDate, service);
    if (issued - now > MAX_SKEW_MS) throw new S3RestError("AccessDenied", "Request is not valid yet", 403);
    if (now > issued + (presignLifetimeSeconds ?? expires) * 1000)
      throw new S3RestError("AccessDenied", "Request has expired", 403, {
        "X-Amz-Expires": String(expires),
        Expires: new Date(issued + expires * 1000).toISOString(),
        ServerTime: new Date(now).toISOString(),
      });
    payload = payloadMode(query.get("X-Amz-Content-Sha256") ?? payloadHashOverride, true);
  }
  if (!signedHeaders.includes("host"))
    throw new S3RestError("AuthorizationHeaderMalformed", "The authorization header is malformed; SignedHeaders must include host.", 400);
  for (const h of signedHeaders)
    if (!/^[a-z0-9-]+$/.test(h))
      throw new S3RestError("AuthorizationHeaderMalformed", "The authorization header is malformed; invalid SignedHeaders.", 400);

  const key = lookup(cred.accessKeyId, resolve, (authorization ? req.headers["x-amz-security-token"] : query.get("X-Amz-Security-Token")) ?? null);
  const scope = `${cred.date}/${cred.region}/${service}/aws4_request`;
  const kSigning = signingKey(key.secretAccessKey, cred.date, cred.region, service);
  const queryString = canonicalQuery(pairs, presigned ? "X-Amz-Signature" : undefined);
  const payloadHash = authorization
    ? (req.headers["x-amz-content-sha256"] ?? payloadHashOverride)!
    : (query.get("X-Amz-Content-Sha256") ?? payloadHashOverride ?? "UNSIGNED-PAYLOAD");
  let lastCanonical = "";
  for (const uri of service === "s3" ? canonicalUris(req.rawPath) : [awsEncode(req.rawPath || "/", true)]) {
    lastCanonical = canonicalRequest(req.method, uri, queryString, req.headers, signedHeaders, payloadHash);
    const expected = createHmac("sha256", kSigning)
      .update(stringToSign(amzDate, scope, lastCanonical))
      .digest("hex");
    if (safeEqualHex(expected, signature.toLowerCase()))
      return {
        kind: "signed",
        presigned,
        key,
        region: cred.region,
        amzDate,
        scope,
        signature: signature.toLowerCase(),
        signingKey: kSigning,
        payload,
      };
  }
  throw new S3RestError(
    "SignatureDoesNotMatch",
    "The request signature we calculated does not match the signature you provided. Check your key and signing method.",
    403,
    {
      AWSAccessKeyId: cred.accessKeyId,
      StringToSign: stringToSign(amzDate, scope, lastCanonical),
      CanonicalRequest: lastCanonical,
    },
  );
}

// ---------------- Payload decoding ----------------

export type PayloadChecks = {
  /** Content-MD5 header (base64), verified against the decoded body. */
  contentMd5?: string;
  /** x-amz-decoded-content-length for aws-chunked bodies. */
  decodedLength?: number;
  /** Trailer checksum header names announced in x-amz-trailer. */
  trailer?: string[];
  /** Called with verified trailing checksum values (e.g. CRC32 → base64). */
  /** A checksum supplied in a request header (x-amz-checksum-*), verified over the decoded body. */
  expectChecksum?: { algorithm: ChecksumAlgorithm; value: string };
  onTrailer?: (algorithm: ChecksumAlgorithm, value: string) => void;
};

const TRAILER_ALGORITHMS: Record<string, ChecksumAlgorithm> = {
  "x-amz-checksum-crc32": "CRC32",
  "x-amz-checksum-crc32c": "CRC32C",
  "x-amz-checksum-crc64nvme": "CRC64NVME",
  "x-amz-checksum-sha1": "SHA1",
  "x-amz-checksum-sha256": "SHA256",
};

function concat(a: Uint8Array, b: Uint8Array) {
  if (!a.length) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

function indexOfCrlf(bytes: Uint8Array) {
  for (let i = 0; i + 1 < bytes.length; i++) if (bytes[i] === 13 && bytes[i + 1] === 10) return i;
  return -1;
}

/**
 * Turn the request body into verified object bytes. Data streams through with
 * bounded memory; any verification failure errors the stream, so nothing commits.
 */
export function decodePayload(
  body: ReadableStream<Uint8Array> | null,
  auth: SigV4Auth,
  checks: PayloadChecks = {},
): ReadableStream<Uint8Array> | null {
  const mode = auth.payload;
  const md5 = checks.contentMd5 ? createHash("md5") : null;
  const trailerAlgorithms = (checks.trailer ?? []).map((name) => {
    const algorithm = TRAILER_ALGORITHMS[name.toLowerCase()];
    if (!algorithm)
      throw new S3RestError("InvalidRequest", `The value specified in the x-amz-trailer header is not supported: ${name}`, 400);
    return { name: name.toLowerCase(), algorithm, digest: checksummer(algorithm) };
  });
  let decodedBytes = 0;
  const headerSum = checks.expectChecksum ? checksummer(checks.expectChecksum.algorithm) : null;
  const finish = () => {
    if (md5 && md5.digest("base64") !== checks.contentMd5)
      throw new S3RestError("BadDigest", "The Content-MD5 you specified did not match what we received.", 400);
    if (headerSum && headerSum.digest() !== checks.expectChecksum!.value)
      throw new S3RestError(
        "BadDigest",
        `The ${checks.expectChecksum!.algorithm} you specified did not match the calculated checksum.`,
        400,
      );
  };

  if (mode.type === "sha256" || mode.type === "unsigned") {
    if (!body && !md5 && !headerSum) {
      if (mode.type === "sha256" && mode.hash !== EMPTY_SHA256)
        throw new S3RestError("XAmzContentSHA256Mismatch", "The provided 'x-amz-content-sha256' header does not match what was computed.", 400);
      finish();
      return null;
    }
    const hash = mode.type === "sha256" ? createHash("sha256") : null;
    return (body ?? new ReadableStream<Uint8Array>({ start: (c) => c.close() })).pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          hash?.update(chunk);
          md5?.update(chunk);
          headerSum?.update(chunk);
          controller.enqueue(chunk);
        },
        flush() {
          if (hash && mode.type === "sha256" && hash.digest("hex") !== mode.hash)
            throw new S3RestError("XAmzContentSHA256Mismatch", "The provided 'x-amz-content-sha256' header does not match what was computed.", 400);
          finish();
        },
      }),
    );
  }

  // aws-chunked: <hex-size>[;chunk-signature=<sig>]\r\n<data>\r\n ... 0[;chunk-signature=<sig>]\r\n[trailers]\r\n
  const signed = mode.type === "streaming-signed";
  if (signed && auth.kind !== "signed")
    throw new S3RestError("AccessDenied", "Streaming signed payloads require an Authorization header.", 403);
  let previous = auth.kind === "signed" ? auth.signature : "";
  let buffer: Uint8Array = new Uint8Array(0);
  let state: "header" | "data" | "data-crlf" | "trailer" | "done" = "header";
  let remaining = 0;
  let chunkSignature = "";
  let chunkHash = createHash("sha256");
  const trailers: [string, string][] = [];
  const fail = (message = "The chunked encoding of the request body is invalid.") => {
    throw new S3RestError("IncompleteBody", message, 400);
  };
  const verifyChunk = () => {
    if (!signed || auth.kind !== "signed") return;
    const toSign = `AWS4-HMAC-SHA256-PAYLOAD\n${auth.amzDate}\n${auth.scope}\n${previous}\n${EMPTY_SHA256}\n${chunkHash.digest("hex")}`;
    const expected = createHmac("sha256", auth.signingKey).update(toSign).digest("hex");
    if (!safeEqualHex(expected, chunkSignature))
      throw new S3RestError("SignatureDoesNotMatch", "The request signature we calculated does not match the signature you provided.", 403);
    previous = expected;
  };
  const finishTrailers = () => {
    const values = new Map(trailers);
    if (signed && mode.type === "streaming-signed" && mode.trailer && auth.kind === "signed") {
      const signature = values.get("x-amz-trailer-signature");
      if (!signature) fail("Missing x-amz-trailer-signature.");
      const canonical = trailers
        .filter(([name]) => name !== "x-amz-trailer-signature")
        .map(([name, value]) => `${name}:${value}\n`)
        .join("");
      const toSign = `AWS4-HMAC-SHA256-TRAILER\n${auth.amzDate}\n${auth.scope}\n${previous}\n${sha256(canonical)}`;
      const expected = createHmac("sha256", auth.signingKey).update(toSign).digest("hex");
      if (!safeEqualHex(expected, signature!))
        throw new S3RestError("SignatureDoesNotMatch", "The trailer signature we calculated does not match the signature you provided.", 403);
    }
    for (const t of trailerAlgorithms) {
      const supplied = values.get(t.name);
      if (supplied === undefined) fail(`The trailer ${t.name} was announced but not sent.`);
      if (t.digest.digest() !== supplied)
        throw new S3RestError("BadDigest", `The ${t.algorithm} you specified did not match the calculated checksum.`, 400);
      checks.onTrailer?.(t.algorithm, supplied!);
    }
    if (checks.decodedLength !== undefined && decodedBytes !== checks.decodedLength)
      throw new S3RestError("IncompleteBody", "You did not provide the number of bytes specified by the x-amz-decoded-content-length header.", 400);
    finish();
  };

  const source = body ?? new ReadableStream<Uint8Array>({ start: (c) => c.close() });
  return source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buffer = concat(buffer, chunk);
        for (;;) {
          if (state === "header" || state === "trailer") {
            const end = indexOfCrlf(buffer);
            if (end < 0) {
              if (buffer.length > 8192) fail();
              return;
            }
            const line = Buffer.from(buffer.subarray(0, end)).toString("latin1");
            buffer = buffer.subarray(end + 2);
            if (state === "trailer") {
              if (line === "") {
                state = "done";
                finishTrailers();
                continue;
              }
              const colon = line.indexOf(":");
              if (colon < 1) fail();
              trailers.push([line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()]);
              continue;
            }
            const [sizeText, ...extensions] = line.split(";");
            if (!/^[0-9a-fA-F]{1,16}$/.test(sizeText.trim())) fail();
            remaining = parseInt(sizeText.trim(), 16);
            chunkSignature = "";
            for (const ext of extensions) {
              const [k, v] = ext.split("=");
              if (k.trim() === "chunk-signature") chunkSignature = (v ?? "").trim().toLowerCase();
            }
            if (signed && !chunkSignature) fail("Missing chunk-signature.");
            chunkHash = createHash("sha256");
            if (remaining === 0) {
              verifyChunk();
              // Signed payload without trailers ends with an empty line too.
              state = "trailer";
              continue;
            }
            state = "data";
            continue;
          }
          if (state === "data") {
            if (!buffer.length) return;
            const take = buffer.subarray(0, Math.min(remaining, buffer.length));
            buffer = buffer.subarray(take.length);
            remaining -= take.length;
            decodedBytes += take.length;
            const data = new Uint8Array(take);
            chunkHash.update(data);
            md5?.update(data);
            headerSum?.update(data);
            for (const t of trailerAlgorithms) t.digest.update(data);
            controller.enqueue(data);
            if (remaining === 0) state = "data-crlf";
            continue;
          }
          if (state === "data-crlf") {
            if (buffer.length < 2) return;
            if (buffer[0] !== 13 || buffer[1] !== 10) fail();
            buffer = buffer.subarray(2);
            verifyChunk();
            state = "header";
            continue;
          }
          // done: trailing bytes after the terminating empty line are an error.
          if (buffer.length) fail();
          return;
        }
      },
      flush() {
        if (state === "trailer" && !buffer.length && !trailers.length && !trailerAlgorithms.length && !(signed && mode.type === "streaming-signed" && mode.trailer)) {
          // Some clients omit the final empty line.
          state = "done";
          finishTrailers();
        }
        if (state !== "done") fail();
      },
    }),
  );
}

/** Read a small request body fully (XML configuration documents). */
export async function readSmallBody(stream: ReadableStream<Uint8Array> | null, limit = 2 * 1024 * 1024) {
  if (!stream) return Buffer.alloc(0);
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new S3RestError("MaxMessageLengthExceeded", "Your request was too big.", 400);
    }
    parts.push(value);
  }
  return Buffer.concat(parts);
}
