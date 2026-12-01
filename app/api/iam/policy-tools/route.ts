import { body, iamRoute } from "@/lib/iam-api";
import { parsePolicyDocument, POLICY_LIMITS, PolicyError, summarize } from "@/lib/iam-policy";

export const runtime = "nodejs";

/** Validate a policy document and return its summary (Review step, JSON editor errors). */
export async function POST(req: Request) {
  return iamRoute(async () => {
    const b = await body(req);
    const kind = b.kind === "trust" ? "trust" : "identity";
    const limit = kind === "trust" ? POLICY_LIMITS.trust : Number(b.limit) || POLICY_LIMITS.managed;
    try {
      const parsed = parsePolicyDocument(String(b.document ?? ""), kind, limit);
      return { errors: [], summary: kind === "identity" ? summarize(parsed.doc) : null };
    } catch (e) {
      if (e instanceof PolicyError) return { errors: e.errors, summary: null };
      throw e;
    }
  });
}
