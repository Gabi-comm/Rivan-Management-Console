import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { findAccountById, type Account } from "./accounts";
import { SESSION_COOKIE, SESSION_HOURS, signToken, verifyToken } from "./jwt";

const secureCookies = process.env.COOKIE_SECURE === "true";

export async function startSession(accountUuid: string) {
  const token = await signToken({}, {
    subject: accountUuid,
    audience: "console",
    expiresIn: `${SESSION_HOURS}h`,
  });
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookies,
    path: "/",
    maxAge: SESSION_HOURS * 3600,
  });
}

export async function endSession() {
  (await cookies()).delete(SESSION_COOKIE);
}

/** The signed-in account, or null. */
export async function getAccount(): Promise<Account | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const payload = await verifyToken(token, "console");
  if (!payload?.sub) return null;
  return findAccountById(payload.sub);
}

/** For console pages: the signed-in account, or a redirect to sign-in. */
export async function requireAccount(): Promise<Account> {
  const account = await getAccount();
  if (!account) redirect("/signin");
  return account;
}
