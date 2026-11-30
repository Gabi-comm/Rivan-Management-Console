import { createInstance, type CreateInput } from "@/lib/rds";
import { AgentError } from "@/lib/rds-agent";
import { getAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";
import { VpcInputError } from "@/lib/vpc-store";

/** Create a DB instance (Easy create or Standard create). */
export async function POST(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const input = (await req.json().catch(() => null)) as CreateInput | null;
  if (!input || typeof input !== "object") return Response.json({ error: "Invalid request." }, { status: 400 });
  try {
    return Response.json(await createInstance(account, parentRegion(account.region), input));
  } catch (err) {
    if (err instanceof VpcInputError) return Response.json({ error: Object.values(err.errors)[0], errors: err.errors }, { status: 400 });
    if (err instanceof AgentError) return Response.json({ error: err.message }, { status: 502 });
    console.error("[rds-create]", err);
    return Response.json({ error: "Couldn't create the DB instance." }, { status: 500 });
  }
}
