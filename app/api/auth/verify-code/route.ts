import { MAX_CODE_ATTEMPTS, getSignupSession, matchesHash, updateSignupSession } from "@/lib/signup";

/** Step 4: the 6-digit code from the email. */
export async function POST(req: Request) {
  const s = await getSignupSession();
  if (!s || s.step !== "code") {
    return Response.json({ error: "Your sign-up session expired. Start again." }, { status: 400 });
  }
  if (s.attempts >= MAX_CODE_ATTEMPTS) {
    return Response.json({ error: "Too many wrong codes. Request a new code." }, { status: 429 });
  }
  if (!s.codeExpiresAt || Date.now() > s.codeExpiresAt) {
    return Response.json({ error: "This code expired. Request a new code." }, { status: 400 });
  }
  const { code } = (await req.json().catch(() => ({}))) as { code?: string };
  const value = (code ?? "").trim();
  if (!/^\d{6}$/.test(value) || !matchesHash(value, s.codeHash)) {
    updateSignupSession(s.id, { attempts: s.attempts + 1 });
    const left = MAX_CODE_ATTEMPTS - s.attempts - 1;
    const error =
      left > 0
        ? `Incorrect code. ${left} attempt${left === 1 ? "" : "s"} left.`
        : "Too many wrong codes. Request a new code.";
    return Response.json({ error }, { status: 400 });
  }
  updateSignupSession(s.id, { step: "password", code_hash: null });
  return Response.json({ step: "password" });
}
