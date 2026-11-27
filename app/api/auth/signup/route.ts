import { findAccountByEmail } from "@/lib/accounts";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import {
  ACCOUNT_NAME_RE,
  EMAIL_RE,
  RESEND_AFTER_MS,
  createSignupSession,
  getSignupSession,
} from "@/lib/signup";

/** Current wizard state, so a page refresh resumes the right step. */
export async function GET() {
  const s = await getSignupSession();
  if (!s) return Response.json({ step: "email" });
  const resendIn = s.codeSentAt ? Math.max(0, s.codeSentAt + RESEND_AFTER_MS - Date.now()) : 0;
  return Response.json({ step: s.step, email: s.email, accountName: s.accountName, resendIn });
}

/** Step 1: email + account name. */
export async function POST(req: Request) {
  if (!rateLimit(`signup:${clientIp(req)}`, 20, 15 * 60_000)) {
    return Response.json({ error: "Too many attempts. Try again in a few minutes." }, { status: 429 });
  }
  const body = (await req.json().catch(() => ({}))) as { email?: string; accountName?: string };
  const email = (body.email ?? "").trim().toLowerCase();
  const accountName = (body.accountName ?? "").trim();

  if (!EMAIL_RE.test(email)) {
    return Response.json({ error: "Enter a valid email address.", field: "email" }, { status: 400 });
  }
  if (!ACCOUNT_NAME_RE.test(accountName)) {
    return Response.json(
      {
        error:
          "Account name must be 3 to 50 characters: letters, numbers, spaces, dots, dashes or underscores.",
        field: "accountName",
      },
      { status: 400 },
    );
  }
  if (findAccountByEmail(email)) {
    return Response.json(
      { error: "An account with this email already exists. Sign in instead.", field: "email" },
      { status: 409 },
    );
  }
  await createSignupSession(email, accountName);
  return Response.json({ step: "captcha" });
}
