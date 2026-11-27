import { setAccountRegion } from "@/lib/accounts";
import { isValidLocation } from "@/lib/regions";
import { getAccount } from "@/lib/session";

export async function POST(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { region } = (await req.json().catch(() => ({}))) as { region?: string };
  if (!region || !isValidLocation(region)) {
    return Response.json({ error: "Unknown region." }, { status: 400 });
  }
  setAccountRegion(account.id, region);
  return Response.json({ region });
}
