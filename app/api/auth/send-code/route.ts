import { sendVerificationCode } from "@/lib/mail";
import {
  CODE_TTL_MS,
  RESEND_AFTER_MS,
  generateCode,
  getSignupSession,
  hashSecret,
  updateSignupSession,
} from "@/lib/signup";

/** Step 3 ("Confirm it's you"), and resend on step 4. */
export async function POST(req: Request) {
  const s = await getSignupSession();
  if (!s || (s.step !== "confirm" && s.step !== "code")) {
    return Response.json({ error: "Your sign-up session expired. Start again." }, { status: 400 });
  }
  if (s.codeSentAt && Date.now() - s.codeSentAt < RESEND_AFTER_MS) {
    const wait = Math.ceil((s.codeSentAt + RESEND_AFTER_MS - Date.now()) / 1000);
    return Response.json({ error: `Wait ${wait}s before requesting another code.` }, { status: 429 });
  }

  // Reserve the send slot first, so a double click can't send two emails.
  const code = generateCode();
  updateSignupSession(s.id, { code_sent_at: Date.now() });
  try {
    await sendVerificationCode(s.email, s.accountName, code);
  } catch (err) {
    console.error("[send-code]", err);
    updateSignupSession(s.id, { code_sent_at: s.codeSentAt });
    return Response.json(
      { error: "We couldn't send the email. Check that Mailpit is running." },
      { status: 502 },
    );
  }
  updateSignupSession(s.id, {
    step: "code",
    code_hash: hashSecret(code),
    code_expires_at: Date.now() + CODE_TTL_MS,
    attempts: 0,
  });

  return Response.json({ step: "code", inboxUrl: inboxUrl(req), resendIn: RESEND_AFTER_MS });
}

/** Where users read the email: Mailpit's web UI on the same host, port 8025. */
function inboxUrl(req: Request): string {
  if (process.env.MAIL_INBOX_URL) return process.env.MAIL_INBOX_URL;
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "localhost";
  return `http://${host.split(":")[0]}:8025`;
}
