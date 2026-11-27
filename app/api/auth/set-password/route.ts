import bcrypt from "bcryptjs";
import { createAccount, findAccountByEmail, formatAccountId } from "@/lib/accounts";
import { addNotification } from "@/lib/console-data";
import { clearSignupSession, getSignupSession } from "@/lib/signup";

/** Step 5: root password, then the account is created. */
export async function POST(req: Request) {
  const s = await getSignupSession();
  if (!s || s.step !== "password") {
    return Response.json({ error: "Your sign-up session expired. Start again." }, { status: 400 });
  }
  const { password, confirm } = (await req.json().catch(() => ({}))) as {
    password?: string;
    confirm?: string;
  };
  const pw = password ?? "";
  const problems: string[] = [];
  if (pw.length < 8) problems.push("at least 8 characters");
  if (!/[A-Z]/.test(pw) || !/[a-z]/.test(pw)) problems.push("upper and lower case letters");
  if (!/\d/.test(pw)) problems.push("a number");
  if (problems.length) {
    return Response.json({ error: `Password needs ${problems.join(", ")}.` }, { status: 400 });
  }
  if (pw !== confirm) {
    return Response.json({ error: "Passwords don't match." }, { status: 400 });
  }
  if (findAccountByEmail(s.email)) {
    await clearSignupSession(s.id);
    return Response.json({ error: "An account with this email already exists." }, { status: 409 });
  }

  const account = createAccount({
    email: s.email,
    accountName: s.accountName,
    passwordHash: await bcrypt.hash(pw, 12),
  });
  addNotification(
    account.id,
    "account",
    `Welcome to Rivan! Account ${account.accountName} (${formatAccountId(account.accountId)}) was created.`,
  );
  await clearSignupSession(s.id);
  return Response.json({ ok: true });
}
