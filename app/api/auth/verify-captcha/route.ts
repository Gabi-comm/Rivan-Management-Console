import { getSignupSession, updateSignupSession } from "@/lib/signup";

/** Step 2: check the CAPTCHA answer. A wrong answer burns the challenge. */
export async function POST(req: Request) {
  const s = await getSignupSession();
  if (!s || s.step !== "captcha") {
    return Response.json({ error: "Your sign-up session expired. Start again." }, { status: 400 });
  }
  const { answer } = (await req.json().catch(() => ({}))) as { answer?: string };
  const ok = !!s.captchaText && (answer ?? "").trim().toLowerCase() === s.captchaText;
  if (!ok) {
    updateSignupSession(s.id, { captcha_text: null });
    return Response.json({ error: "That wasn't right. Try the new characters." }, { status: 400 });
  }
  updateSignupSession(s.id, { step: "confirm", captcha_text: null });
  return Response.json({ step: "confirm" });
}
