import type { CorsRule } from "./s3-types";
import { S3Error } from "./s3-validation";
import { glob } from "./s3-policy";

/** Accept AWS editor JSON and normalize it once at the boundary. */
export function parseCors(text: string | null): CorsRule[] {
  if (text === null) return [];
  if (typeof text !== "string" || Buffer.byteLength(text) > 64 * 1024)
    throw new S3Error("Invalid CORS configuration.");
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new S3Error("CORS must be valid JSON.");
  }
  const rules = Array.isArray(raw) ? raw : raw?.CORSRules;
  if (!Array.isArray(rules) || !rules.length || rules.length > 100)
    throw new S3Error("CORS requires 1?100 rules.");
  return rules.map((r) => {
    const rule: CorsRule = {
      id: r.ID ?? r.id,
      allowedOrigins: r.AllowedOrigins ?? r.allowedOrigins,
      allowedMethods: r.AllowedMethods ?? r.allowedMethods,
      allowedHeaders: r.AllowedHeaders ?? r.allowedHeaders ?? [],
      exposeHeaders: r.ExposeHeaders ?? r.exposeHeaders ?? [],
      maxAgeSeconds: r.MaxAgeSeconds ?? r.maxAgeSeconds ?? null,
    };
    if (
      !Array.isArray(rule.allowedOrigins) ||
      !rule.allowedOrigins.length ||
      rule.allowedOrigins.some((v) => typeof v !== "string" || /[\r\n]/.test(v)) ||
      !Array.isArray(rule.allowedMethods) ||
      !rule.allowedMethods.length ||
      rule.allowedMethods.some((v) => !["GET", "PUT", "POST", "DELETE", "HEAD"].includes(v)) ||
      !Array.isArray(rule.allowedHeaders) ||
      !Array.isArray(rule.exposeHeaders) ||
      [...rule.allowedHeaders, ...rule.exposeHeaders].some(
        (v) => typeof v !== "string" || /[\r\n]/.test(v),
      ) ||
      (rule.maxAgeSeconds !== null && (!Number.isInteger(rule.maxAgeSeconds) || rule.maxAgeSeconds < 0))
    )
      throw new S3Error("Invalid CORS rule.");
    return rule;
  });
}

export function corsHeaders(req: Request, cors: string | null): Headers {
  const headers = new Headers();
  const origin = req.headers.get("origin");
  if (!origin) return headers;
  const preflight = req.method === "OPTIONS";
  const method = preflight ? req.headers.get("access-control-request-method") : req.method;
  const requested = (req.headers.get("access-control-request-headers") ?? "")
    .toLowerCase()
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const rule = parseCors(cors).find(
    (r) =>
      r.allowedOrigins.some((v) => glob(v, origin)) &&
      r.allowedMethods.includes(method as CorsRule["allowedMethods"][number]) &&
      (!preflight || requested.every((h) => r.allowedHeaders.some((v) => glob(v.toLowerCase(), h)))),
  );
  if (!rule) {
    if (preflight) throw new S3Error("CORSForbidden: no matching CORS rule.", 403);
    return headers;
  }
  headers.set("Vary", "Origin, Access-Control-Request-Method, Access-Control-Request-Headers");
  headers.set("Access-Control-Allow-Origin", rule.allowedOrigins.includes("*") ? "*" : origin);
  if (preflight) {
    headers.set("Access-Control-Allow-Methods", rule.allowedMethods.join(", "));
    if (requested.length) headers.set("Access-Control-Allow-Headers", requested.join(", "));
    if (rule.maxAgeSeconds !== null) headers.set("Access-Control-Max-Age", String(rule.maxAgeSeconds));
  } else if (rule.exposeHeaders.length)
    headers.set("Access-Control-Expose-Headers", rule.exposeHeaders.join(", "));
  return headers;
}
