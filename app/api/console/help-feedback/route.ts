import { db } from "@/lib/db";
import { getAccount } from "@/lib/session";

export async function POST(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { topic, helpful } = (await req.json().catch(() => ({}))) as { topic?: unknown; helpful?: unknown };
  if (typeof topic !== "string" || !/^[a-z0-9:._-]{1,120}$/i.test(topic) || typeof helpful !== "boolean") {
    return Response.json({ error: "Send a topic and helpful: true or false." }, { status: 400 });
  }
  db.prepare("INSERT INTO help_feedback (account_id, topic, helpful, created_at) VALUES (?, ?, ?, ?)").run(
    account.id,
    topic,
    helpful ? 1 : 0,
    Date.now(),
  );
  return Response.json({ ok: true });
}
