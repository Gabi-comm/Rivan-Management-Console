import { accessKeyErrorResponse, createAccessKey, listAccessKeys, MAX_ACCESS_KEYS } from "@/lib/access-keys";
import { getAccount } from "@/lib/session";

export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };

/** Root access keys for the signed-in account. Secrets are never listed. */
export async function GET() {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json({ max: MAX_ACCESS_KEYS, keys: listAccessKeys(account.id) }, { headers: noStore });
}

/** Create a key; the response is the only time the secret is returned. */
export async function POST() {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return Response.json(createAccessKey(account.id), { status: 201, headers: noStore });
  } catch (e) {
    return accessKeyErrorResponse(e);
  }
}
