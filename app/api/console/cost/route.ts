import { getCostSummary } from "@/lib/console-data";
import { getAccount } from "@/lib/session";

export async function GET() {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json(getCostSummary(account.id), { headers: { "Cache-Control": "no-store" } });
}
