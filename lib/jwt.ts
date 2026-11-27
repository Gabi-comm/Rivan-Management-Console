import { SignJWT, jwtVerify } from "jose";

/**
 * JWT helpers with no Node-only imports, so they can run in proxy.ts too.
 */

export const SESSION_COOKIE = "rivan_session";
export const SIGNUP_COOKIE = "rivan_signup";
export const SESSION_HOURS = 8;

function secret(): Uint8Array {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 16) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("SESSION_SECRET must be set (at least 16 characters).");
    }
    return new TextEncoder().encode("rivan-dev-only-secret-do-not-use-in-prod");
  }
  return new TextEncoder().encode(s);
}

export async function signToken(
  claims: Record<string, unknown>,
  opts: { subject: string; audience: string; expiresIn: string },
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(opts.subject)
    .setAudience(opts.audience)
    .setIssuer("rivan-console")
    .setIssuedAt()
    .setExpirationTime(opts.expiresIn)
    .sign(secret());
}

export async function verifyToken(token: string, audience: string) {
  try {
    const { payload } = await jwtVerify(token, secret(), { audience, issuer: "rivan-console" });
    return payload;
  } catch {
    return null;
  }
}
