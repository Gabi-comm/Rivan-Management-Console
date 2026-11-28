import { signToken } from "@/lib/jwt";
import { getAccount } from "@/lib/session";

/** Short-lived ticket the browser hands to the RivanShell gateway over WebSocket. */
export async function POST() {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const token = await signToken(
    { accountId: account.accountId, accountName: account.accountName, region: account.region },
    { subject: account.id, audience: "rivanshell", expiresIn: "60s" },
  );
  return Response.json({ token, url: process.env.SHELL_WS_URL || null });
}
