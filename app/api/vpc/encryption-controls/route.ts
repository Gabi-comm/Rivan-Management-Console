import { getAccount } from "@/lib/session";
import type { EncryptionMode } from "@/lib/vpc-plan";
import { VpcInputError, createEncryptionControl } from "@/lib/vpc-store";

export async function POST(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { vpcId?: string; mode?: EncryptionMode; name?: string };
  try {
    createEncryptionControl(account.id, body.vpcId ?? "", body.mode ?? "none", body.name ?? "");
    return Response.json({ ok: true });
  } catch (err) {
    if (err instanceof VpcInputError) {
      return Response.json({ error: Object.values(err.errors)[0], errors: err.errors }, { status: 400 });
    }
    throw err;
  }
}
