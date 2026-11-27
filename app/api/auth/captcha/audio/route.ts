import { getSignupSession } from "@/lib/signup";

/** Accessible alternative: the characters spelled out for the browser to read aloud. */
export async function GET() {
  const s = await getSignupSession();
  if (!s || s.step !== "captcha" || !s.captchaText) {
    return Response.json({ error: "No active challenge." }, { status: 400 });
  }
  const spoken = s.captchaText
    .split("")
    .map((ch) => (/\d/.test(ch) ? `number ${ch}` : `letter ${ch}`))
    .join(", ");
  return Response.json({ spoken }, { headers: { "Cache-Control": "no-store" } });
}
