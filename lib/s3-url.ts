import { S3Error } from "./s3-validation";

/** Build an object URL without letting URL parsers collapse literal dot segments. */
export function objectUrl(bucket: string, key: string): string {
  const segments = key.split("/");
  const protectDots = segments.some(segment => segment === "." || segment === "..");
  const path = segments
    .map(segment => {
      const encoded = encodeURIComponent(segment).replace(/^\.{1,2}$/, dots => dots.replaceAll(".", "%2E"));
      // WHATWG URL parsers also collapse %2E. Protect that encoding for transport;
      // Next decodes once, then publicS3 removes the explicit extra encoding layer.
      return protectDots ? encoded.replaceAll("%", "%25") : encoded;
    })
    .join("/");
  return `/s3/${bucket}/${path}${protectDots ? "?keyEncoding=uri" : ""}`;
}

/** Decode the extra transport layer only for URLs explicitly generated with it. */
export function objectKey(segments: string[], encoding: string | null): string {
  try {
    return (encoding === "uri" ? segments.map(segment => decodeURIComponent(segment)) : segments).join("/");
  } catch {
    throw new S3Error("Invalid object URL encoding.");
  }
}
