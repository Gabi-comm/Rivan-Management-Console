import { listNotifications, markNotificationsRead, runningResources } from "@/lib/console-data";
import { getAccount } from "@/lib/session";

export async function GET() {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json(
    { notifications: listNotifications(account.id), running: runningResources(account.id) },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/** Mark all as read. */
export async function POST() {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  markNotificationsRead(account.id);
  return Response.json({ ok: true });
}
