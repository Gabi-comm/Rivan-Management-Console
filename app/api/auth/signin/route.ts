import bcrypt from "bcryptjs";
import { findAccountByEmail } from "@/lib/accounts";
import { addNotification } from "@/lib/console-data";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { startSession } from "@/lib/session";

// Compared against when the email is unknown, so response time doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync("rivan-dummy-password", 10);

export async function POST(req: Request) {
  const ip = clientIp(req);
  const { email, password } = (await req.json().catch(() => ({}))) as {
    email?: string;
    password?: string;
  };
  const e = (email ?? "").trim().toLowerCase();

  if (
    !rateLimit(`signin:ip:${ip}`, 30, 15 * 60_000) ||
    !rateLimit(`signin:email:${e}`, 10, 15 * 60_000)
  ) {
    return Response.json(
      { error: "Too many sign-in attempts. Wait 15 minutes and try again." },
      { status: 429 },
    );
  }

  const account = findAccountByEmail(e);
  const ok = await bcrypt.compare(password ?? "", account?.passwordHash ?? DUMMY_HASH);
  if (!account || !ok) {
    return Response.json({ error: "Your email or password is incorrect." }, { status: 401 });
  }
  await startSession(account.id);
  addNotification(account.id, "signin", `Signed in from ${ip}.`);
  return Response.json({ ok: true });
}
