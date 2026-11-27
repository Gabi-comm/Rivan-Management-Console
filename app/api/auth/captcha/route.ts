import svgCaptcha from "svg-captcha";
import { getSignupSession, updateSignupSession } from "@/lib/signup";

/** Security Verification image. Each GET replaces the previous challenge. */
export async function GET() {
  const s = await getSignupSession();
  if (!s || s.step !== "captcha") {
    return Response.json({ error: "Start sign-up first." }, { status: 400 });
  }
  const c = svgCaptcha.create({
    size: 6,
    noise: 5,
    ignoreChars: "0oO1iIlL",
    color: false,
    background: "#4a4a4a",
    width: 250,
    height: 86,
    fontSize: 72,
  });
  updateSignupSession(s.id, { captcha_text: c.text.toLowerCase() });
  return Response.json({ svg: c.data }, { headers: { "Cache-Control": "no-store" } });
}
